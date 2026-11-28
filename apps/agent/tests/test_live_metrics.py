"""D6 state.metrics (에이전트 쪽): 실제로 잰 주기만 · 모르는 값은 null (0 이 아님)."""
import asyncio
import sys
import time

from apps.contracts.models import AgentState
from foothold_agent.link.metrics import KEYS, Rates, live_metrics
from foothold_agent.link.session import Session
from foothold_agent.link.telemetry import project
from foothold_agent.mujoco_bridge.__main__ import identity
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


def run_sim(tmp_path, fake):
    async def go():
        bridge = MujocoNode([sys.executable, '-c', fake, 'normal', str(tmp_path / 'stdin.log')])
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            return session._state()
        finally:
            bridge.close()
    return asyncio.run(go())


def test_sim_policy_hz_from_child_and_null_when_child_does_not_say(tmp_path):
    state = run_sim(tmp_path, FAKE.replace("'posture': 'STANDING'", "'posture': 'STANDING', 'policy_hz': 49.5"))
    m = state['metrics']
    assert m['policy_hz'] == 49.5 and m['gait_mode'] == 'start'
    for key in ('cam_fps', 'lidar_hz', 'depth_fps', 'imu_hz', 'cam_latency_ms', 'link', 'rtt_ms', 'body_temp_c'):
        assert m[key] is None, key  # 시뮬 자식이 재지 않는 값
    parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
    assert parsed.metrics.policy_hz == 49.5
    assert run_sim(tmp_path, FAKE)['metrics']['policy_hz'] is None
