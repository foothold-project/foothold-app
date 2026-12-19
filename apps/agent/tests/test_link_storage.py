"""Gated storage regressions: sink output, watchdog and bounded admission."""
import asyncio
import threading

import pytest

from foothold_agent.link.client import Client, Settings
from foothold_agent.link.session import Session, MAX_BUFFER
from foothold_agent.safety.core import SCHEMA, Z


def running(clock):
    s = Session(lambda: clock[0])
    s.connect()
    s.emit_history = False
    s.receive({'t': 'lease', 'lease_id': 'old', 'holder_type': 'RUN:r'})
    s.receive({'t': 'run.start', 'run_id': 'r', 'plan': {'segments': []}, 'missions': {}})
    bridge = {'schema': SCHEMA, 'episode': 0, 'stop_requested': True,
              'reset_in_progress': False, 'policy_running': True}
    s.on_robot_state(bridge)
    s.receive({'t': 'unlock', 'lease_id': 'old', 'stop_gen': s.core.stop_gen})
    s.on_robot_state({**bridge, 'stop_requested': False})
    s.executor_command('r', [0, 0, 0])
    s.executor_command('r', [1, 0, 0])
    assert s.core.out != Z
    s.pop_history(MAX_BUFFER)
    for n in range(MAX_BUFFER - 1):
        s._event('SERVER_LINK_LOST', number=n)
    return s, bridge


def blocked_disk(history, order):
    entered, release = threading.Event(), threading.Event()
    actual = history._disk()
    class Gate:
        def execute(self, sql, *args):
            if sql.startswith('INSERT'):
                order.append('insert')
                entered.set()
                release.wait(5)
            return actual.execute(sql, *args)
        def close(self):
            actual.close()
    history.spill = Gate()
    return entered, release


async def close_history(history, release):
    release.set()
    history.close()
    assert await asyncio.to_thread(history.io.closed.wait, 3)
    await asyncio.to_thread(history._close_disk)


@pytest.mark.parametrize('stop_at', [0.0, 3.1])
def test_stop_and_watchdog_precede_gated_file_io(monkeypatch, stop_at):
    async def check():
        clock, order = [0.0], []
        s, _ = running(clock)
        entered, release = blocked_disk(s._messages, order)
        class Sink:
            def apply(self, command):
                order.append(command.kind)
        c = Client(s, Sink(), Settings('ws://127.0.0.1:1', 'fake-token'))
        submit = s._messages.io.submit
        def scheduled(operation, *args, **kwargs):
            submit(operation, *args, **kwargs)
            if operation == 'insert':
                assert entered.wait(1)  # force worker start before the caller resumes
        monkeypatch.setattr(s._messages.io, 'submit', scheduled)
        task = None
        try:
            clock[0] = stop_at  # include already-due link/executor transitions
            c._emit(s.receive({'t': 'stop', 'stop_ref': 1, 'by_user_id': None}))
            assert await asyncio.to_thread(entered.wait, 1)
            assert order.index('stop') < order.index('insert')
            assert order.index('apply') < order.index('insert')
            assert not release.is_set()
            # A held INSERT must not stop the executor/link clocks or 20Hz loop.
            ticks, progressed = [0], asyncio.Event()
            original = s.tick
            def tick():
                ticks[0] += 1
                if ticks[0] >= 3:
                    progressed.set()
                return original()
            s.tick = tick
            clock[0] = stop_at + 3.1
            task = asyncio.create_task(c._watchdog())
            await asyncio.wait_for(progressed.wait(), 1)
            assert s.run['status'] == 'FAILED' and s.link_lost
            assert s.core.latch and s.core.applied() == Z
            assert not release.is_set()
            release.set()
            await asyncio.wait_for(s._messages.writable(), 2)
            records = await s._messages.snapshot()
            assert [m['data']['number'] for m in records if 'number' in m.get('data', {})] == list(range(MAX_BUFFER - 1))
        finally:
            if task:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            await close_history(s._messages, release)
    asyncio.run(check())


def test_storage_pressure_only_warns_and_keeps_motion_lock_and_lease(monkeypatch):
    # 팀장 규칙 (STOP 은 앱 STOP · 음성 STOP 둘뿐) · Codex VERIFY-ECHO: 저장 장애는 경고 · 앱 알림만.
    # 예전에는 물리 STOP · 세대 +2 잠금 · 조종권 놓기 · 연결 끊기였다. 입장 상한 (256) 은 그대로.
    async def check():
        import websockets.asyncio.client as ws_client
        clock, order = [0.0], []
        s, bridge = running(clock)
        entered, release = blocked_disk(s._messages, order)
        commands = []
        class Sink:
            def apply(self, command):
                commands.append(command)
        c = Client(s, Sink(), Settings('ws://127.0.0.1:1', 'fake-token'))
        connected = asyncio.Event()
        class Connection:
            async def __aenter__(self):
                connected.set()
                await asyncio.Event().wait()
            async def __aexit__(self, *_):
                pass
        monkeypatch.setattr(ws_client, 'connect', lambda *a, **k: Connection())
        network = None
        moving, generation = s.core.out, s.core.stop_gen
        try:
            for n in range(63):
                s._event('SERVER_LINK_LOST', number=255 + n)
            assert await asyncio.to_thread(entered.wait, 1)
            assert s._messages.io.pending == 63 and not c.storage_warned
            codes, event = [], s._event
            s._event = lambda code, **data: codes.append(code) or event(code, **data)
            s._event('SERVER_LINK_LOST', number=318)
            assert c.storage_warned and not c.storage_blocked
            assert not s.core.latch and s.core.stop_gen == generation and s.core.out == moving != Z
            assert s.lease_confirmed and s.lease_id == 'old' and s.connected
            assert not any(x.kind == 'stop' for x in commands)
            assert codes.count('HISTORY_STORAGE_BLOCKED') == 1   # 앱 알림 사건 하나
            # 입장이 닫혀도 넣는 쪽은 막히지 않고 (버린 수로 알림) 파일 일은 상한 안
            s.restore([{'t': 'event', 'code': 'SERVER_LINK_LOST', 'data': {'restored': n}} for n in range(129)])
            for _ in range(1000):
                c.on_robot_state({'episode': 10**400})
            assert s._messages.io.pending <= 256 and len(s._messages.memory) <= 255
            assert not s.core.latch and s.core.stop_gen == generation
            network = asyncio.create_task(c._network())
            await asyncio.sleep(0)
            assert not connected.is_set()   # 새 연결은 저장이 다시 될 때까지 기다린다 (그대로)
            release.set()
            await asyncio.wait_for(connected.wait(), 3)
            assert not c.storage_warned, '저장이 돌아오면 다음 장애를 다시 알린다'
            assert not any(x.kind == 'stop' for x in commands)
        finally:
            if network:
                network.cancel()
                await asyncio.gather(network, return_exceptions=True)
            await close_history(s._messages, release)
    asyncio.run(check())


def test_file_wait_does_not_occupy_the_watchdog_event_loop():
    async def check():
        clock, order = [0.0], []
        s, _ = running(clock)
        entered, release = blocked_disk(s._messages, order)
        progressed, missed = threading.Event(), threading.Event()
        class Sink:
            def apply(self, command):
                pass
        c = Client(s, Sink(), Settings('ws://127.0.0.1:1', 'fake-token'))
        original, ticks = s.tick, [0]
        def tick():
            ticks[0] += 1
            if ticks[0] >= 3:
                progressed.set()
            return original()
        s.tick = tick
        def unblock():
            if entered.wait(1):
                clock[0] = .4
                if not progressed.wait(3):
                    missed.set()
            release.set()
        helper = threading.Thread(target=unblock)
        helper.start()
        watchdog = asyncio.create_task(c._watchdog())
        try:
            c._emit(s.receive({'t': 'stop', 'stop_ref': 1}))
            assert await asyncio.to_thread(progressed.wait, 4)
            await asyncio.to_thread(helper.join, 1)
            assert not missed.is_set(), 'The file wait prevented the watchdog from executing'
            assert s.core.latch and s.core.applied() == Z
        finally:
            release.set()
            watchdog.cancel()
            await asyncio.gather(watchdog, return_exceptions=True)
            await asyncio.to_thread(helper.join, 1)
            await close_history(s._messages, release)
    asyncio.run(check())


def test_server_archive_limit_warns_without_stop_before_waiting_for_writer_cancellation(monkeypatch):
    from websockets.exceptions import ConnectionClosed
    from websockets.frames import Close
    from websockets.asyncio import client as ws_client
    async def check():
        canceled, release = asyncio.Event(), asyncio.Event()
        s, _ = running([0.0])
        # No spill is needed to reproduce a transport that stalls during teardown.
        s.pop_history(MAX_BUFFER)
        commands = []
        class Sink:
            def apply(self, command):
                commands.append(command)
        class Socket:
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                pass
        c = Client(s, Sink(), Settings('ws://127.0.0.1:1', 'fake-token'))
        async def reader(ws):
            # connect() clears old authority; emulate a fresh running lease.
            active, _ = running([0.0])
            active.pop_history(MAX_BUFFER)
            c.session = active
            active.before_history = c._before_history
            c._ensure_history()
            assert active.core.out != Z
            await asyncio.sleep(0)
            raise ConnectionClosed(Close(1013, 'ROBOT_ARCHIVE_LIMIT'), Close(1013, 'ROBOT_ARCHIVE_LIMIT'), True)
        async def writer(ws, queue):
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                canceled.set()
                await release.wait()
        monkeypatch.setattr(ws_client, 'connect', lambda *a, **kw: Socket())
        monkeypatch.setattr(c, '_reader', reader)
        monkeypatch.setattr(c, '_writer', writer)
        task = asyncio.create_task(c._network())
        try:
            await asyncio.wait_for(canceled.wait(), 1)
            # 서버 보관 한도 닫힘: 알림만 (STOP · 잠금 · 세대 그대로, 팀장 규칙 · Codex VERIFY-ECHO)
            assert c.storage_warned and not c.session.core.latch
            assert not any(x.kind == 'stop' for x in commands)
        finally:
            release.set()
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            for history in (s._messages, c.session._messages):
                history.close()
    asyncio.run(check())


def test_spill_file_has_enforced_eight_mib_limit():
    import sqlite3
    from pathlib import Path
    from foothold_agent.link.history import History
    h = History(0, lambda _: True)
    try:
        full = False
        try:
            h.append(b'x' * (9 * 1024 * 1024))
        except sqlite3.OperationalError as error:
            full = 'full' in str(error).lower()
        assert full, 'SQLite must enforce the physical file ceiling'
        assert (Path(h.file.name) / 'history.sqlite').stat().st_size <= 8 * 1024 * 1024
    finally:
        h.close()


def test_history_append_failure_counts_a_drop_without_stop_or_lock():
    # 저장이 기록을 받지 못해도 (입장 닫힘 · 파일 오류) 잠그지 않고 버린 수로 알린다 (팀장 규칙 · Codex VERIFY-ECHO)
    s, _ = running([0.0])
    generation, moving = s.core.stop_gen, s.core.out
    def broken(message, **kw):
        raise OSError('history storage unavailable')
    s._messages.append = broken
    dropped = s._buffer_dropped
    s.retain([{'t': 'event', 'code': 'SERVER_LINK_LOST', 'data': {}}])
    assert s._buffer_dropped == dropped + 1
    assert not s.core.latch and s.core.stop_gen == generation and s.core.out == moving != Z
