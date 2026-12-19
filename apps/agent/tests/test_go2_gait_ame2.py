"""걷기 모드 'ame2' (12/01): 순정에서 실행기 키 START+DOWN (Ame2Policy, 리모컨 아래+Start 와 같은 길). 가짜 실행기 소켓만."""
import pytest

from test_go2_gait import factory_with_runner, gait, result, start_rig
from test_go2_start_input import runner  # noqa: F401


@pytest.fixture(autouse=True)
def enable_ame2(monkeypatch):
    monkeypatch.setenv('FH_AME2_ENABLED', '1')


def test_factory_ame2_sends_start_down(tmp_path, monkeypatch, runner):
    (_, sink, normal, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke')
    assert session._state()['gait']['available'] == ['classic', 'sport', 'start', 'ame2']
    gait(frame, 'ame2', request_id='a1')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT') and not session.core.latch
    runner.serve(phase='high', key_result='STARTED')
    sink.drain()
    assert runner.keys[-1]['key'] == 'START+DOWN' and runner.keys[-1]['action'] == 'Ame2Policy'
    assert runner.keys[-1]['request_id'] == 'a1' and len(runner.keys) == 1
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    session._state()
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    sink.drain(); runner.serve(phase='policy', policy='ame2'); sink.drain()
    session._state()
    assert sink.gait.pending is None
    assert sink.gait.result == dict(request_id='a1', gait='ame2', status='SUCCEEDED', code='OK', sdk_code=None)


@pytest.mark.parametrize('current,target,key,action', [
    ('start', 'ame2', 'START+DOWN', 'Ame2Policy'),
    ('ame2', 'start', 'START+UP', 'StartPolicy'),
])
def test_switching_low_level_policy_requires_target_chip(tmp_path, monkeypatch, runner, current, target, key, action):
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(policy=current); sink.drain()
    assert target in session._state()['gait']['available']
    gait(frame, target, request_id='switch')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')
    runner.serve(policy=current); sink.drain()
    assert runner.keys[-1]['key'] == key and runner.keys[-1]['action'] == action
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    runner.serve(policy=target); sink.drain(); session._state()
    assert result(sink) == ('SUCCEEDED', 'OK')
    assert session._state()['gait']['gait'] == target


def test_stop_cancels_low_level_switch(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(policy='start'); sink.drain()
    gait(frame, 'ame2', request_id='switch')
    frame('stop', stop_ref=1, cause='user_stop')
    runner.serve(policy='ame2'); sink.drain(); session._state()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED')


def test_app_stand_up_uses_same_policy_key(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='damping'); sink.drain()
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    runner.serve(phase='standing_up'); sink.drain()
    assert (runner.keys[-1]['key'], runner.keys[-1]['action']) == ('START+UP', 'StandUp')
    assert sink.posture_result['code'] == 'RUNNER_STARTED'


@pytest.mark.parametrize('reason', ['not_loaded', 'no_map_source', 'pose_stale', 'map_stale'])
def test_factory_ame2_runner_refusal_is_not_ready(tmp_path, monkeypatch, runner, reason):
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'ame2', request_id='r1')
    runner.serve(phase='high', key_result='IGNORED', reason=reason)
    sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and sink.gait.pending is None


@pytest.mark.parametrize('condition,code', [('input', 'GAIT_MOVING'), ('moving', 'GAIT_MOVING'),
                                            ('lying', 'GAIT_NOT_STANDING'), ('app_stop', 'GAIT_LATCHED'),
                                            ('lease', 'GAIT_LEASE_LOST'), ('stop', 'GAIT_LATCHED')])
def test_factory_ame2_gates_send_no_key(tmp_path, monkeypatch, runner, condition, code):
    (_, sink, _, _, session, _, measured, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    if condition == 'input': sink.pending = (.1, 0, 0)
    if condition == 'moving': measured(0, velocity=(.1, 0, 0))
    if condition == 'lying': measured(5, body_height=.1)
    if condition == 'app_stop': sink._operator_stop = True
    if condition == 'stop': frame('stop')
    gait(frame, 'ame2', request_id='m1', lease_id='other-lease' if condition == 'lease' else 'fake-lease')
    runner.serve(wait=False)
    assert result(sink) == ('REJECTED', code) and sink.gait.pending is None and not runner.keys


def test_factory_ame2_holds_drive_and_needs_a_fresh_neutral(tmp_path, monkeypatch, runner):
    # 검토 01:19 하: 넘김 중 막대 입력은 순정 Move 로 나가지 않고, 넘김이 끝난 뒤 손 뗌 한 번을 받아야 움직인다 (start 와 같음)
    (clock, sink, normal, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'ame2', request_id='n1')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')
    assert sink.movement_reason(neutral=True) == 'AME-2 로 바꾸는 중이라 화면 조종은 멈춰 있습니다'  # 고른 모드 이름 (integ dcb768a63 · 조정 15:51)
    with sink._lock:
        sink.pending = (.5, 0., 0.)
    normal.calls.clear()
    for _ in range(5):
        clock.value += .1
        with sink._lock:
            sink._last_apply = clock.value
        sink.drain()
    assert all(args == (0., 0., 0.) for name, args in normal.calls if name == 'Move'), normal.calls
    sink.gait.cancel()   # 넘김이 끝남
    assert sink.movement_reason(neutral=False) == '조종 막대에서 손을 한 번 뗀 뒤 다시 조종해 주세요'
    assert sink.movement_reason(neutral=True) is None


# ---- 12/02 묶음 jbundle-ame2-1202: 실행기 안 START <-> AME-2 바로 바꾸기 (순정 Classic 을 거치지 않음) ----

def low_level(tmp_path, monkeypatch, runner, policy):
    r = start_rig(tmp_path, monkeypatch, runner.port, runner)[1]
    sink = r[1]
    sink.drain(); runner.serve(policy=policy); sink.drain()
    return r


def test_start_ame2_start_round_trip_sends_one_key_each_way(tmp_path, monkeypatch, runner):
    _, sink, _, _, session, _, _, frame = low_level(tmp_path, monkeypatch, runner, 'start')
    assert session._state()['gait'] == dict(gait='start', available=['classic', 'sport', 'start', 'ame2'])
    seen = []
    for target, before, rid in (('ame2', 'start', 'r1'), ('start', 'ame2', 'r2')):
        gait(frame, target, request_id=rid)
        seen.append(result(sink))
        runner.serve(policy=before); sink.drain()
        seen.append(result(sink))
        assert session._state()['gait']['gait'] == before   # 실행기가 새 정책을 말하기 전에는 칩을 바꾸지 않는다
        runner.serve(policy=target); sink.drain(); session._state()
        seen.append(result(sink))
        assert session._state()['gait']['gait'] == target
    assert [(k['key'], k['action'], k['request_id']) for k in runner.keys] == [
        ('START+DOWN', 'Ame2Policy', 'r1'), ('START+UP', 'StartPolicy', 'r2')]
    assert seen == [('RUNNING', 'RUNNER_SENT'), ('RUNNING', 'RUNNER_STARTED'), ('SUCCEEDED', 'OK')] * 2


@pytest.mark.parametrize('current,target,reason,code', [
    ('start', 'ame2', 'not_stopped', 'GAIT_MOVING'), ('ame2', 'start', 'not_stopped', 'GAIT_MOVING'),
    ('start', 'ame2', 'map_stale', 'GAIT_NOT_READY'), ('start', 'ame2', 'pose_stale', 'GAIT_NOT_READY'),
    ('ame2', 'start', 'depth_stale', 'GAIT_NOT_READY'), ('start', 'ame2', 'remote', 'GAIT_BUSY'),
])
def test_low_level_switch_refused_by_runner_keeps_policy(tmp_path, monkeypatch, runner, current, target, reason, code):
    _, sink, _, _, session, _, _, frame = low_level(tmp_path, monkeypatch, runner, current)
    gait(frame, target, request_id='x')
    runner.serve(policy=current, key_result='IGNORED', reason=reason); sink.drain()
    assert result(sink) == ('REJECTED', code) and sink.gait.pending is None and len(runner.keys) == 1
    assert session._state()['gait']['gait'] == current


def test_low_level_switch_without_new_policy_times_out(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct.gait import DEADLINE_S
    clock, sink, _, _, session, _, _, frame = low_level(tmp_path, monkeypatch, runner, 'start')
    gait(frame, 'ame2', request_id='t')
    runner.serve(policy='start'); sink.drain()
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += DEADLINE_S + .1
    runner.serve(policy='start', wait=False); sink.drain(); session._state()
    # 시계를 넘기기 전에 보낸 요청의 응답은 그 요청 때부터 나이를 센다 (final9c runner_link): 새 요청의 응답으로 정책을 본다
    sink.drain(); runner.serve(policy='start'); sink.drain()
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT') and session._state()['gait']['gait'] == 'start'


def test_low_level_ame2_off_without_flag_sends_no_key(tmp_path, monkeypatch, runner):
    monkeypatch.delenv('FH_AME2_ENABLED')
    _, sink, _, _, session, _, _, frame = low_level(tmp_path, monkeypatch, runner, 'start')
    assert 'ame2' not in session._state()['gait']['available']
    gait(frame, 'ame2', request_id='off')
    runner.serve(policy='start', wait=False)
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and not runner.keys
