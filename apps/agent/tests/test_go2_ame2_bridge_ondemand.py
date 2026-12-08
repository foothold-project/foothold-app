"""AME-2 다리를 저수준 AME-2 일 때만 켠다 (팀장 12/08 20:29 · go2_direct/ame2_bridge_service.py).

가짜 실행기 소켓 + 가짜 systemctl. 다리 작업자는 줄에 쌓았다가 시험이 flush() 로 돌린다 (순서가 정해지게).
"""
import pytest

from test_go2_gait import factory_with_runner, gait, result, start_rig
from test_go2_start_input import runner  # noqa: F401

UNIT = 'foothold-ame2-bridge-1202'


class Pool:
    def __init__(self):
        self.jobs = []

    def submit(self, fn):
        self.jobs.append(fn)

    def flush(self):
        while self.jobs:
            self.jobs.pop(0)()

    def shutdown(self, wait=False):
        pass


class Systemctl:
    def __init__(self):
        self.calls, self.active, self.start_code = [], False, 0

    def __call__(self, action, unit):
        assert unit == UNIT + '.service'
        self.calls.append(action)
        if action == 'start':
            self.active = self.start_code == 0
            return self.start_code
        if action == 'stop':
            self.active = False
            return 0
        if action == 'is-active':
            return 0 if self.active else 3
        raise AssertionError(action)


@pytest.fixture(autouse=True)
def enable(monkeypatch):
    monkeypatch.setenv('FH_AME2_ENABLED', '1')
    monkeypatch.setenv('FH_AME2_BRIDGE_SERVICE', UNIT)


class Clock:
    t = 0.


def wire(sink, clock=None):
    b = sink.gait.bridge
    assert b is not None and b.unit == UNIT + '.service'
    b.pool, b.run = Pool(), Systemctl()
    if clock is not None:
        b.now = lambda: clock.t   # 다리 끄기 시계만 따로 (몸 표본 시계를 돌리면 출력 멈춤 잠금이 걸림)
        b._unused_since = None
    return b, b.run


def tick(clock, sink, seconds=.1):
    clock.value += seconds
    with sink._lock:
        sink._last_apply = clock.value   # 출력 멈춤 잠금 (output_stalled) 이 시험 시계에 걸리지 않게


def step(clock, sink, runner, seconds=.1, **serve):
    tick(clock, sink, seconds)
    sink.drain(); runner.serve(**serve); sink.drain()


def test_not_configured_keeps_old_path(tmp_path, monkeypatch, runner):
    monkeypatch.delenv('FH_AME2_BRIDGE_SERVICE')
    (_, sink, *_), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    assert sink.gait.bridge is None


@pytest.mark.parametrize('bad', ['foothold-robot', 'foothold-policy-cpp', 'sshd', '../x'])
def test_bad_unit_name_is_refused(tmp_path, monkeypatch, runner, bad):
    monkeypatch.setenv('FH_AME2_BRIDGE_SERVICE', bad)
    (_, sink, *_), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    assert sink.gait.bridge is None


def test_start_to_ame2_starts_bridge_waits_then_switches_and_back_to_start_stops_it(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct import gait as gait_mod
    monkeypatch.setattr(gait_mod, 'RETRY_S', 0.)
    flag, r = start_rig(tmp_path, monkeypatch, runner.port, runner)
    _, sink, _, _, session, _, _, frame = r
    bclock = Clock()
    b, ctl = wire(sink, bclock)

    def serve(policy, seconds=.1, **kw):
        bclock.t += seconds
        sink.drain(); runner.serve(policy=policy, **kw); sink.drain(); session._state()
        sink.gait_result   # 상태 보고마다 부르는 자리 (go2_direct.server._state) 와 같게

    sink.drain(); runner.serve(policy='start'); sink.drain()
    # START 정책 동안은 다리를 켜지 않는다 (처음 모름 상태는 한 번 끔)
    for _ in range(40):
        serve('start')
    b.pool.flush()
    assert 'start' not in ctl.calls and b.state == 'off'
    gait(frame, 'ame2', request_id='a1')
    assert result(sink) == ('RUNNING', 'BRIDGE_STARTING') and not runner.keys   # 다리 전엔 키 없음
    assert sink.movement_reason(neutral=True) == 'AME-2 로 바꾸는 중이라 화면 조종은 멈춰 있습니다'
    serve('start')
    assert not runner.keys
    b.pool.flush()
    assert b.state == 'active' and ctl.calls[-2:] == ['start', 'is-active']
    # 다리가 막 켜져 실행기가 아직 지도 낡음: 거절로 끝내지 않고 다시
    session._state()
    serve('start', key_result='IGNORED', reason='map_stale')
    assert runner.keys[-1]['key'] == 'START+DOWN' and sink.gait.result['status'] == 'RUNNING'   # 거절로 안 끝남
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')   # RETRY_S 0: 다음 보고에 다시 보냄
    serve('start', key_result='STARTED')
    assert len(runner.keys) == 2 and all(k['request_id'] == 'a1' for k in runner.keys)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    serve('ame2')
    assert result(sink) == ('SUCCEEDED', 'OK') and session._state()['gait']['gait'] == 'ame2'
    # AME-2 중에는 끄지 않는다
    for _ in range(50):
        serve('ame2')
    b.pool.flush()
    assert b.state == 'active' and 'stop' not in ctl.calls[ctl.calls.index('start'):]
    # START 로 돌아가면 3 초 뒤 끈다
    gait(frame, 'start', request_id='s1')
    serve('ame2')
    for _ in range(5):
        serve('start')
    assert result(sink) == ('SUCCEEDED', 'OK')
    b.pool.flush()
    assert b.state == 'active'   # 아직 OFF_GRACE_S 전
    for _ in range(35):
        serve('start')
    b.pool.flush()
    assert b.state == 'off' and ctl.calls[-1] == 'stop' and not ctl.active


def test_factory_to_ame2_and_back_to_factory_stops_bridge(tmp_path, monkeypatch, runner):
    (clock, sink, _, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    b, ctl = wire(sink)
    gait(frame, 'ame2', request_id='f1')
    assert result(sink) == ('RUNNING', 'BRIDGE_STARTING')
    b.pool.flush()
    session._state()
    runner.serve(phase='high', key_result='STARTED'); sink.drain(); session._state()
    assert runner.keys[-1]['key'] == 'START+DOWN' and result(sink) == ('RUNNING', 'RUNNER_STARTED')
    flag.touch()
    step(clock, sink, runner, policy='ame2'); session._state()
    assert result(sink) == ('SUCCEEDED', 'OK')
    # 실행기가 순정으로 돌려줌 (표시 파일 없어짐): 3 초 뒤 다리 끔
    flag.unlink()
    for _ in range(40):
        tick(clock, sink); sink.drain(); session._state(); sink.gait_result
    b.pool.flush()
    assert b.state == 'off' and ctl.calls[-1] == 'stop'


def test_bridge_start_failure_rejects_safely(tmp_path, monkeypatch, runner):
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, ctl = wire(sink)
    ctl.start_code = 5
    gait(frame, 'ame2', request_id='x1')
    b.pool.flush()
    assert b.state == 'failed'
    session._state()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and sink.gait.pending is None
    assert not runner.keys   # 몸은 그대로 (키 안 나감)
    assert sink.gait.result['message'].startswith('AME-2 지형 입력이 준비되지 않아')
    assert '—' not in sink.gait.result['message']


def test_bridge_slow_times_out_safely(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct.gait import BRIDGE_WAIT_S
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, ctl = wire(sink)
    gait(frame, 'ame2', request_id='t1')
    # 작업자가 안 돈다 (systemctl 이 늦음): 마감까지 키 없음, 마감에 거절
    tick(clock, sink, BRIDGE_WAIT_S - .1)
    session._state()
    assert result(sink) == ('RUNNING', 'BRIDGE_STARTING')
    tick(clock, sink, .2)
    session._state()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and not runner.keys


def test_runner_never_gets_map_times_out_safely(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct.gait import BRIDGE_WAIT_S
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, _ = wire(sink)
    monkeypatch.setattr(sink.gait, '_still_standing', lambda: None)   # 여기서는 마감만 본다 (서 있음 관문은 다른 시험)
    gait(frame, 'ame2', request_id='m1')
    b.pool.flush()
    for _ in range(int(BRIDGE_WAIT_S / .6) + 3):
        session._state()
        runner.serve(phase='high', key_result='IGNORED', reason='pose_stale', wait=False); sink.drain()
        tick(clock, sink, .6)
    session._state()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and sink.gait.pending is None
    assert 2 <= len(runner.keys) <= int(BRIDGE_WAIT_S / .5) + 2


def test_model_missing_is_not_retried(tmp_path, monkeypatch, runner):
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, _ = wire(sink)
    gait(frame, 'ame2', request_id='n1')
    b.pool.flush(); session._state()
    runner.serve(phase='high', key_result='IGNORED', reason='not_loaded'); sink.drain(); session._state()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and len(runner.keys) == 1


def test_stop_while_bridge_starting_cancels_without_key(tmp_path, monkeypatch, runner):
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, _ = wire(sink)
    gait(frame, 'ame2', request_id='c1')
    frame('stop', stop_ref=1, cause='user_stop')
    b.pool.flush()
    tick(clock, sink, 1.); session._state()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED') and not runner.keys


def test_bridge_failure_says_gait_failed_on_speaker(tmp_path, monkeypatch, runner):
    """다리 실패로 거절되면 스피커는 「모드 전환을 실패했습니다. 현재 모드를 유지합니다.」 (gait-failed) 하나."""
    from test_voice_gait_cues import frame as vframe, quiet, rig, said
    from foothold_agent.voice.actor import gait_cues
    _, (clock, sink, _, _, session, _, _, frame_) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    b, ctl = wire(sink)
    ctl.start_code = 1
    folder = tmp_path / 'voice'
    folder.mkdir()
    r, played, _ = rig(folder)
    act = r.actor

    def run(seconds, step_s=.1):
        for _ in range(round(seconds / step_s)):
            runner.serve(policy='start'); sink.drain(); session._state()
            b.pool.flush()
            r.now.t = round(r.now.t + step_s, 6)
            act.now_frame = vframe(**gait_cues(session))
            r.feed(quiet(.1))

    run(3)
    gait(frame_, 'ame2', request_id='v1')
    run(3)
    assert sink.gait.result['code'] == 'GAIT_NOT_READY' and not runner.keys
    assert said(played) == ['gait-failed']


# ---- 리모컨 아래+Start (팀장 12/01 「어떤 모드든 리모컨 · 앱 · 음성 모두」 · 12/08 20:4x) ----

def press(sink, mask=(1 << 2) | (1 << 14)):
    """손 리모컨 패킷 하나 (LowState.wireless_remote 40 바이트, 키 비트 2..3)."""
    from foothold_agent.go2_direct.remote import RemoteActivity
    if sink.remote is None:
        sink.remote = RemoteActivity(sink.now, deadband=.15, hold_s=.5)
    sink.remote.observe(bytes(2) + bytes([mask & 0xff, mask >> 8]) + bytes(36), sink.now())


def test_remote_press_counts_once_per_press(tmp_path, monkeypatch, runner):
    (_, sink, *_), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    press(sink); press(sink); press(sink, 0); press(sink, 1 << 2); press(sink)
    assert sink.remote.ame2_presses == 2   # 누르고 있는 동안 한 번 · Start 만은 아님


def test_remote_ame2_from_start_starts_bridge_then_agent_sends_the_key(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct import gait as gait_mod
    monkeypatch.setattr(gait_mod, 'RETRY_S', 0.)
    _, (_, sink, _, _, session, _, _, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    b, ctl = wire(sink, Clock())
    sink.drain(); runner.serve(policy='start'); sink.drain()
    press(sink); press(sink, 0)
    sink.gait_result
    assert sink.gait.pending['request_id'] == 'remote-ame2-1' and sink.gait.pending['remote']
    assert result(sink) == ('RUNNING', 'BRIDGE_STARTING') and not runner.keys
    b.pool.flush()
    assert ctl.calls[-2:] == ['start', 'is-active']
    sink.gait_result
    # 손이 아직 리모컨에 있음 ('remote') 도 지도 낡음도 끝내지 않고 다시
    runner.serve(policy='start', key_result='IGNORED', reason='remote'); sink.drain(); sink.gait_result
    runner.serve(policy='start', key_result='IGNORED', reason='map_stale'); sink.drain(); sink.gait_result
    runner.serve(policy='start', key_result='STARTED'); sink.drain(); sink.gait_result
    assert [k['key'] for k in runner.keys] == ['START+DOWN'] * 3
    runner.serve(policy='ame2'); sink.drain()
    assert result(sink) == ('SUCCEEDED', 'OK') and session._state()['gait']['gait'] == 'ame2'
    # 다리가 켜져 있으면 다음 누름은 실행기가 바로 받는다: 에이전트는 키를 안 보냄
    press(sink); press(sink, 0); runner.serve(policy='ame2'); sink.drain(); sink.gait_result
    assert len(runner.keys) == 3 and sink.gait.pending is None


def test_remote_press_ignored_when_app_stop_or_already_ame2(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, session, _, _, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    b, ctl = wire(sink, Clock())
    sink.drain(); runner.serve(policy='ame2'); sink.drain()
    press(sink); press(sink, 0); sink.gait_result
    assert sink.gait.pending is None
    sink._operator_stop = True
    sink.drain(); runner.serve(policy='start'); sink.drain()
    press(sink); press(sink, 0); sink.gait_result
    assert sink.gait.pending is None and not runner.keys


def test_remote_ame2_bridge_slow_rejects_and_says_failed(tmp_path, monkeypatch, runner):
    """리모컨 AME-2 · 다리 늦음: 마감에 거절 (키 0 · 몸 그대로) 하고 스피커는 gait-failed 하나."""
    from foothold_agent.go2_direct import gait as gait_mod
    from test_voice_gait_cues import frame as vframe, quiet, rig, said
    from foothold_agent.voice.actor import gait_cues
    monkeypatch.setattr(gait_mod, 'BRIDGE_WAIT_S', 1.)
    _, (clock, sink, _, _, session, _, _, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    b, ctl = wire(sink, Clock())   # 작업자를 돌리지 않음: systemctl 이 끝나지 않는 늦음
    folder = tmp_path / 'voice'
    folder.mkdir()
    r, played, _ = rig(folder)
    act = r.actor

    def run(seconds, step_s=.1):
        for _ in range(round(seconds / step_s)):
            runner.serve(policy='start'); sink.drain(); session._state(); sink.gait_result
            r.now.t = round(r.now.t + step_s, 6)
            act.now_frame = vframe(**gait_cues(session))
            r.feed(quiet(.1))

    run(3)
    press(sink); press(sink, 0)
    run(.3)
    assert sink.gait.result['code'] == 'BRIDGE_STARTING'
    tick(clock, sink, 1.1)
    run(3)
    assert sink.gait.result['request_id'] == 'remote-ame2-1' and sink.gait.result['code'] == 'GAIT_NOT_READY'
    assert not runner.keys and said(played) == ['gait-failed']


def test_remote_ame2_bridge_failure_rejects_without_key(tmp_path, monkeypatch, runner):
    (_, sink, _, _, session, _, _, _), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    b, ctl = wire(sink)
    ctl.start_code = 1
    press(sink); press(sink, 0); sink.gait_result
    b.pool.flush(); sink.gait_result
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and not runner.keys
