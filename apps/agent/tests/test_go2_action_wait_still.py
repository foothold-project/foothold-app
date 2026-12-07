"""동작 앞 정지에 자기가 걸리지 않음 (12/07 실기 앉기 거절 · /home/jay/data/foothold/sit-refuse-1624/REPORT.md).

앱 일어서기 뒤 몸은 1002 (서서 잠금) 에 머문다. 동작 요청이 앞에 거는 정지가 몸을 1002 → 100 으로 바꿔 몸이 잠깐
「안 멈춤」 으로 보이면, 받은 일감은 거절하지 않고 시한 (2 s) 안에 몸이 멈추기를 기다렸다 보낸다. 사람 이동 입력은
그대로 바로 MOVING. 결과는 바뀔 때마다 GO2_ACTION_RESULT 한 줄 (그때 몸 상태 포함).
"""
import logging
import pytest
from foothold_agent.go2_direct.actions import TIMEOUT_S
from test_go2_posture import rig
from test_go2_actions import send

ACTS = ['Sit', 'StandDown', 'Stretch', 'Hello', 'Heart']   # 앉기 · 엎드리기 · 기지개 · 악수 · 하트 (순정 SDK)


class ResultFile:
    """GO2_ACTION_RESULT 는 logging 이 아니라 자기 파일 (sink.action_log_path) 로 간다 (Codex VERIFY-SIT-6 막음 2)."""
    def __init__(self, path):
        self.path = path

    @property
    def lines(self):
        return self.path.read_text().splitlines() if self.path.exists() else []


@pytest.fixture(autouse=True)
def results(tmp_path, monkeypatch):
    from foothold_agent.go2_direct.sink import Go2Sink
    path = tmp_path / 'action-results.log'
    monkeypatch.setattr(Go2Sink, 'action_log_path', str(path))
    return ResultFile(path)


def stops(normal, emergency):
    return sum(1 for c in normal.calls + emergency.calls if c[0] == 'StopMove')


def settle(clock, measured, sink, seconds):
    end = clock.value + seconds
    while clock.value < end:
        clock.value += .05
        measured(0, error_code=100)
        sink.drain()


def standing_after_app_stand_up(action):
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=1002)   # 앱 일어서기 뒤 서서 잠금
    settle(clock, measured, sink, .5)
    normal.calls.clear(); emergency.calls.clear()
    calls = []
    setattr(normal, action, lambda *a: calls.append(action) or 0)
    send(frame, action)
    assert sink.actions.result['status'] == 'RUNNING'   # 요청 순간 몸은 멈춰 있었다
    # 앞 정지가 몸을 1002 → 100 으로 바꾸는 순간: 몸통이 잠깐 흔들림
    measured(0, error_code=100, velocity=(.12, 0., 0.))
    return clock, sink, normal, emergency, measured, calls


@pytest.mark.parametrize('action', ACTS)
def test_pre_stop_wobble_waits_then_sends_once(action, results):
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up(action)
    sink.drain()
    assert calls == [] and sink.actions.result['status'] == 'RUNNING'   # 거절하지 않고 기다림
    before = stops(normal, emergency)
    settle(clock, measured, sink, 1.)
    assert calls == [action]
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'SDK_ACCEPTED')
    assert stops(normal, emergency) == before   # 기다리는 동안 새 정지 없음
    assert not sink.latched
    lines = [line for line in results.lines if line.startswith('GO2_ACTION_RESULT')]
    assert any(f'action={action} status=SUCCEEDED code=SDK_ACCEPTED' in line for line in lines), lines


def test_wobble_that_never_settles_ends_moving_without_sending(results):
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up('Sit')
    end = clock.value + TIMEOUT_S + .2
    while clock.value < end:
        clock.value += .05
        measured(0, error_code=100, velocity=(.12, 0., 0.))
        sink.drain()
    assert calls == []
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')
    line = next(line for line in results.lines if 'code=MOVING' in line)
    assert line.startswith('GO2_ACTION_RESULT') and 'action=Sit status=FAILED' in line
    assert 'motion_state=100' in line and 'settled=False' in line


def test_operator_input_during_wait_still_rejects_at_once():
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up('Sit')
    sink.pending = (.1, 0., 0.)
    sink.drain()
    assert calls == [] and sink.actions.result['code'] == 'MOVING' and sink.actions.result['status'] == 'FAILED'


def test_rejection_at_request_is_logged_with_body_state(results):
    _, sink, normal, _, _, _, measured, frame = rig(0)
    measured(0, velocity=(.1, 0, 0))
    send(frame, 'Sit')
    assert sink.actions.result['code'] == 'MOVING'
    assert any(line.startswith('GO2_ACTION_RESULT request_id=request action=Sit status=REJECTED code=MOVING')
               for line in results.lines)


def test_lowlevel_stand_up_then_each_action_goes_to_runner_and_is_logged(tmp_path, monkeypatch, results):
    """저수준 (START): 일어서기 (START+UP) 뒤 앉기 · 엎드리기 · 기지개 · 악수 · 하트가 실행기 키로 가고 결과가 한 줄씩 남는다."""
    import socket
    from foothold_agent.go2_direct.actions import LOWLEVEL
    from test_go2_actions import start_rig, recv_key
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(1.)
    try:
        _, (_, sink, normal, emergency, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False   # 「조종 시작」 뒤 흉내
        frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
        assert sink.posture_result['code'] == 'RUNNER_SENT'
        recv_key(rx)
        for i, action in enumerate(ACTS):
            send(frame, action, request_id=f'r{i}')
            assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'RUNNER_SENT'), action
            assert recv_key(rx)['key'] == LOWLEVEL[action]
        lines = [line for line in results.lines if line.startswith('GO2_ACTION_RESULT')]
        for i, action in enumerate(ACTS):
            assert any(f'request_id=r{i} action={action} status=SUCCEEDED code=RUNNER_SENT' in line for line in lines), lines
        assert not sink.latched
    finally:
        rx.close()


# Codex VERIFY-SIT (9f44968ff) 막음 넷: /home/jay/data/foothold/r3k/verify-sit-9f44/verify_*.py 를 시험으로.
def waiting_rig(watchdog=False):
    r = rig(0)
    clock, sink, normal, emergency, session, client, measured, frame = r
    settle(clock, measured, sink, .5)
    measured(0, error_code=1002)
    sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    calls = []
    normal.Sit = lambda: calls.append(clock()) or 0
    send(frame, 'Sit')
    clock.value += .05
    measured(0, error_code=100, velocity=(.12, 0., 0.))
    sink.drain()
    if watchdog:
        sink.check_watchdog()
    assert sink.actions.job is not None and sink.actions.job.get('waiting') == 'MOVING'
    return r, calls


@pytest.mark.parametrize('mark', [{}, {'voice': 'drive'}])
def test_human_move_while_waiting_wins(mark):
    (clock, sink, normal, _, session, _, measured, frame), calls = waiting_rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.], **mark)
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')
    settle(clock, measured, sink, .7)
    assert calls == []


def test_waiting_does_not_resend_the_pre_action_stop():
    (clock, sink, normal, emergency, session, _, measured, frame), calls = waiting_rig(watchdog=True)
    before = (normal.calls.count(('StopMove', ())), emergency.calls.count(('StopMove', ())), sink.generation, session.core.stop_gen)
    for _ in range(13):   # 0.65 s 흔들림 · 두 길 모두 돈다
        clock.value += .05
        measured(0, error_code=100, velocity=(.12, 0., 0.))
        sink.drain(); sink.check_watchdog()
    assert sink.actions.result['code'] == 'STARTED' and calls == []
    assert (normal.calls.count(('StopMove', ())), emergency.calls.count(('StopMove', ())), sink.generation, session.core.stop_gen) == before
    assert not sink._operator_stop


def test_deadline_passed_during_sdk_lookup_does_not_send():
    (clock, sink, normal, _, _, _, measured, frame), calls = waiting_rig()
    measured(0, error_code=1002)

    class Delayed(type(normal)):
        @property
        def Sit(self):
            clock.value = sink.actions.job['deadline'] + .01
            frame('ping')
            measured(0, error_code=1002)
            return lambda: calls.append(clock()) or 0
    settle(clock, measured, sink, .0)
    clock.value += .35
    measured(0, error_code=100)
    sink.client = Delayed()
    sink.drain()
    assert calls == [] and sink.actions.result['status'] == 'FAILED' and sink.actions.result['code'] in ('TIMEOUT', 'MOVING')


def watch_result_writes(sink, hook):
    """기록 실이 결과 줄을 파일에 쓰는 순간 (_flush_action_log) 에 hook 을 부른다 (막힌 디스크 흉내 포함)."""
    original = sink._flush_action_log

    def wrapped():
        if not sink._action_queue.empty():
            hook()
        return original()
    sink._flush_action_log = wrapped


def test_result_log_runs_outside_the_output_lock(results):
    (clock, sink, normal, _, _, _, measured, frame), calls = waiting_rig()
    seen = []
    watch_result_writes(sink, lambda: seen.append((sink._lock._is_owned(), sink._output._is_owned())))
    settle(clock, measured, sink, .7)
    assert calls and seen and all(owned == (False, False) for owned in seen), seen
    assert any('code=SDK_ACCEPTED' in line for line in results.lines)


# Codex VERIFY-SIT 2 차 (cf3c61702) 막음 셋: /home/jay/data/foothold/r3k/verify-sit-cf3c/verify_edges.py 를 시험으로.
@pytest.mark.parametrize('mark', [{}, {'voice': 'drive'}])
def test_human_move_before_the_first_recheck_wins(mark):
    clock, sink, normal, _, session, _, measured, frame = rig(0)
    settle(clock, measured, sink, .5)
    calls = []
    normal.Sit = lambda: calls.append(clock()) or 0
    send(frame, 'Sit')
    assert sink.actions.result['code'] == 'STARTED' and not sink.actions.job.get('waiting')
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.], **mark)
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')
    settle(clock, measured, sink, .7)
    assert calls == []


@pytest.mark.parametrize('mark', [{}, {'voice': 'drive'}])
def test_human_move_during_sdk_lookup_is_not_sent(mark):
    (clock, sink, normal, _, _, _, measured, frame), calls = waiting_rig()

    class DuringLookup(type(normal)):
        @property
        def Sit(self):
            frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.], **mark)
            return lambda: calls.append(clock()) or 0
    sink.client = DuringLookup()
    settle(clock, measured, sink, .7)
    assert calls == [] and (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')


def live_after_sit(rig_result):
    clock, sink, normal, _, _, _, measured, frame = rig_result
    settle(clock, measured, sink, .5)
    calls = []
    normal.Sit = lambda: calls.append(clock()) or 0
    send(frame, 'Sit')
    return calls


def test_live_output_worker_does_not_wait_for_the_result_log():
    import threading
    r = rig(0)
    sink = r[1]
    calls = live_after_sit(r)
    entered, release, following = threading.Event(), threading.Event(), threading.Event()
    original = sink.drain

    def stuck():   # 결과 파일 쓰기가 막힘 (느린 디스크)
        if sink.actions.result and sink.actions.result['code'] == 'SDK_ACCEPTED':
            entered.set()
            release.wait(2)

    def counted():
        if entered.is_set():
            following.set()
        return original()
    sink.drain = counted
    sink._offline_test_mode = False
    try:
        sink.start_threads()
        watch_result_writes(sink, stuck)
        assert entered.wait(1), sink.actions.result
        assert following.wait(.15)   # 기록이 막혀도 정상 출력 다음 틱은 돈다
    finally:
        release.set()
        sink.close()
    assert len(calls) == 1


def test_result_lines_never_use_the_shared_log_handlers(results):
    """Codex VERIFY-SIT-6 막음 2: 공용 핸들러 (루트 · 표준 오류) 가 막혀 있어도 결과 줄은 거기로 가지 않는다.
    결과 파일 쓰기까지 막혀도 앱 STOP 처리와 출력 잠금은 150 ms 안에 끝난다. 정지 · 잠금 기록은 475b 그대로."""
    import threading
    r = rig(0)
    clock, sink, normal, _, _, _, measured, frame = r
    live_after_sit(r)
    entered, release, seen = threading.Event(), threading.Event(), []

    class Shared(logging.Handler):
        def emit(self, record):
            seen.append(record.getMessage())

    def stuck():
        if sink.actions.result and sink.actions.result['code'] == 'SDK_ACCEPTED':
            entered.set()
            release.wait(2)
    root = logging.getLogger(); shared = Shared(); root.addHandler(shared)
    sink._offline_test_mode = False
    try:
        sink.start_threads()
        watch_result_writes(sink, stuck)
        assert entered.wait(1), sink.actions.result
        done = threading.Event()
        threading.Thread(target=lambda: (frame('stop', stop_ref=25), done.set())).start()
        assert done.wait(.15)
        got = threading.Event()
        threading.Thread(target=lambda: sink._output.acquire() and (got.set(), sink._output.release())).start()
        assert got.wait(.15)
    finally:
        release.set()
        sink.close()
        root.removeHandler(shared)
    assert not any('GO2_ACTION_RESULT' in line for line in seen)
    assert any('code=SDK_ACCEPTED' in line for line in results.lines)


def test_result_file_that_cannot_take_a_line_drops_only_that_line(tmp_path, monkeypatch):
    """가득 찬 파이프 (EAGAIN) · 읽는 쪽 없는 FIFO 는 기다리지 않고 그 줄만 버린다."""
    import os
    from foothold_agent.go2_direct.sink import Go2Sink
    fifo = tmp_path / 'fifo'
    os.mkfifo(fifo)
    monkeypatch.setattr(Go2Sink, 'action_log_path', str(fifo))
    _, sink, _, _, _, _, measured, frame = rig(0)
    measured(0, velocity=(.1, 0, 0))
    send(frame, 'Sit')   # 읽는 쪽 없음: ENXIO
    assert sink._action_dropped == 1
    reader = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
    try:
        sink._action_line(('big', 'Sit', 'REJECTED', 'BUSY', 'x' * 70000, None, None, None, None))
        sink._results_out()   # 파이프 64 KiB 를 넘는 한 줄: 부분 쓰기 · EAGAIN 도 버림
        sink._action_line(('after', 'Sit', 'REJECTED', 'BUSY', None, None, None, None, None))
        sink._results_out()
    finally:
        os.close(reader)
    assert sink._action_dropped >= 2


def test_full_result_queue_drops_only_result_lines(caplog, results):
    """Codex VERIFY-SIT-5 막음 2: 결과 큐가 차도 STOP · 잠금 · 안전 기록은 버리지 않는다. 버리는 것은 결과 줄뿐이고 수를 남긴다."""
    from foothold_agent.go2_direct import sink as sink_module
    clock, sink, normal, _, _, _, measured, frame = rig(0)
    settle(clock, measured, sink, .5)
    for i in range(sink_module.LOG_QUEUE_MAX + 3):
        sink._action_line((f'x{i}', 'sit', 'REJECTED', 'BUSY', None, None, None, None, None))
    with caplog.at_level(logging.INFO):
        frame('stop', stop_ref=25)
        sink.close()
        sink._flush_action_log()
    logged = [r.getMessage() for r in caplog.records]
    assert any('GO2_LOCK' in line and 'output_closed' in line for line in logged), logged[-20:]
    assert sum(line.startswith('GO2_ACTION_RESULT request_id=x') for line in results.lines) == sink_module.LOG_QUEUE_MAX
    assert any(line.startswith('GO2_ACTION_RESULT_DROPPED count=3') for line in results.lines)


def key_only(rx):
    from test_go2_actions import recv_key
    while True:
        msg = recv_key(rx)
        if 'key' in msg:
            return msg


def test_lowlevel_action_waits_for_app_move_target_zero(tmp_path, monkeypatch):
    """Codex VERIFY-SIT-3 막음 1: START 에서 앱 · 음성 이동 목표가 살아 있으면 실행기 키를 보내지 않는다 (순정 MOVING 과 같은 규칙)."""
    import socket
    from test_go2_actions import start_rig, recv_key
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.05)
    try:
        _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        sink.runner.velocity((.6, 0., 0.))   # 실제로 나간 비영 속도 (앱 · 조이스틱 · 음성 이동)
        send(frame, 'Sit')
        assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'MOVING')
        with pytest.raises(socket.timeout):
            key_only(rx)
        sink.runner.velocity((0., 0., 0.))
        send(frame, 'Sit', request_id='after')
        assert sink.actions.result['code'] == 'RUNNER_SENT'
    finally:
        rx.close()


@pytest.mark.parametrize('action', ['Sit', 'StandDown'])
def test_lowlevel_lowering_after_stop_from_move_is_as_475b(tmp_path, monkeypatch, action):
    """Codex VERIFY-SIT-5 막음 1: 주행 뒤 사람 STOP 잠금 중 (속도 UDP 는 안 나가 마지막 값이 비영) 앉기 · 엎드리기는
    475b 처럼 실행기 키로 간다. 잠금 중 다른 동작은 475b 와 같은 LATCHED."""
    import socket
    from foothold_agent.go2_direct.actions import LOWLEVEL
    from test_go2_actions import start_rig, recv_key
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.2)
    try:
        _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        sink.runner.velocity((.0375, 0., 0.))
        sink.latched = True   # 사람 STOP
        sink.actions.lowers = lambda name: name in ('Sit', 'StandDown')   # 실행기 정책 중 서 있음
        send(frame, action)
        assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'RUNNER_SENT')
        assert key_only(rx)['key'] == LOWLEVEL[action]
        send(frame, 'Stretch', request_id='other')
        assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'LATCHED')
    finally:
        rx.close()


def test_lowlevel_action_waits_for_move_input_before_the_first_velocity_udp(tmp_path, monkeypatch):
    """Codex VERIFY-SIT-6 막음 1: 이동 입력을 받았지만 첫 비영 속도 UDP 가 아직 안 나간 틱 (pending 비영 · 램프 · 마지막 UDP 0)."""
    import socket
    from test_go2_actions import start_rig
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.05)
    try:
        _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        sink.runner.velocity((0., 0., 0.))
        sink.pending = (1.5, 0., 0.)
        assert sink._ramp_velocity == (0., 0., 0.) and sink.runner.sent_velocity == (0., 0., 0.)
        send(frame, 'Sit')
        assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'MOVING')
        with pytest.raises(socket.timeout):
            key_only(rx)
    finally:
        rx.close()


def test_result_file_rotates_once_past_the_size_cap(results, monkeypatch):
    """Codex VERIFY-SIT-7 막음 1: 결과 파일이 상한을 넘으면 기록 실이 .1 로 한 번 돌리고 두 파일만 남긴다. 돌리기 실패면 그 줄만 버린다."""
    from foothold_agent.go2_direct import sink as sink_module
    monkeypatch.setattr(sink_module, 'ACTION_LOG_MAX_BYTES', 300)
    _, sink, _, _, _, _, _, _ = rig(0)
    old = results.path.parent / (results.path.name + '.1')
    for round_ in range(3):
        for i in range(4):
            sink._action_line((f'r{round_}-{i}', 'Sit', 'REJECTED', 'BUSY', None, None, None, None, None))
        sink._results_out()
    files = sorted(p.name for p in results.path.parent.iterdir() if p.name.startswith(results.path.name))
    assert files == [results.path.name, old.name]
    assert results.path.stat().st_size < 300 + 4 * 200 and old.stat().st_size >= 300
    assert any('request_id=r2-3' in line for line in results.lines)   # 마지막 줄은 새 파일에
    assert sink._action_dropped == 0

    def broken(*a):
        raise PermissionError('read-only dir')
    monkeypatch.setattr(sink_module.os, 'replace', broken)
    sink._action_line(('after', 'Sit', 'REJECTED', 'BUSY', None, None, None, None, None))
    sink._results_out()
    assert sink._action_dropped == 1 and not any('request_id=after' in line for line in results.lines)
