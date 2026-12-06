"""서버가 스스로 1013 으로 닫는 길은 까닭 (close_reason) 과 로그 한 줄을 남긴다 (8830 12/04 04:53 조사).

그 밤 끊김 10 건은 close_reason 이 비어 어느 길인지 가를 수 없었다. event loop 지연도 잰다.
"""
import asyncio
import logging
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from apps.server.fh_server.realtime import Peer
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state  # noqa: F401  (rt: fixture)
from .test_realtime_review import Sink, run
from .test_restart_quiet_disconnect import wait_disconnect


def test_full_send_queue_closes_1013_with_reason(client, rt, caplog):
    async def check():
        peer = Peer(Sink(), queue=asyncio.Queue(1))
        assert rt.put(peer, {'t': 'state'}) is True
        assert rt.put(peer, {'t': 'state'}) is False
        await asyncio.sleep(.05)
        return peer
    peer = run(client, check)
    assert peer.socket.closed == [1013]
    assert peer.close_reason == 'send_queue_full'
    assert any('closed 1013 (send_queue_full)' in r.getMessage() for r in caplog.records)


class StuckSink(Sink):
    async def send_json(self, body):
        raise asyncio.TimeoutError()


def test_reply_send_timeout_closes_1013_with_reason(client, rt, caplog):
    async def check():
        peer = Peer(StuckSink())
        peer.urgent.put_nowait({'t': 'reply', 'id': 'x', 'ok': True})
        await asyncio.wait_for(rt.replies(peer), 2)
        return peer
    peer = run(client, check)
    assert peer.socket.closed == [1013]
    assert peer.close_reason in ('reply_send_timeout', 'reply_send_failed')
    assert any('closed 1013 (reply_send_' in r.getMessage() for r in caplog.records)


def test_loop_lag_watch_logs_a_blocked_loop(client, rt, caplog):
    caplog.set_level(logging.WARNING)
    async def check():
        task = asyncio.create_task(rt.loop_lag_watch(tick=.02, warn=.05, every=.1))
        await asyncio.sleep(.03)
        import time
        time.sleep(.2)  # block the loop the way a busy PC did
        await asyncio.sleep(.2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    run(client, check)
    lines = [r.getMessage() for r in caplog.records if 'Event loop lag' in r.getMessage()]
    assert lines and 'late ticks' in lines[0]


def test_queue_full_reason_reaches_the_disconnect_event(client, seeded, rt, monkeypatch, caplog):
    """큐 포화 1013 은 연결 정리가 close_retry 보다 먼저 돌아도 DB 사건에 까닭이 남는다 (Codex 검증 12/04 06:43)."""
    rid = str(seeded['robots']['mine'])
    original_receive = rt.receive

    async def receive_with_ready_frame(ws, *, agent=False):
        frame = await original_receive(ws, agent=agent)
        if agent and frame.get('t') == 'state':
            peer = rt.agents[rid]
            peer.queue = asyncio.Queue(maxsize=1)
            assert rt.put(peer, {'t': 'state'})
            assert not rt.put(peer, {'t': 'state'})
        return frame

    monkeypatch.setattr(rt, 'receive', receive_with_ready_frame)
    with agent(client, seeded) as socket:
        socket.send_json(state())
        with pytest.raises(WebSocketDisconnect) as closed:
            receive(socket, 'never')
        assert closed.value.code == 1013
    events, _ = wait_disconnect(seeded)
    assert events[-1]['close_reason'] == 'send_queue_full', events[-1]
    assert any(f'closed 1013 (send_queue_full): agent {rid}' in r.getMessage() for r in caplog.records)


def test_slow_screen_keeps_one_state_per_robot_and_stays_open(client, seeded, rt):
    """8830 12/06 send_queue_full: 화면 보내기가 막힌 동안 0.1 초 state 가 128 칸을 채워 관제가 1013 으로 끊겼다.
    막힌 동안 로봇마다 못 보낸 state 는 하나만 두고, 풀리면 최신 state 가 다시 흐른다 (연결은 그대로)."""
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(state())
        assert reply(ws, send(ws, 'sub', robots=[rid], streams=['state']))['ok']
        receive(ws, 'state')

        async def stall():
            peer = next(iter(rt.screens.values()))
            async with peer.send_lock:  # 보내기가 막힌 화면 (느린 소비자)
                await asyncio.sleep(1.5)  # 막히지 않으면 0.1 초마다 state 15 개가 쌓인다
                states = [item for item in list(peer.queue._queue)
                          if item.get('_delivery', item).get('t') == 'state']
            return peer, len(states)
        peer, queued = run(client, stall)
        assert queued <= 1, queued
        assert not peer.closing and peer.close_reason is None
        ag.send_json(state(41))
        while receive(ws, 'state')['stop_gen'] != 41:
            pass


def test_fleet_of_16_stalled_screen_is_not_closed(client, rt, monkeypatch):
    """8830 규모: 관제 화면 하나가 로봇 16 대 state 를 구독하고 보내기가 2 초 멈춘다 (DB 읽기 1.4 s · 루프 지연 1.6 s 관측).
    고침 전에는 16 x 10 Hz 가 128 칸을 0.8 초에 채워 1013 send_queue_full. 이제 큐에는 로봇마다 하나뿐."""
    rids = [f'00000000-0000-4000-8000-{i:012d}' for i in range(16)]

    async def fresh(peer):
        return None
    monkeypatch.setattr(rt, 'refresh_policy', fresh)
    monkeypatch.setattr(rt, 'cached_access', lambda *a, **k: None)
    monkeypatch.setattr(rt, 'shared_screen_state', lambda rid: {'t': 'state', 'robot': rid})

    async def check():
        peer = Peer(Sink())  # 기본 큐 128 칸 · 꺼내는 writer 없음 (막힌 화면)
        peer.subscriptions = {rid: {'state'} for rid in rids}
        task = asyncio.create_task(rt.screen_watch(peer))
        await asyncio.sleep(2)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return peer
    peer = run(client, check)
    assert peer.close_reason is None and peer.socket.closed == []
    # 처음 차례의 전이 16 개 (로봇마다 첫 state) + 연속 state 차례 표 하나. 그 뒤 2 초 동안 더 쌓이지 않는다
    assert peer.queue.qsize() == 17 and len(peer.state_dirty) == 16


def test_screen_writer_sends_state_on_a_short_cached_read_without_waiting_for_db(client, seeded, rt):
    """뿌리 (Codex 11:45 · 팀장): 권한 DB 읽기가 0.3~1.4 초 걸리면 스냅숏이 0.5 초를 넘겨, 화면 writer 가 프레임마다
    refresh_policy (DB) 를 기다리며 큐를 채웠다. 보기 프레임은 SCREEN_READ_STALE_S (0.5 초, 5 차 검증 뒤 예전 값) 안의 스냅숏이면
    DB 를 기다리지 않고 보낸다. 그보다 오래되면 새 권한을 기다린다 (보내지 않음). 주기 state 는 큐 밖이라 기다려도 큐는 차지 않는다."""
    from dataclasses import replace
    from apps.server.fh_server.realtime import SCREEN_READ_STALE_S
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(state(30))
        assert reply(ws, send(ws, 'sub', robots=[rid], streams=['state']))['ok']
        receive(ws, 'state')
        hold = {}

        async def stall_db(age):
            peer = next(iter(rt.screens.values()))
            hold.setdefault('release', asyncio.Event())
            hold['calls'] = 0
            if 'real' not in hold:
                hold['real'] = rt.refresh_policy

                async def blocked(p, **kw):  # 권한 DB 가 멈춘 것처럼 (화면 틱도 멈춘다)
                    hold['calls'] += 1
                    await hold['release'].wait()
                    return await hold['real'](p, **kw)
                rt.refresh_policy = blocked
            await asyncio.sleep(.05)
            peer.policy = replace(peer.policy, checked=rt.clock() - age)
            body = dict(rt.shared_screen_state(rid), stop_gen=99 if age < SCREEN_READ_STALE_S else 98)
            assert rt.put(peer, body)
            return peer

        peer = run(client, lambda: stall_db(SCREEN_READ_STALE_S - .25))
        got = receive(ws, 'state')  # DB 를 기다리지 않고 바로 간다
        while got.get('stop_gen') != 99:
            got = receive(ws, 'state')
        peer = run(client, lambda: stall_db(SCREEN_READ_STALE_S + .5))

        async def waited():
            await asyncio.sleep(.4)
            sent = peer.queue.qsize() == 0 and hold['calls'] > 0
            del rt.refresh_policy  # 인스턴스 덮어쓰기를 걷고 DB 를 푼다
            hold['release'].set()
            return sent
        assert run(client, waited) is True  # 너무 오래된 스냅숏: writer 가 새 권한을 기다린다
        got = receive(ws, 'state')
        while got.get('stop_gen') != 98:
            got = receive(ws, 'state')


def test_latched_speed_jitter_at_threshold_makes_one_transition(rt):
    """잠긴 채 (STOP 적용 · 출력 0) 속도만 0.05 를 오가면 전이는 처음 확인 한 번뿐 (히스테리시스). 풀리면 다시 전이."""
    rid = '00000000-0000-4000-8000-000000000001'

    def key(speed, latched=True, gen=5):
        return rt.state_transition_key(rid, {'t': 'state', 'robot': rid, 'latched': latched, 'stop_applied': latched or None,
                                             'applied': [0, 0, 0], 'speed': speed, 'stop_gen': gen})
    keys = [key(s) for s in (0.2, 0.04, 0.051, 0.049, 0.06, 0.03, 0.051)]
    assert keys[0] != keys[1] and len(set(keys[1:])) == 1
    assert key(0.051, latched=False) != keys[-1]
    assert key(0.06, gen=6) != key(0.04, gen=6)  # 새 STOP 세대는 다시 확인부터


def test_send_gap_is_logged_per_peer_max(client, rt, caplog):
    """8830 12/06 15:44 3 초 침묵 끊김 조사용: 피어별 최대 송신 공백이 1 초를 넘으면 한 줄, 1013 줄에도 마지막 송신 · 최대 공백."""
    async def check():
        peer = Peer(Sink(), queue=asyncio.Queue(1))
        await rt.send_body(peer, {'t': 'reply', 'id': '1'})
        peer.tx_at = rt.clock() - 1.5  # 1.5 초 동안 아무것도 못 보냄
        await rt.send_body(peer, {'t': 'reply', 'id': '2'})
        await rt.send_body(peer, {'t': 'reply', 'id': '3'})  # 짧은 공백은 줄을 남기지 않는다
        rt.put(peer, {'t': 'state'})
        rt.put(peer, {'t': 'state'})
        await asyncio.sleep(.05)
        return peer
    peer = run(client, check)
    assert 1.5 <= peer.tx_gap_max < 2
    gaps = [r.getMessage() for r in caplog.records if 'Realtime send gap' in r.getMessage()]
    assert len(gaps) == 1 and 'send gap 1.5' in gaps[0], gaps
    closed = [r.getMessage() for r in caplog.records if 'closed 1013 (send_queue_full)' in r.getMessage()]
    assert closed and 'max send gap 1.5' in closed[0], closed


def test_ping_replies_keep_flowing_while_the_screen_writer_waits_on_db(client, seeded, rt):
    """화면 writer 가 권한 DB 를 2.5 초 기다려도 ping 응답 (urgent 길) 은 따로 나가, 웹 SILENT_MS (3 초) 안에 늘 프레임이 있다.
    주기 state 는 큐 밖이라 그동안 큐도 차지 않는다."""
    from dataclasses import replace
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        ag.send_json(state(30))
        assert reply(ws, send(ws, 'sub', robots=[rid], streams=['state']))['ok']
        receive(ws, 'state')
        peer = next(iter(rt.screens.values()))
        hold = {'release': None}
        real = rt.refresh_policy

        async def blocked(p, **kw):
            if hold['release'] is not None and not hold['release'].is_set():
                if asyncio.current_task() is hold.get('writer'):
                    hold['entered'] = rt.clock()
                await hold['release'].wait()  # 권한 DB 가 멈춘 것처럼 (모든 읽기)
            return await real(p, **kw)

        async def stall():
            hold['release'] = asyncio.Event()
            hold['writer'] = next(t for t in asyncio.all_tasks() if t.get_coro().__qualname__.endswith('.writer')
                                  and t.get_coro().cr_frame and t.get_coro().cr_frame.f_locals.get('peer') is peer)
            rt.refresh_policy = blocked
            peer.policy = replace(peer.policy, checked=rt.clock() - 1.0)  # writer 는 다음 로봇 프레임에서 DB 를 기다린다
            return rt.clock()

        run(client, stall)
        times, end = [], time.monotonic() + 2.5
        async def event():  # 로봇 사건: writer 가 이 프레임에서 오래된 권한 때문에 DB 를 기다린다
            assert rt.put(peer, {'t': 'event', 'robot': rid, 'code': 'RUN_HANDOVER_FAILED', 'data': {}})
        run(client, event)
        while time.monotonic() < end:
            got = reply(ws, send(ws, 'ping'))  # 권한이 오래되어 POLICY_STALE 이어도 응답 프레임은 온다
            assert got is not None
            times.append(time.monotonic())
            time.sleep(.5)

        async def unblock():
            stuck = 'entered' in hold and not hold['writer'].done()
            del rt.refresh_policy
            hold['release'].set()
            return stuck, peer.queue.qsize(), peer.close_reason
        stuck, qsize, reason = run(client, unblock)
        assert stuck and reason is None and qsize <= 2, (stuck, qsize, reason)
        assert len(times) >= 4 and max(y - x for x, y in zip(times, times[1:])) < 1.5, times
