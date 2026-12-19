"""Sensor evidence is independent of SDK submission success."""
import math
from types import SimpleNamespace as NS
import threading

import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.phone import PhoneSink
from test_go2_direct import Clock, FakeSport, command
from foothold_agent.go2_direct.sink import Go2Sink


# SDK motor order FR, FL, RR, RL x (hip, thigh, calf). Unitree go2_stand_example
# stand target (0, .67, -1.3) per leg; see test_go2x_sitting.py for seated/lying.
STAND_Q = (0., .67, -1.3) * 4


def low(tick=1, sn=(1234, 5678), gyro=(0., 0., 0.), dq=0., q=STAND_Q, rpy=(0., 0., 0.)):
    q = list(q) + [0.] * (20 - len(q))
    return NS(sn=sn, tick=tick, imu_state=NS(rpy=list(rpy), gyroscope=gyro),
              motor_state=[NS(dq=dq, q=x) for x in q], bms_state=NS(soc=75), power_v=28.)


def sport(tick=1, velocity=(0., 0., 0.), **values):
    return NS(**dict(dict(stamp=NS(sec=1, nanosec=tick), velocity=velocity, yaw_speed=0.,
                         mode=0, error_code=0, progress=0., body_height=.30), **values))


def fixture():
    now = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=now, offline_test_mode=True)
    PhoneSink(sink)
    # 출력기는 잠그지 않고 뜬다 (12/06 08:10). 이 시험들은 STOP 잠금 아래의 정지 확인을 보므로 앱 STOP 으로 시작한다.
    sink.apply(command('stop'), source='phone')
    sink.check_watchdog()   # 그 STOP 의 비상 길 요청을 여기서 처리 (켜질 때 잠금이 하던 자리)
    feedback = Feedback('1234-5678', now=now)
    feedback.sink = sink
    states = []
    hub = NS(on_robot_state=states.append)
    return now, sink, feedback, hub, states


@pytest.mark.parametrize('vz', [-.06, -.05, -.029, .029, .05, .06])
def test_approved_vertical_still_band_confirms_without_unlocking(vz):
    _, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport(velocity=(.02, -.02, vz), yaw_speed=.03))
    assert feedback.consume(hub)
    assert states[-1]['body_still'] and states[-1]['stop_requested']
    assert not states[-1]['still_violations']
    assert sink._confirmed_generation == sink.generation
    assert sink.latched  # measured evidence alone never unlocks


@pytest.mark.parametrize('velocity,yaw', [
    ((0., 0., -.060001), 0.), ((0., 0., .060001), 0.),
    ((0., 0., -.07), 0.), ((0., 0., .07), 0.), ((.03, 0., .05), 0.),
    ((.020001, 0., .029), 0.), ((-.020001, 0., .029), 0.),
    ((0., .020001, .029), 0.), ((0., -.020001, .029), 0.),
    ((0., 0., .029), .030001), ((0., 0., .029), -.030001),
])
def test_vertical_band_keeps_planar_yaw_and_vertical_boundaries_closed(velocity, yaw):
    _, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport(velocity=velocity, yaw_speed=yaw))
    assert feedback.consume(hub)
    assert not states[-1]['body_still'] and not states[-1]['stop_requested']
    assert sink._confirmed_generation is None and sink.latched


def test_stop_requires_new_generation_fresh_identity_and_physical_stationary():
    now, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport())
    assert feedback.consume(hub) and states[-1]['stop_requested']
    sink.apply(command('stop'), source='phone')
    assert feedback.consume(hub)  # cached evidence cannot confirm a new STOP
    assert sink._confirmed_generation is None
    feedback.lowstate(low(2))
    feedback.sportmodestate(sport(2, velocity=(.6, 0., 0.)))
    feedback.consume(hub)
    assert not states[-1]['stop_requested']
    sink.apply(command('unlock'), source='phone')
    assert sink.latched
    feedback.sportmodestate(sport(3))
    feedback.consume(hub)
    assert states[-1]['stop_requested']
    sink.apply(command('unlock'), source='phone')
    assert not sink.latched
    now.value += .201
    assert not feedback.consume(hub)


@pytest.mark.parametrize('kind', ['duplicate-low', 'duplicate-sport', 'backward-sport', 'future-clock', 'stale-low'])
def test_replay_or_old_receipt_cannot_refresh_evidence(kind):
    now, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport(3))
    feedback.consume(hub)
    before = len(states)
    if kind == 'future-clock':
        now.value -= .1
    else:
        now.value += .201
        if kind == 'duplicate-low':
            feedback.lowstate(low())
            feedback.sportmodestate(sport(4))
        elif kind in ('duplicate-sport', 'backward-sport'):
            feedback.lowstate(low(2))
            feedback.sportmodestate(sport(3 if kind == 'duplicate-sport' else 2))
        else:
            feedback.sportmodestate(sport(4))
    assert not feedback.consume(hub) and len(states) == before


def test_competing_identity_fault_is_permanent():
    _, _, feedback, hub, _ = fixture()
    feedback.lowstate(low(sn=(9999, 9999)))
    feedback.lowstate(low(2))
    feedback.sportmodestate(sport(2))
    assert feedback.fault and not feedback.consume(hub)


@pytest.mark.parametrize('changes', [dict(mode=7), dict(error_code=1), dict(progress=1.),
                                    dict(body_height=.17), dict(velocity=(float('nan'), 0., 0.))])
def test_unknown_or_unhealthy_feedback_never_walks_but_still_body_confirms_stop(changes):
    # 12/03 20:45: 정지 확인은 자세 · 상태값을 보지 않는다. 몸이 멈췄으면 확인, 걷기 (ready) 는 닫힘.
    _, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport(**changes))
    assert not feedback.consume(hub)
    finite = all(math.isfinite(x) for x in changes.get('velocity', (0.,)))
    assert (sink._confirmed_generation is not None) is finite
    if finite:
        assert states[-1]['stop_requested'] is True and states[-1]['policy_running'] is False
    else:
        assert not states or not states[-1]['stop_requested']


def test_lowstate_motion_and_tilt_are_required_not_only_sport_zero():
    _, sink, feedback, hub, states = fixture()
    feedback.lowstate(low(dq=.5))
    feedback.sportmodestate(sport())
    feedback.consume(hub)
    assert not states[-1]['stop_requested'] and sink._confirmed_generation is None


def test_independent_watchdog_observation_locks_core_until_fresh_stop_evidence():
    now, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport())
    feedback.consume(hub)
    sink.apply(command('unlock'), source='phone')
    sink.apply(command(), source='phone')
    sink.drain()
    before = sink.output_safety()[0]
    now.value += .301
    sink.check_watchdog()
    sequence, held = sink.output_safety()
    # 12/06 08:10 (팀장 12/01 · Codex VERIFY-FINAL7 3): 출력 멈춤은 세션에 순번으로 알리고 (Core 도 0 · 입력 버림) 속도 0 ·
    # 손 뗌 한 번만. 잠그지 않는다 (예전: 잠금 + 새 정지 증거 + 풀기).
    assert sequence > before and not held and not sink.latched
    assert sink.pending == (0., 0., 0.) and sink._neutral_required
    feedback.lowstate(low(2))
    feedback.sportmodestate(sport(2))
    feedback.consume(hub)
    assert sink.output_safety() == (sequence, False) and not sink.latched


def test_periodic_core_outputs_do_not_refresh_original_phone_input_deadline():
    now = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=now, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    assert sink.confirm_stopped(generation=sink.generation, sequence=1, received_at=now(), stationary=True)
    sink.apply(command('unlock'), source='phone')
    original_input = now()
    sink.apply(command(), source='phone', input_received_at=original_input)
    sink.apply(command(velocity=(1.5, 0., 0.)), source='phone', input_received_at=original_input)
    sink.drain()
    gap = None
    for _ in range(7):
        now.value += .05
        sink.apply(command(velocity=(1.5, 0., 0.)), source='phone', input_received_at=original_input)
        if gap is None and sink.pending == (0., 0., 0.):
            gap = len(sink.client.calls)
        sink.drain()
        sink.check_watchdog()
    # 입력 끊김 (팀장 11/30 23:29): 잠그지 않고 속도 0 · 정상 길 정지 출력. 같은 옛 입력 시각은 다시 움직이지 못한다
    assert not sink.latched and sink.pending == (0., 0., 0.) and gap is not None
    after = sink.client.calls[gap:]
    # 링크 끊김 · 서버 침묵 · 입력 끊김은 Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)
    assert ('Move', (0., 0., 0.)) in after and ('StopMove', ()) not in after
    assert all(args == (0., 0., 0.) for method, args in after if method == 'Move')


def test_phone_watchdog_requires_original_input_time_for_nonzero():
    now = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=now, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    assert sink.confirm_stopped(generation=sink.generation, sequence=1, received_at=now(), stationary=True)
    sink.apply(command('unlock'), source='phone')
    sink.apply(command(), source='phone')
    with pytest.raises(ValueError):
        sink.apply(command(velocity=(1.5, 0., 0.)), source='phone')
    # 입력 시각 없는 0 아닌 값은 거절 · 속도 0 · 손 뗌 (12/06 08:10: 출력 멈춤과 같이 잠그지는 않음)
    assert not sink.latched and sink.pending == (0., 0., 0.) and sink._neutral_required


def test_input_deadline_boundary_holds_without_failing_service():
    now = Clock()
    now.value = .30
    sink = Go2Sink(FakeSport(), FakeSport(), now=now, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    assert sink.confirm_stopped(generation=sink.generation, sequence=1, received_at=now(), stationary=True)
    sink.apply(command('unlock'), source='phone')
    sink.apply(command(), source='phone')
    sink.apply(command(velocity=(1.5, 0., 0.)), source='phone', input_received_at=0.)
    # 입력 끊김 (팀장 11/30 23:29): 서비스는 살고 속도 0 · 다음 drain 이 정지 출력 (잠금 · 비상 길 요청 없음)
    assert not sink.latched and sink.error is None and sink.pending == (0., 0., 0.)
    assert sink._urgent and not sink._stop_requested.is_set()
    sink.drain()
    assert sink.client.calls[-1:] == [('Move', (0., 0., 0.))]   # 링크 끊김 · 서버 침묵 · 입력 끊김은 Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)


class CallbackGate:
    """Deterministically pause one DDS thread before acquiring the cache lock."""
    def __init__(self):
        self.lock = threading.Lock()
        self.waiting, self.release = threading.Event(), threading.Event()

    def __enter__(self):
        if threading.current_thread().name == 'delayed-dds':
            self.waiting.set()
            assert self.release.wait(2), 'test must release delayed callback'
        self.lock.acquire()

    def __exit__(self, *args):
        self.lock.release()


@pytest.mark.parametrize('delay', [.10, .31])
def test_delayed_conflicting_identity_stays_faulted_across_stop_and_fresh_samples(delay):
    now, sink, feedback, hub, _ = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport())
    assert feedback.consume(hub)
    gate = CallbackGate()
    feedback._lock = gate
    errors = []
    def callback():
        try:
            feedback.lowstate(low(2, sn=(9999, 9999)))
        except BaseException as error:
            errors.append(error)
    worker = threading.Thread(target=callback, name='delayed-dds')
    worker.start()
    try:
        assert gate.waiting.wait(1)
        now.value += delay
        sink.apply(command('stop'), source='phone')
    finally:
        gate.release.set()
        worker.join(2)
    assert not worker.is_alive() and not errors
    feedback.lowstate(low(3))
    feedback.sportmodestate(sport(3))
    assert feedback.fault and not feedback.consume(hub)
    assert sink._confirmed_generation is None and sink.latched


@pytest.mark.parametrize('topic,delay', [('low', .31), ('sport', .10)])
def test_delayed_callback_cannot_relabel_receipt_or_stop_generation(topic, delay):
    now, sink, feedback, hub, states = fixture()
    feedback.lowstate(low())
    feedback.sportmodestate(sport())
    assert feedback.consume(hub)
    gate = CallbackGate()
    feedback._lock = gate
    errors = []
    def callback():
        try:
            if topic == 'low':
                feedback.lowstate(low(2))
            else:
                feedback.sportmodestate(sport(2))
        except BaseException as error:
            errors.append(error)
    worker = threading.Thread(target=callback, name='delayed-dds')
    worker.start()
    try:
        assert gate.waiting.wait(1)
        now.value += delay
        sink.apply(command('stop'), source='phone')
        if topic == 'sport':
            feedback.lowstate(low(2))  # fresh low callback overtakes queued old sport
    finally:
        gate.release.set()
        worker.join(2)
    assert not worker.is_alive() and not errors
    if topic == 'low':
        feedback.sportmodestate(sport(2))
    feedback.consume(hub)
    assert sink._confirmed_generation is None
    assert sink.latched


def test_factory_pose_states_are_healthy_feedback_not_walk_permission():
    # 12/08 실기 (demo-fix-1405): 앱 일어서기 · 기지개 직후 1006 을 「error」 로 읽어 feedback_lost 잠금 · STOP.
    # 순정 자세 · 동작 상태값은 건강한 관측값 (잠금 사유 아님) 이지만 걷기 허가는 아니다.
    seated_q = (0., .67, -1.3, 0., .67, -1.3, 0., 1.2, -2.6, 0., 1.2, -2.6)
    for code, q, rpy, height in ((1006, STAND_Q, (0., 0., 0.), .30), (1013, STAND_Q, (0., 0., 0.), .30),
                                 (1007, seated_q, (0., -.88, 0.), .24)):
        now, sink, feedback, hub, states = fixture()
        feedback.lowstate(low(1, q=q, rpy=rpy))
        feedback.sportmodestate(sport(1, error_code=code, body_height=height))
        assert feedback.healthy(), code
        assert not feedback.posture_snapshot()['walkable'], code
    now, sink, feedback, hub, states = fixture()
    feedback.lowstate(low(1))
    feedback.sportmodestate(sport(1, error_code=7777))
    assert not feedback.healthy()   # 모르는 값은 그대로 닫힘
