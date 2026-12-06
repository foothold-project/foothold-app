"""Go2 X 12/06 19:27 ~ 19:38 실기 START 잠김 재현 (final9 311f1b291): START 중 순정 SportModeState 0 건 · LowState 만.
앱 STOP 뒤 정지 확인이 늘 sample_old 로 꺾여 「조종 시작」 이 안 풀렸고, 잠금 중 엎드리기 · 앉기 · 순정 넘김이 LATCHED 로 거절됐다.
가짜 실행기 소켓 · 가짜 SDK 만. 로봇 · DDS 없음."""
from test_go2_start_input import FakeRunner, runner, start_drive_rig, drive_forward  # noqa: F401 (fixture)


def latched_after_user_stop(tmp_path, monkeypatch, runner, phase='policy'):
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    frame('stop', cause='user_stop', stop_ref=1)
    sink.drain(); runner.serve(); sink.drain()
    for _ in range(12):   # 멈춘 몸 0.6 초 (STILL_HOLD_S 0.3 초 넘김) · 순정 SportModeState 는 한 번도 오지 않는다
        now.value += .05
        measured(phase=phase)
    assert sink.latched and sink._operator_stop and session.core.latch
    return now, sink, session, feedback, measured, frame


def test_start_stop_confirm_uses_lowstate_not_missing_sport(tmp_path, monkeypatch, runner):
    _, _, session, feedback, _, _ = latched_after_user_stop(tmp_path, monkeypatch, runner)
    assert feedback.sample() is None   # 순정 상태 없음 (실기와 같음)
    confirm = session._state()['stop_confirm']
    assert confirm['confirmed'] is True and confirm['reason'] == 'none', confirm   # 예전: sample_old
    assert confirm['stop_ref'] == 1


def test_start_one_press_unlock_then_drive(tmp_path, monkeypatch, runner):
    # 잠김 -> 「조종 시작」 한 번 (unlock) -> 손 뗌 0 -> 바로 조종 (실행기에 속도)
    now, sink, session, _, measured, frame = latched_after_user_stop(tmp_path, monkeypatch, runner)
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    sink.drain(); runner.serve(); sink.drain()
    assert not session.core.latch and not sink._operator_stop, session.unlock_refused
    frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[0, 0, 0])
    sink.drain()
    runner.velocities.clear()
    for _ in range(6):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain(); runner.serve(wait=False)
    assert runner.velocities and runner.velocities[-1][0] > 0


def test_start_latched_stand_down_and_sit_reach_runner(tmp_path, monkeypatch, runner):
    # 잠금 중에도 제자리 낮추기 (엎드리기 L2+A · 앉기 R1+B) 는 실행기로 (실행기는 앱 STOP 중에도 받는다)
    _, sink, _, _, _, frame = latched_after_user_stop(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    frame('posture', request_id='down', lease_id='fake-lease', action='stand_down')
    assert sink.posture_result['code'] == 'RUNNER_SENT', sink.posture_result
    runner.serve(); sink.drain()
    assert runner.keys[-1]['key'] == 'L2+A'
    assert sink.latched and sink._operator_stop   # 잠금은 그대로
    frame('action', request_id='sit', lease_id='fake-lease', action='Sit', params={}, confirmed=False)
    assert sink.actions.result['code'] == 'RUNNER_SENT', sink.actions.result
    runner.serve(); sink.drain()
    assert runner.keys[-1]['key'] == 'R1+B'


def test_start_latched_stand_up_moves_and_hello_still_wait_for_unlock(tmp_path, monkeypatch, runner):
    # 앱 STOP 규칙은 그대로: 일어서기 · 보여 주는 동작은 「조종 시작」 뒤
    _, sink, _, _, _, frame = latched_after_user_stop(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    assert sink.posture_result['status'] == 'REJECTED'
    frame('action', request_id='hi', lease_id='fake-lease', action='Hello', params={}, confirmed=False)
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'LATCHED')
    runner.serve(wait=False)
    assert not runner.keys


def test_start_latched_exit_to_classic_and_sport_goes_to_runner(tmp_path, monkeypatch, runner):
    # START 에서 순정 Classic · Sports 로 나가는 넘김은 잠금 중에도 실행기 키 (실행기 gait_under_stop_). START · AME-2 로는 풀기 뒤.
    _, sink, _, _, _, frame = latched_after_user_stop(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    frame('gait', request_id='g-ame2', lease_id='fake-lease', gait='ame2')
    assert sink.gait.result['code'] in ('GAIT_LATCHED', 'GAIT_NOT_READY'), sink.gait.result
    frame('gait', request_id='g-classic', lease_id='fake-lease', gait='classic')
    assert (sink.gait.result['status'], sink.gait.result['code']) == ('RUNNING', 'RUNNER_SENT'), sink.gait.result
    runner.serve(); sink.drain()
    assert runner.keys[-1]['key'] == 'START+RIGHT'
    assert sink.latched and sink._operator_stop
    for _ in range(3):   # 같은 잠금으로는 넘김을 끊지 않는다
        sink.drain()
        assert sink.gait.result['code'] in ('RUNNER_SENT', 'RUNNER_STARTED'), sink.gait.result
    frame('stop', cause='user_stop', stop_ref=2)   # 넘김 중 새 STOP 은 끊는다 (앱 STOP 즉시 그대로)
    sink.drain()
    assert sink.gait.result['code'] == 'GAIT_CANCELLED'


def test_start_still_reports_speed_zero_for_the_web_stop_confirm(tmp_path, monkeypatch, runner):
    # 웹 restLatched 는 speed 가 있어야 정지 확인 (속도 확인 못 함 · 풀기 안 보냄). START 정지면 LowState 로 0.
    _, _, session, feedback, _, _ = latched_after_user_stop(tmp_path, monkeypatch, runner)
    state = session._state()
    assert feedback.sample() is None and state['speed'] == 0.0
    assert state['latched'] and state['stop_ref'] == 1


def test_activation_in_start_needs_only_fresh_lowstate(tmp_path, monkeypatch):
    # 12/06 19:46 재시작: START 중 sport 0 이라 activation_pending 이 안 풀려 앱 STOP 이 닿지 않았다.
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.policy import trace
    from test_go2_direct import Clock
    from test_go2_feedback import low
    flag = tmp_path / 'foothold-start-active'
    monkeypatch.setattr(trace, 'START_FLAG', flag)
    now = Clock()
    feedback = Feedback('1234-5678', now=now)
    feedback.lowstate(low(1))
    assert feedback.sample() is None and not feedback.activation_ready()   # 순정: sport 가 있어야 (지금 그대로)
    flag.touch()
    assert feedback.activation_ready()
    now.value += 5.   # 낡은 LowState 는 아님
    assert not feedback.activation_ready()
