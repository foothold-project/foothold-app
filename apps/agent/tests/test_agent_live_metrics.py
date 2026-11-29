"""D6 state.metrics (에이전트 쪽): 실제로 잰 주기만 · 모르는 값은 null (0 이 아님)."""
import asyncio
import sys
import time

from apps.contracts.models import AgentState
from foothold_agent.link.metrics import FEATURE, KEYS, RATES, Rates, live_metrics
from foothold_agent.link.session import Session
from foothold_agent.link.telemetry import project
from foothold_agent.mujoco_bridge.__main__ import identity
from foothold_agent.mujoco_bridge.gait import SimGait
from foothold_agent.mujoco_bridge.node import MujocoNode

from test_mujoco_bridge import FAKE, started


class Clock:
    def __init__(self):
        self.t = 100.

    def __call__(self):
        return self.t


def test_rates_need_two_fresh_arrivals_and_expire():
    clock = Clock()
    rates = Rates(now=clock)
    assert rates.hz('lidar') is None
    rates.tick('lidar')
    assert rates.hz('lidar') is None  # 한 번으로는 주기를 모른다
    for _ in range(10):
        clock.t += .1
        rates.tick('lidar')
    assert abs(rates.hz('lidar') - 10) < 1e-6
    clock.t += 1.01
    assert rates.hz('lidar') is None  # 1 s 넘게 안 오면 모름 (0 이 아님)


def test_unknown_values_are_null_never_zero():
    m = live_metrics({}, Rates(now=Clock()))
    assert set(m) == set(KEYS) and all(v is None for v in m.values())
    AgentState.model_validate(dict(t='state', pose=dict.fromkeys(('floor_id', 'x', 'y', 'yaw', 'confidence')),
        speed=None, battery={'soc': None}, latched=True, stop_gen=0, stop_ref=0, applied=[0, 0, 0],
        mode='FREE', metrics=m))


def test_gait_body_temperature_and_producer_rates():
    clock = Clock()
    rates = Rates(now=clock)
    for _ in range(3):
        clock.t += .002
        rates.tick('imu')
    state = {'gait': {'gait': 'classic', 'available': []},
             'robot_info': {'temperature': {'body': [38, None]}},
             'metrics': {'policy_hz': 49.5, 'cam_fps': 'x', 'rtt_ms': 3.}}
    m = live_metrics(state, rates)
    assert m['gait_mode'] == 'classic' and m['body_temp_c'] == 38 and m['policy_hz'] == 49.5
    assert abs(m['imu_hz'] - 500) < 1e-6
    assert m['cam_fps'] is None  # 숫자가 아닌 값은 버린다
    assert m['rtt_ms'] is None  # 왕복은 서버가 잰다
    assert live_metrics({'robot_info': {'temperature': {'body': [None, None]}}}, rates)['body_temp_c'] is None


def test_project_passes_producer_metrics_only_when_fresh():
    snap = {'observation': {'clock': 'simulation', 'received_monotonic_s': 10., 'progress_monotonic_s': 10.},
            'metrics': {'policy_hz': 50.}}
    assert project(snap, 10.5)['metrics'] == {'policy_hz': 50.}
    assert 'metrics' not in project(snap, 12.)


def run_sim(tmp_path, fake, wait=.3):
    RATES._seen.clear()  # 같은 과정의 앞 시험이 센 도착을 섞지 않는다 (시뮬 에이전트는 로봇마다 한 과정)

    async def go():
        bridge = MujocoNode([sys.executable, '-c', fake, 'normal', str(tmp_path / 'stdin.log')])
        try:
            await started(bridge, [])
            await asyncio.sleep(wait)
            session = Session(identity=identity(time.monotonic))
            session.server_metrics = True  # 서버가 알린 뒤의 보고
            session.gait_handler = SimGait()  # mujoco_bridge __main__ 과 같음 (A7)
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            return session._report()
        finally:
            bridge.close()
    return asyncio.run(go())


def test_sim_policy_hz_from_child_and_null_when_child_does_not_say(tmp_path):
    state = run_sim(tmp_path, FAKE.replace("'posture': 'STANDING'", "'posture': 'STANDING', 'policy_hz': 49.5"))
    m = state['metrics']
    assert m['policy_hz'] == 49.5 and m['gait_mode'] == 'classic'
    # imu: 자식 상태 줄 (20 Hz · 가짜 자식은 0.05 s 쉼) 이 싣는 몸 자세 (roll · pitch) 도착 주기
    assert m['imu_hz'] is not None and 10 <= m['imu_hz'] <= 21
    # 시뮬이 만들지 않는 값: 카메라 그림 · 깊이 · 본체 온도 · 링크 종류. lidar 는 media.py 가 따로 센다 (여기선 안 띄움)
    for key in ('cam_fps', 'lidar_hz', 'depth_fps', 'cam_latency_ms', 'link', 'rtt_ms', 'body_temp_c'):
        assert m[key] is None, key
    parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
    assert parsed.metrics.policy_hz == 49.5
    assert run_sim(tmp_path, FAKE)['metrics']['policy_hz'] is None


def test_sim_imu_hz_unknown_when_child_sends_no_attitude(tmp_path):
    fake = FAKE.replace("'roll': 0.01, 'pitch': -0.02, ", "")
    assert fake != FAKE
    assert run_sim(tmp_path, fake)['metrics']['imu_hz'] is None


def with_policy_hz(value):
    return FAKE.replace("'posture': 'STANDING'", "'posture': 'STANDING', 'policy_hz': " + value)


def test_sim_policy_hz_out_of_range_is_unknown_and_state_keeps_flowing(tmp_path):
    """범위 밖 (1000 Hz 초과 · 음수 · 참거짓 · float 로 못 바꾸는 큰 정수) 은 모름. 다리는 멈추지 않는다."""
    for value in ('2000', '-1', 'True', '10**400', '1000.5'):
        state = run_sim(tmp_path, with_policy_hz(value), wait=1.5)
        assert state['metrics']['policy_hz'] is None, value
        assert state['battery']['soc'] == 88.5 and state['gait']['gait'] == 'classic', value  # 1.5 s 뒤에도 상태가 들어온다
    assert run_sim(tmp_path, with_policy_hz('1000'))['metrics']['policy_hz'] == 1000


def test_body_temperature_out_of_range_never_drops_state():
    m = live_metrics({'robot_info': {'temperature': {'body': [255, 40]}}}, Rates(now=Clock()))
    assert m['body_temp_c'] == 40
    report = dict(t='state', pose=dict.fromkeys(('floor_id', 'x', 'y', 'yaw', 'confidence')), speed=None,
                  battery={'soc': None}, latched=True, stop_gen=7, stop_ref=0, applied=[0, 0, 0], mode='FREE',
                  metrics={**dict.fromkeys(KEYS), 'body_temp_c': 255, 'cam_fps': 10 ** 400, 'link': '5g'})
    parsed = AgentState.model_validate(report)  # 보기 칸이 틀려도 latched · stop_gen 이 든 상태는 산다
    assert parsed.latched is True and parsed.stop_gen == 7
    assert parsed.metrics.body_temp_c is None and parsed.metrics.cam_fps is None and parsed.metrics.link is None


def ping(**kw):
    return {'t': 'ping', 't_server': '2026-11-29T06:50:00Z', 'ping_id': 'p', **kw}


def states(effects):
    return [m for m in effects.messages if m.get('t') == 'state']


def test_metrics_only_after_server_advertises_and_reset_on_reconnect():
    """새 에이전트 + 옛 서버 (features 없는 ping): metrics 를 보내지 않는다. 새 서버가 알리면 보낸다."""
    clock = Clock()
    session = Session(clock, identity=identity(clock))
    connected = states(session.connect())
    assert connected and all('metrics' not in m for m in connected)
    session.receive(ping())  # 옛 서버
    clock.t += .2
    old = states(session._finish((), state=True))
    assert old and 'metrics' not in old[0]
    session.receive(ping(features=[FEATURE]))  # 새 서버
    clock.t += .2
    new = states(session._finish((), state=True))[0]
    assert set(new['metrics']) == set(KEYS)
    AgentState.model_validate({**new, 'mode': new.get('mode') or 'FREE'})
    session.receive(ping(features='metrics'))  # 목록이 아니면 알린 것이 아님
    clock.t += .2
    assert 'metrics' not in states(session._finish((), state=True))[0]
    session.receive(ping(features=[FEATURE]))
    reconnect = states(session.connect())  # 새 연결은 다시 알릴 때까지 보내지 않는다 (서버를 되돌렸을 수 있음)
    clock.t += .2
    before_ping = states(session._finish((), state=True))
    assert reconnect and before_ping, 'ping 전에도 상태는 나간다'
    assert all('metrics' not in m for m in reconnect + before_ping)


def test_go2_observer_body_temperature_after_projection_and_gated():
    """폰 직결 Go2 (ReadOnlyObserver): robot_info 를 붙인 뒤에 계산해 본체 온도가 실린다."""
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.go2_direct.reporting import ReadOnlyObserver
    from test_go2_feedback import low, sport
    from test_phone import Harness
    h = Harness(simulation=False)
    try:
        feedback = Feedback('1234-5678', now=h.clock, wall=h.clock.wall)
        message = low()
        message.temperature_ntc1, message.temperature_ntc2 = 41, 39
        feedback.lowstate(message)
        feedback.sportmodestate(sport(velocity=(.3, .4, 0.)))
        observer = ReadOnlyObserver(h.hub, feedback)
        observer.connect()
        observer.receive(ping())
        h.clock.t += .2
        assert all('metrics' not in m for m in states(observer.tick()))
        observer.receive(ping(features=[FEATURE]))
        h.clock.t += .2
        frame = states(observer.tick())[0]
        assert frame['robot_info']['temperature']['body'] == [41, 39]
        assert frame['metrics']['body_temp_c'] == 41
        AgentState.model_validate(frame)
        # 다시 연결: 첫 ping (알림) 전까지는 싣지 않는다 (되돌린 옛 서버일 수 있음 · Session 쪽 시험과 같음)
        reconnect = states(observer.connect())
        h.clock.t += .2
        before_ping = states(observer.tick())
        assert reconnect and before_ping, 'ping 전에도 상태는 나간다'
        assert all('metrics' not in m for m in reconnect + before_ping)
        observer.receive(ping(features=[FEATURE]))
        h.clock.t += .2
        assert 'metrics' in states(observer.tick())[0]
    finally:
        h.hub.close()
        h.verifier.close()


def test_depth_fps_unknown_until_measured_before_preview_sampler():
    """D435i 깊이는 200 ms 미리보기 샘플러 (take(1)) 뒤에서만 보여 최대 5 · 실제 주기가 아니다: 재지 않음 (null)."""
    clock = Clock()
    rates = Rates(now=clock)
    for _ in range(30):
        clock.t += 1 / 30
        rates.tick('depth')
    assert live_metrics({}, rates)['depth_fps'] is None
    # 깊이 소스 (cv2 가 필요해 여기서 띄우지 않음) 가 RATES 를 세지 않는지: 경로는 pathlib · UTF-8 로 읽는다
    from pathlib import Path
    import foothold_agent.link.metrics as metrics
    source = Path(metrics.__file__).resolve().parents[1] / 'depth' / 'source.py'
    assert 'RATES' not in source.read_text(encoding='utf-8')
