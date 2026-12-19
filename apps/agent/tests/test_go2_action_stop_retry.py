"""Fake SDK/clock only: accepted action's own STOP hold, never safety STOPs."""
import pytest

from foothold_agent.go2_direct.actions import EXECUTION_MAX_S
from foothold_agent.go2_direct.sink import STOP_RETRY_S
from foothold_agent.link.session import MotionCommand
from test_go2_actions import send
from test_go2_posture import rig, request


def accepted(action='Dance1', result=0, *, seed_emergency=True):
    setup = rig(0)
    _, sink, normal, emergency, _, _, _, frame = setup
    # Seed both retry lanes before acceptance, including the action's pre-stop.
    if seed_emergency:
        sink.check_watchdog()
    def rpc(*args):
        normal.calls.append((action, args))
        return result
    setattr(normal, action, rpc)
    send(frame, action)
    if seed_emergency:
        sink.check_watchdog()
    sink.drain()
    normal.calls.clear()
    emergency.calls.clear()
    return setup


def stops(client):
    return [call for call in client.calls if call[0] == 'StopMove']


def pulse(setup, dt=.1, *, moving=True):
    clock, sink, _, _, _, _, measured, frame = setup
    clock.value += dt
    measured(0, velocity=(.3 if moving else 0., 0., 0.))
    frame('ping')
    sink.drain()
    sink.check_watchdog()


@pytest.mark.parametrize('action', ['Dance1', 'Hello'])
@pytest.mark.parametrize('seed_emergency', [True, False])
def test_accepted_action_defers_both_lanes_through_repeated_core_hold(action, seed_emergency):
    setup = accepted(action, seed_emergency=seed_emergency)
    _, sink, normal, emergency, session, _, _, _ = setup
    generation = sink.generation
    for _ in range(10):
        pulse(setup)
        assert sink.generation == generation
        assert sink.actions.executing is not None
        assert not stops(normal) and not stops(emergency)
    assert sink.actions.result['code'] == 'SDK_ACCEPTED'
    assert sink.latched and session.core.latch


@pytest.mark.parametrize('event', ['stop', 'lease', 'approval', 'disconnect',
                                  'transport', 'emergency', 'cancel', 'other_source'])
def test_safety_interrupt_ends_deferral_and_stops_immediately_then_retries(event):
    setup = accepted()
    clock, sink, normal, emergency, session, client, measured, frame = setup
    # Last pre-stop was only .05 s ago: the safety event cannot wait for .20 s.
    clock.value += .05
    measured(0, velocity=(.3, 0., 0.))
    generation = sink.generation
    if event == 'stop': frame('stop', stop_ref=25)
    elif event == 'lease': frame('lease', lease_id=None, holder_type=None)
    elif event == 'approval': session.posture_gate = lambda: False
    elif event == 'disconnect': client._emit(session.disconnect())
    elif event == 'transport': client._emit(session.transport_closed(1006, retry=True))
    elif event == 'emergency': sink.emergency_stop()
    elif event == 'cancel': sink.actions.stop()
    elif event == 'other_source':
        sink.apply(MotionCommand('stop', stop_generation=session.core.stop_gen), source='phone')
    sink.check_watchdog()
    # 조종권 하강 · 링크 끊김은 사람 STOP 이 아니다: 접수된 동작 중이어도 StopMove 없음 (Codex 12/06 4 차 막음 2)
    expected = [] if event in ('lease', 'disconnect', 'transport') else [('StopMove', ())]
    if event == 'other_source':
        # 팀장 12/09 00:50 「로봇을 멈추는 것은 사람 STOP 뿐」 · 23:01 실기 악수 뒤집힘: 몸짓 (Dance1) 중 사람 STOP 이 아닌 정지
        # (다른 출처의 operator_stop 없는 정지) 는 몸짓을 끊지도 StopMove 를 내지도 않는다 (sink._gesture_hold)
        assert stops(emergency) == [] and sink.actions.executing is not None
        return
    assert stops(emergency) == expected
    assert sink.generation > generation and sink.actions.executing is None
    sink.drain()
    assert stops(normal) == expected
    # Keep output/input and moving feedback live without restoring authority.
    sink.stop_feedback = lambda: dict(generation=sink.generation,
        stationary=False, received_at=clock())
    for dt, expected in [(STOP_RETRY_S-.01, 1), (.011, 2)]:
        clock.value += dt
        sink.apply(MotionCommand(), source='server')
        sink.drain()
        sink.check_watchdog()
        if event in ('lease', 'disconnect', 'transport'):
            expected = 0   # 사람 STOP 이 아닌 정지는 재시도에도 StopMove 없음 (Codex 12/06 4 차 막음 2)
        assert len(stops(normal)) == len(stops(emergency)) == expected
    assert not any(name == 'Damp' for name, _ in normal.calls+emergency.calls)


@pytest.mark.parametrize('first', ['watchdog', 'drain'])
def test_deadman_expiry_ends_deferral_even_while_latched(first):
    setup = accepted()
    clock, sink, normal, emergency, _, _, _, _ = setup
    clock.value += .301
    getattr(sink, 'check_watchdog' if first == 'watchdog' else 'drain')()
    assert sink.actions.executing is None
    assert stops(emergency if first == 'watchdog' else normal)


def test_late_apply_cannot_refresh_away_deadman_expiry_during_action():
    clock, sink, _, emergency, _, _, _, _ = accepted()
    clock.value += .2
    sink.drain()  # normal worker is healthy; only input expires
    clock.value += .101
    sink.apply(MotionCommand(), source='server')
    sink.check_watchdog()
    assert sink.actions.executing is None
    assert stops(emergency)


def test_acceptance_after_deadman_does_not_erase_output_outage():
    clock, sink, normal, emergency, _, _, _, frame = rig(0)
    def dance():
        clock.value += .301
        return 0
    normal.Dance1 = dance
    send(frame, 'Dance1')
    sink.drain()
    assert sink.actions.executing is None
    sink.check_watchdog()
    assert stops(emergency)


def test_execution_maximum_resumes_both_lanes_with_fresh_moving_feedback():
    setup = accepted()
    _, sink, normal, emergency, _, _, _, _ = setup
    for _ in range(int(EXECUTION_MAX_S['Dance1']*10)-1):
        pulse(setup)
    assert sink.actions.executing is not None
    assert not stops(normal) and not stops(emergency)
    pulse(setup, .11)
    assert sink.actions.executing is None
    assert stops(normal) and stops(emergency)


def test_maximum_wakes_emergency_without_prior_stop_or_core_republication():
    clock, sink, normal, emergency, _, _, _, _ = accepted(seed_emergency=False)
    sink.posture_authorized = lambda lease: True
    sink.stop_feedback = lambda: dict(generation=sink.generation,
        stationary=False, received_at=clock())
    # Exercise the sink without Core's repeated STOP event as an extra wakeup.
    sink._stop_requested.clear()
    for _ in range(int(EXECUTION_MAX_S['Dance1']*10)+1):
        clock.value += .1
        sink.apply(MotionCommand(), source='server')
        sink.drain()
        sink.check_watchdog()
    assert sink.actions.executing is None
    assert stops(normal) and stops(emergency)


def test_new_measured_stop_ends_wait_permanently_but_never_unlatches():
    setup = accepted()
    _, sink, normal, emergency, session, _, _, _ = setup
    pulse(setup)
    pulse(setup, moving=False)
    assert sink.actions.executing is None
    assert sink.latched and session.core.latch
    pulse(setup)
    assert stops(normal) and stops(emergency)


def test_preaccept_still_sample_is_not_physical_completion():
    _, sink, normal, emergency, _, _, measured, frame = rig(0)
    normal.Dance1 = lambda: 0
    send(frame, 'Dance1')
    measured(0)  # a same-generation still sample before SDK acceptance
    sink.drain()
    normal.calls.clear()
    emergency.calls.clear()
    sink.drain()
    sink.check_watchdog()
    assert sink.actions.executing is not None
    assert not stops(normal) and not stops(emergency)


@pytest.mark.parametrize('result', [73, RuntimeError('private')])
def test_unaccepted_action_never_defers_either_stop_lane(result):
    setup = rig(0)
    _, sink, normal, emergency, _, _, _, frame = setup
    def dance():
        if isinstance(result, Exception): raise result
        return result
    normal.Dance1 = dance
    send(frame, 'Dance1')
    sink.drain()
    assert sink.actions.executing is None
    assert sink.actions.result['status'] == 'FAILED'
    normal.calls.clear()
    emergency.calls.clear()
    pulse(setup, .21)
    assert stops(normal) and stops(emergency)
    assert sink.error is None


@pytest.mark.parametrize('action,mode', [('stand_up', 5), ('stand_down', 0)])
def test_posture_requests_keep_their_original_stop_retry_behavior(action, mode):
    setup = rig(mode)
    clock, sink, normal, emergency, _, _, measured, frame = setup
    request(frame, action)
    sink.drain()
    sink.check_watchdog()
    normal.calls.clear()
    emergency.calls.clear()
    clock.value += .21
    measured(mode, velocity=(.3, 0., 0.), body_height=.1 if mode == 5 else .3)
    frame('ping')
    sink.drain()
    sink.check_watchdog()
    assert sink.actions.executing is None
    assert stops(normal) and stops(emergency)


@pytest.mark.parametrize('action', ['StandUp', 'StandDown', 'StopMove', 'CheckMode', 'SpeedLevel'])
def test_posture_and_nonmotion_action_rpcs_never_defer_stop(action):
    assert action not in EXECUTION_MAX_S
    setup = accepted(action, (0, {}) if action == 'CheckMode' else 0)
    _, sink, normal, emergency, _, _, _, _ = setup
    assert sink.actions.executing is None
    pulse(setup, .21)
    assert stops(normal) and stops(emergency)


@pytest.mark.parametrize('result', [3104, TimeoutError()])
def test_late_sdk_reply_waits_for_body_then_fails_and_stops(result):
    # 12/08 실기 (demo-fix-1405): 회신 3104 · 시간초과는 곧바로 실패 · StopMove 가 아니다. 몸이 CONFIRM_S 안에 그대로면 그때 실패.
    from foothold_agent.go2_direct.actions import CONFIRM_S
    setup = rig(0)
    clock, sink, normal, emergency, _, _, _, frame = setup
    def dance():
        if isinstance(result, Exception): raise result
        return result
    normal.Dance1 = dance
    send(frame, 'Dance1')
    sink.drain()
    assert sink.actions.executing is not None and sink.actions.result['status'] == 'RUNNING'
    normal.calls.clear(); emergency.calls.clear()
    pulse(setup, .21)
    assert not stops(normal) and not stops(emergency)
    for _ in range(int(CONFIRM_S*10)):
        pulse(setup)   # 몸은 걸음 상태 0 그대로 (상태값 변화 없음)
    assert sink.actions.executing is None
    assert sink.actions.result['status'] == 'FAILED' and sink.actions.result['code'] == 'TIMEOUT'
    pulse(setup, .21)
    assert stops(normal) and stops(emergency)
    assert sink.error is None


@pytest.mark.parametrize('result', [3104, TimeoutError()])
def test_late_sdk_reply_with_body_motion_is_body_moved(result):
    # 몸이 순정 동작 상태값 (1006) 으로 바뀌면 몸 반응: 고유 값을 모르는 몸짓이라 성공이 아닌 RUNNING BODY_MOVED (15:15 막음 3),
    # 그 뒤는 접수된 동작과 같이 정지를 미룬다
    setup = rig(0)
    clock, sink, normal, emergency, session, _, measured, frame = setup
    def dance():
        if isinstance(result, Exception): raise result
        return result
    normal.Dance1 = dance
    send(frame, 'Dance1')
    sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    clock.value += .1
    measured(0, error_code=1006)
    frame('ping')
    sink.drain()
    sink.check_watchdog()
    assert sink.actions.result['status'] == 'RUNNING' and sink.actions.result['code'] == 'BODY_MOVED'
    assert sink.actions.executing is not None and not sink.actions.executing.get('unconfirmed')
    assert not stops(normal) and not stops(emergency)
    assert sink.latched and session.core.latch   # 동작 앞 정지 잠금은 그대로 (풀기는 예전 길)


@pytest.mark.parametrize('action, params, body, ok', [
    # Codex 12/08 막음 1: 다른 상태 변화 (걸음 2010 · 자세 동작 1006) 는 성공이 아니다. 목표에 닿을 때만 BODY_CONFIRMED.
    ('Sit', None, dict(mode=0, error_code=2010), False),
    ('ClassicWalk', {'enabled': True}, dict(mode=0, error_code=1006), False),
    ('ClassicWalk', {'enabled': False}, dict(mode=0, error_code=2010), False),
    ('ClassicWalk', {'enabled': True}, dict(mode=0, error_code=2010), True),
    ('StandDown', None, dict(mode=5, body_height=.1), True),
    ('Hello', None, dict(mode=0, error_code=2010), False),
    ('Hello', None, dict(mode=0, error_code=1006), 'moved'),   # 15:15 막음 3: 고유 값 모르는 몸짓은 중립
])
def test_late_sdk_reply_needs_the_target_body_state(action, params, body, ok):
    from foothold_agent.go2_direct.actions import CONFIRM_S
    setup = rig(0)
    clock, sink, normal, emergency, session, _, measured, frame = setup
    setattr(normal, action, lambda *a: 3104)
    if params is None:
        send(frame, action)
    else:
        send(frame, action, params=params)
    sink.drain()
    assert sink.actions.result['status'] == 'RUNNING', sink.actions.result
    mode = body.pop('mode')
    for _ in range(int(CONFIRM_S * 10) + 2):
        clock.value += .1
        measured(mode, **body)
        frame('ping')
        sink.drain()
        sink.check_watchdog()
        if sink.actions.result['status'] != 'RUNNING' or sink.actions.result['code'] == 'BODY_MOVED':
            break
    assert (sink.actions.result['status'], sink.actions.result['code']) == (
        ('RUNNING', 'BODY_MOVED') if ok == 'moved' else ('SUCCEEDED', 'BODY_CONFIRMED') if ok else ('FAILED', 'TIMEOUT'))


def test_late_check_past_the_deadline_is_a_timeout_even_if_the_body_reached():
    # Codex 12/08: 시한을 넘긴 첫 확인이 성공 분기로 가지 않는다
    from foothold_agent.go2_direct.actions import CONFIRM_S
    setup = rig(0)
    clock, sink, normal, emergency, session, _, measured, frame = setup
    normal.Hello = lambda: 3104
    send(frame, 'Hello')
    sink.drain()
    sink.actions.executing['deadline'] = sink.now() - .01
    measured(0, error_code=1006)
    with sink._lock:
        sink.actions.poll()
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'TIMEOUT')


def _late_gesture(action, before, after, unique=None, monkeypatch=None):
    from foothold_agent.go2_direct import actions as A
    if unique is not None:
        monkeypatch.setattr(A, 'GESTURE_STATE', unique)
    setup = rig(0)
    clock, sink, normal, emergency, session, _, measured, frame = setup
    measured(0, error_code=before)
    setattr(normal, action, lambda *a: 3104)
    send(frame, action)
    sink.drain()
    assert sink.actions.result['status'] == 'RUNNING', sink.actions.result
    seen = []
    for _ in range(int(A.CONFIRM_S * 10) + 2):
        clock.value += .1
        measured(0, error_code=after)
        frame('ping'); sink.drain(); sink.check_watchdog()
        seen.append((sink.actions.result['status'], sink.actions.result['code']))
        if sink.actions.result['status'] != 'RUNNING' or sink.actions.result['code'] == 'BODY_MOVED':
            break
    return seen


@pytest.mark.parametrize('before, want', [(1013, ('FAILED', 'TIMEOUT')), (2010, ('RUNNING', 'BODY_MOVED'))])
def test_late_gesture_needs_the_body_to_enter_the_gesture_state(before, want):
    # Codex 12/08 15:08 막음 1: 요청 전부터 1013 인 몸이 그대로 1013 이면 Heart 는 한 것이 아니다
    assert _late_gesture('Heart', before, 1013)[-1] == want


@pytest.mark.parametrize('action', ['Heart', 'Scrape', 'Stretch'])
def test_common_gesture_code_change_is_never_success_for_a_gesture_without_a_known_state(action):
    # Codex 12/08 15:15 막음 3: 아무 동작도 안 하는 가짜 SDK 가 3104 이고 공통값 1006 → 1013 만 바뀌면 SUCCEEDED BODY_CONFIRMED 였다.
    # 고유 값을 모르는 동작은 성공도 실패도 아닌 RUNNING BODY_MOVED (보냄 · 몸 반응 확인)
    seen = _late_gesture(action, 1006, 1013)
    assert ('SUCCEEDED', 'BODY_CONFIRMED') not in seen and seen[-1] == ('RUNNING', 'BODY_MOVED')


def test_gesture_with_a_known_unique_state_succeeds_only_on_that_state(monkeypatch):
    # 고유 값을 아는 동작은 그 값일 때만 성공 (다른 몸짓의 공통값 1013 은 아님 · 시한 뒤 TIMEOUT)
    assert _late_gesture('Heart', 1006, 1013, {'Heart': 1099}, monkeypatch)[-1] == ('FAILED', 'TIMEOUT')
    assert _late_gesture('Heart', 1006, 1099, {'Heart': 1099}, monkeypatch)[-1] == ('SUCCEEDED', 'BODY_CONFIRMED')


def test_body_moved_has_no_voice_line():
    # 중립 결과에는 「합니다」 · 「못 합니다」 어느 말도 없다 (거짓 음성 없음)
    from foothold_agent.voice import runner as R
    assert 'BODY_MOVED' not in R.ACT_STARTED['action_result']


def _moved_rig():
    from foothold_agent.go2_direct import actions as A
    setup = rig(0)
    clock, sink, normal, emergency, session, _, measured, frame = setup
    measured(0, error_code=1006)
    normal.Heart = lambda *a: 3104
    send(frame, 'Heart')
    sink.drain()
    for _ in range(int(A.CONFIRM_S * 10) + 2):
        clock.value += .1
        measured(0, error_code=1013)
        frame('ping'); sink.drain(); sink.check_watchdog()
        if sink.actions.result['code'] == 'BODY_MOVED':
            break
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('RUNNING', 'BODY_MOVED')
    return setup


def test_body_moved_is_closed_when_the_gesture_ends():
    # Codex 12/08 15:25: 동작이 끝나 busy 가 풀려도 RUNNING BODY_MOVED 로 남아 서버 음성 조종 반환 12 s · 웹 조작 막힘
    clock, sink, normal, emergency, session, _, measured, frame = _moved_rig()
    for _ in range(40):
        clock.value += .1
        measured(0, error_code=100)
        frame('ping'); sink.drain(); sink.check_watchdog()
        if not sink.actions.busy:
            break
    assert not sink.actions.busy
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'MOVED_DONE')


@pytest.mark.parametrize('event', ['stop', 'cancel'])
def test_body_moved_is_closed_as_stopped_after_a_stop(event):
    # 앱 STOP · 음성 STOP 뒤에는 STOPPED 로 닫는다
    clock, sink, normal, emergency, session, _, measured, frame = _moved_rig()
    if event == 'stop':
        frame('stop', stop_ref=25)
    else:
        sink.actions.stop()
    sink.drain()
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')


def test_body_moved_deadline_while_still_moving_is_not_success():
    # Codex 12/08 15:40: 실행 시한이 지나면 몸통 0.30 m/s · still=False · 1006 인 신선한 표본에서도 SUCCEEDED MOVED_DONE 이었다.
    # 시한에서는 결과를 닫되 (조종 반환) 성공이 아닌 MOVED_UNFINISHED, 음성은 성공 · 실패 어느 말도 없음
    from foothold_agent.voice import runner as R
    clock, sink, normal, emergency, session, _, measured, frame = _moved_rig()
    sink.actions.executing['deadline'] = sink.now() - .01
    clock.value += .1
    measured(0, error_code=1006, vx=.3)
    with sink._lock:
        sink.actions.poll()
    assert not sink.actions.busy
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVED_UNFINISHED')
    assert 'MOVED_UNFINISHED' in R.ACT_QUIET
