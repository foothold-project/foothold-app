"""Codex ROBOT3G (VERIFY-ROBOT3G-CODEX.md) 독립 재현 probe_round7.py 를 옮김. 바꾼 곳은 표식 한 줄과 after-retry-check 기대 (아래 주석).

Round 7 mock probes. Uses real Gate, Session, and LowState parser with fake SDK."""

from collections import deque
import asyncio
import inspect
import sys
from threading import Event, Thread
from time import monotonic
from types import SimpleNamespace

import pytest

from foothold_agent.go2_direct.sink import Go2Sink, OutputError
from test_go2_feedback import low
from test_go2_reconnect_resume import GatedRig
from test_go2_remote_priority import packet


ZERO = (0.0, 0.0, 0.0)


def input_sample(rig, data):
    rig.seq += 1
    sample = low(rig.seq)
    sample.wireless_remote = data
    rig.inputs.lowstate(sample)


def prepare(monkeypatch):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    target = tuple(sink.client.calls[-1][1])
    assert target[0] > 0.0
    input_sample(rig, packet())
    assert sink.remote.snapshot()[0] is False
    return rig, sink, target


def fake_sdk(rig, sink, target, outcomes):
    calls, codes = [], deque(outcomes)
    state = {'target': target}

    def move(lane, *axes):
        code = codes.popleft() if axes == ZERO and codes else 0
        calls.append((lane, 'Move', axes, code, sink.remote.snapshot()[0],
                      sink._hand_yield(), monotonic()))
        if code == 0:
            state['target'] = axes
        return code

    def stop(lane):
        calls.append((lane, 'StopMove', (), 0, sink.remote.snapshot()[0],
                      sink._hand_yield(), monotonic()))
        state['target'] = ZERO
        return 0

    for lane, sdk in (('normal', sink.client), ('emergency', sink.emergency_client)):
        sdk.Move = lambda *axes, lane=lane: move(lane, *axes)
        sdk.StopMove = lambda lane=lane: stop(lane)
    return calls, state


def close(rig, reason):
    if reason == 'revoke':
        rig.frame('field_approval', expires_at=None)
    elif reason == 'expiry':
        rig.clock.value = rig.gate.deadline
        assert not rig.gate.allowed()
    elif reason == 'nic':
        rig.gate.nic_matches = lambda: False
        assert not rig.gate.allowed()
    elif reason == 'identity':
        rig.inputs.lowstate(low(rig.seq + 1, sn=(9876, 5432)))
        assert not rig.gate.allowed()
    elif reason == '4403':
        rig.client._emit(rig.session.transport_closed(4403, retry=False))
    elif reason == '1006':
        rig.client._emit(rig.session.transport_closed(1006, retry=True))
    elif reason == 'disconnect':
        rig.client._emit(rig.session.disconnect())
    elif reason == 'link-timeout':
        rig.clock.value += 3.1
        rig.feed()
        rig.client._emit(rig.session.tick())
        assert rig.session.link_lost
    else:
        raise AssertionError(reason)


@pytest.mark.parametrize('source', ['revoke', 'expiry', 'nic', 'identity', '4403', '1006', 'disconnect', 'link-timeout'])
@pytest.mark.parametrize('fail_first', [False, True])
def test_gate_output_and_retry(monkeypatch, source, fail_first):
    rig, sink, target = prepare(monkeypatch)
    calls, state = fake_sdk(rig, sink, target, [3102, 0] if fail_first else [0])
    close(rig, source)
    rig.run(16)
    moves = [call for call in calls if call[1] == 'Move']
    print(f'closure={source} closed={sink._closed.is_set()} calls={[call[:-1] for call in calls]} '
          f'retry_ms={[round((b[-1]-a[-1])*1000,1) for a,b in zip(moves,moves[1:])]} target={state["target"]}')
    assert moves and all(call[1:3] == ('Move', ZERO) for call in calls)
    assert state['target'] == ZERO
    if fail_first:
        assert moves[0][3] == 3102 and moves[1][3] == 0
        if sink._closed.is_set() and source not in ('1006', 'disconnect', 'link-timeout'):
            assert .018 <= moves[1][-1]-moves[0][-1] < .15


@pytest.mark.parametrize('source', ['revoke', '4403'])
@pytest.mark.parametrize('hand', ['stick', 'released-L2+A'])
@pytest.mark.parametrize('phase', ['before-retry-check', 'last-posture-read', 'after-retry-check'])
def test_handset_beats_retry(monkeypatch, source, hand, phase):
    rig, sink, target = prepare(monkeypatch)
    calls, _ = fake_sdk(rig, sink, target, [3102, 0])
    start, done = Event(), Event()
    samples = []

    def low_state_callback():
        if not start.wait(2):
            return
        if hand == 'stick':
            input_sample(rig, packet(ly=0.8))
        else:
            rig.clock.value += 0.01
            input_sample(rig, packet(keys=(1 << 5) | (1 << 8)))
            rig.clock.value += 0.60
            input_sample(rig, packet())
        samples.append((sink.remote.snapshot()[0], sink._hand_yield()))
        done.set()

    anchors = {
        'before-retry-check': (Go2Sink._quiet_zero, 'CLOSE_ZERO_RETRY_S', '_quiet_zero'),
        # 표식만 고친 줄 모양에 맞춤 (재시도의 자세 조회 줄)
        'last-posture-read': (Go2Sink._quiet_zero, 'free = not (retrying and self._resting_for_stop', 'hand_free'),
        'after-retry-check': (Go2Sink._call, 'code = sdk(*args)', '_call'),
    }
    func, anchor, name = anchors[phase]
    lines, first = inspect.getsourcelines(func)
    line = next(first + offset for offset, text in enumerate(lines) if anchor in text)
    hits = []

    def trace(frame, event, _arg):
        if (event == 'line' and frame.f_code.co_name == name and frame.f_lineno == line
                and calls and not hits):
            assert len(calls) == 1 and calls[0][1:4] == ('Move', ZERO, 3102)
            hits.append((name, line))
            start.set()
            assert done.wait(1), 'handset must be observed before resuming the output worker'
        return trace

    callback = Thread(target=low_state_callback)
    callback.start()
    previous = sys.gettrace()
    try:
        sys.settrace(trace)
        close(rig, source)
    finally:
        sys.settrace(previous)
        start.set()
        callback.join(2)
    assert hits == [(name, line)] and samples == [(hand == 'stick', True)] and not callback.is_alive()
    print(f'closure={source} phase={phase} hand={hand} point={hits} '
          f'published={samples} calls={[call[:-1] for call in calls]}')
    if phase == 'after-retry-check':
        # 마지막 손 확인 (SDK 직전) 이 끝난 뒤 · SDK 진입 전에 들어온 손 입력은 호스트가 거둘 수 없다 (작성자 판단 ·
        # 팀장 「확인과 SDK 사이 창은 크기를 적음」). 이미 확인을 지난 Move(0) 1 건까지만, StopMove 는 0.
        assert len(calls) == 2 and calls[1][1:3] == ('Move', ZERO)
        return
    assert len(calls) == 1, 'retry must yield to the observed handset input'


@pytest.mark.parametrize('source', ['revoke', 'expiry', '4403', '1006', 'disconnect', 'link-timeout'])
def test_existing_human_stop_is_remembered_without_new_close_stop(monkeypatch, source):
    rig, sink, target = prepare(monkeypatch)
    calls, _ = fake_sdk(rig, sink, target, [])
    rig.frame('stop', cause='user_stop')
    rig.run(3)
    assert rig.session.operator_stop and any(call[1] == 'StopMove' for call in calls)
    calls.clear()
    close(rig, source)
    rig.run(4)
    closure_calls = [call[:-1] for call in calls]
    rig.up()
    rig.run(10)
    retained = rig.session.operator_stop and not rig.resumed()
    print(f'prior_app_stop closure={source} closure_calls={closure_calls} retained={retained}')
    assert retained and all(call[1:3] == ('Move', ZERO) for call in closure_calls)


@pytest.mark.parametrize('source', ['revoke', '4403'])
def test_retry_is_bounded_under_repeated_failures(monkeypatch, source):
    rig, sink, target = prepare(monkeypatch)
    calls, state = fake_sdk(rig, sink, target, [3102] * 10)
    close(rig, source)
    rig.run(12)
    print(f'closure={source} consecutive_failures calls={[call[:-1] for call in calls]} target={state["target"]}')
    assert len(calls) == 3 and all(call[1:4] == ('Move', ZERO, 3102) for call in calls)


def test_server_archive_gate_emits_no_autonomous_stop(monkeypatch):
    from apps.server.fh_server.realtime import Realtime

    rig, sink, target = prepare(monkeypatch)
    calls, _ = fake_sdk(rig, sink, target, [])
    sent, close_codes = [], []

    async def send_body(_peer, body):
        sent.append(body.copy())
        rig.client._emit(rig.session.receive(body))
        sink.drain()
        sink.check_watchdog()

    async def socket_close(*, code, reason):
        close_codes.append((code, reason))
        rig.client._emit(rig.session.transport_closed(code, retry=True))

    server = SimpleNamespace(send_body=send_body, arbiter=SimpleNamespace(
        robot=lambda _rid: SimpleNamespace(stop_ref=7)))
    peer = SimpleNamespace(socket=SimpleNamespace(close=socket_close))
    asyncio.run(Realtime.close_archive_source(server, 'fake', peer))
    rig.run(4)
    print(f'archive server_frames={sent} close_codes={close_codes} sdk={[call[:-1] for call in calls]}')
    assert close_codes == [(1013, 'ROBOT_ARCHIVE_LIMIT')]
    assert not any(frame['t'] == 'stop' for frame in sent)
    assert all(call[1:3] == ('Move', ZERO) for call in calls)


@pytest.mark.parametrize('already_stopped', [False, True])
def test_app_socket_disconnect_and_same_session_rebind(monkeypatch, already_stopped):
    from apps.server.fh_server.leases import Actor, Arbiter, Holder
    from apps.server.fh_server.realtime import Realtime

    rig, sink, target = prepare(monkeypatch)
    calls, _ = fake_sdk(rig, sink, target, [])
    if already_stopped:
        rig.frame('stop', cause='user_stop')
        rig.run(3)
        assert rig.session.operator_stop and any(call[1] == 'StopMove' for call in calls)
        calls.clear()
    seen = []
    old = Actor('same-user', 'same-login', 'socket-old', client='app')
    new = Actor('same-user', 'same-login', 'socket-new', client='app')
    arbiter = Arbiter(rig.clock)
    holder = Holder(old, 'fake-lease', rig.clock(), rig.clock(), agent_seq=rig.cmd_seq)
    arbiter.robot('robot').holder = holder

    def apply(effects):
        for effect in effects:
            if effect.target == 'agent':
                seen.append(effect.body.copy())
                rig.client._emit(rig.session.receive(effect.body))

    server = SimpleNamespace(arbiter=arbiter, agents={'robot': SimpleNamespace(server_drive_axes=target)},
                             apply=apply, run_continues=lambda _rid: False)
    Realtime.disconnect_pending(server, old)
    rig.run(3)
    closing = [call[:-1] for call in calls]
    assert [body['t'] for body in seen] == ['cmd'] and seen[0]['axes'] == list(ZERO)
    assert all(call[1:3] == ('Move', ZERO) for call in closing)
    assert not rig.session.operator_stop if not already_stopped else rig.session.operator_stop
    assert arbiter.rebind('robot', new, lambda connection: connection == old.connection)
    assert holder.actor == new and holder.lease_id == 'fake-lease'
    calls.clear()
    apply(arbiter.cmd('robot', new, holder.lease_id, 1, list(ZERO)))
    apply(arbiter.cmd('robot', new, holder.lease_id, 2, [1.5, 0, 0]))
    rig.run(2)
    moved = any(call[1] == 'Move' and call[2] != ZERO for call in calls)
    print(f'app_rebind prior_STOP={already_stopped} frames={[frame["t"] for frame in seen]} '
          f'closing={closing} moved={moved} operator_stop={rig.session.operator_stop}')
    assert moved is not already_stopped and not any(frame['t'] == 'unlock' for frame in seen)


def test_agent_output_fault_never_creates_stopmove(monkeypatch):
    rig, sink, target = prepare(monkeypatch)
    calls, _ = fake_sdk(rig, sink, target, [])
    good_move = sink.client.Move

    def fail_nonzero(*axes):
        if axes == ZERO:
            return good_move(*axes)
        calls.append(('normal', 'Move', axes, 3201, False, False, monotonic()))
        return 3201

    monkeypatch.setattr(sink.client, 'Move', fail_nonzero)
    rig.cmd(1.5)
    rig.clock.value += .05
    with pytest.raises(OutputError, match='normal SDK output failed'):
        sink.drain()
    print(f'agent_fault sdk={[call[:-1] for call in calls]} '
          f'operator_stop={sink._operator_stop} without_app_stop={not rig.session.operator_stop}')
    assert calls[0][1] == 'Move' and calls[0][2] != ZERO and calls[0][3] == 3201
    assert not any(call[1] == 'StopMove' for call in calls[1:])


@pytest.mark.parametrize('source', ['revoke', 'expiry', '4403', '1006', 'disconnect', 'link-timeout'])
def test_affirmatively_renewed_connection_resumes_without_unlock(monkeypatch, source):
    rig, _, _ = prepare(monkeypatch)
    close(rig, source)
    rig.run(4)
    # For 4403, this deliberately models a new accepted connection, since the
    # rejected socket itself is configured never to retry.
    rig.up()
    rig.run(10)
    sink = rig.gate.active.sink
    moved = rig.resumed()
    print(f'resumed closure={source} moved={moved} core_latch={rig.session.core.latch} '
          f'sink_latch={sink.latched} operator_stop={rig.session.operator_stop}')
    assert moved and not rig.session.operator_stop


@pytest.mark.parametrize('failure', [3104, 3201, OSError, RuntimeError, ValueError])
def test_closing_zero_retries_the_failed_sdk_call(monkeypatch, failure):
    rig, sink, target = prepare(monkeypatch)
    calls, state = fake_sdk(rig, sink, target, [])
    good_move = sink.emergency_client.Move

    def sometimes_fails(*axes):
        if calls:
            return good_move(*axes)
        assert axes == ZERO
        detail = failure if isinstance(failure, int) else failure.__name__
        calls.append(('emergency', 'Move', axes, detail, False, False, monotonic()))
        if isinstance(failure, int):
            return failure
        raise failure('fake SDK exception')

    monkeypatch.setattr(sink.emergency_client, 'Move', sometimes_fails)
    close(rig, 'revoke')
    rig.run(12)
    print(f'zero_failure={failure} sdk={[call[:-1] for call in calls]} target={state["target"]}')
    assert len(calls) == 2 and all(call[1:3] == ('Move', ZERO) for call in calls)
    assert calls[1][3] == 0 and state['target'] == ZERO and sink._closed.is_set()
