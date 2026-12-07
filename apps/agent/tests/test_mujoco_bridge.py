"""mujoco_bridge glue: a fake child (plain Python) on real pipes; no Node, server or robot.

The Node child itself is covered by apps/simagent/tests/child.test.mjs.
"""
import asyncio
import json
import os
import sys
import time

import pytest

from foothold_agent.link.session import MotionCommand, Session
from foothold_agent.mujoco_bridge.gait import SimGait
from foothold_agent.mujoco_bridge.node import MujocoNode
from foothold_agent.mujoco_bridge.__main__ import charge_receiver, identity

FAKE = r'''
import json, os, sys, threading, time
mode, log = sys.argv[1], sys.argv[2]
stop = True
sim_t = 0.0
gait = ('start', None)  # (walking policy, policy_ack) as child.mjs reports them
ack = None  # charge_ack: seq of the last charge line this child processed (child.mjs); mode noack never confirms
out = open(log, 'a', buffering=1)
out.write(json.dumps({'env_token': any(k.startswith('FOOTHOLD_AGENT_') for k in os.environ)}) + '\n')
def read():
    global stop, ack, gait
    for line in sys.stdin:
        out.write(line)
        m = json.loads(line)
        if m['t'] == 'stop': stop = True
        if m['t'] == 'resume': stop = False
        if m['t'] == 'charge' and mode != 'noack': ack = m.get('seq')
        if m['t'] == 'gait': gait = (m['policy'], m['seq'])
    os._exit(0)
threading.Thread(target=read, daemon=True).start()
start = time.monotonic()
while True:
    age = time.monotonic() - start
    if mode == 'die' and age > .5: os._exit(3)
    if mode == 'silent' and age > .5:
        time.sleep(.05); continue
    if mode == 'gap' and .8 < age < 2.2:
        time.sleep(.05); continue
    if mode == 'garbage' and age > .5:
        print('not json', flush=True); time.sleep(.05); continue
    sim_t += .05
    print(json.dumps({'schema': 'v2_live/state/1', 'episode': 0, 'sim_t': round(sim_t, 3), 'stop_requested': stop,
        'reset_in_progress': False, 'policy_running': True, 'x': 1.0, 'y': 2.0, 'yaw': 0.0, 'vx': 0.3, 'vy': 0.4,
        'wz': 0.0, 'fallen': False, 'cmd_applied': [0, 0, 0], 'battery_soc': 88.5,
        'joint_temp_c': [25.4, 31.6, 40.2, 25.0, 30.9, 39.5, 25.1, 33.2, 41.0, 24.6, 32.8, 40.4],
        'joint_q': [-0.1, 0.8, -1.5, 0.1, 0.81, -1.51, -0.11, 1.0, -1.52, 0.12, 1.01, -1.53],
        'battery_minutes_left': 287, 'roll': 0.01, 'pitch': -0.02, 'posture': 'STANDING', 'base_height': 0.31, 'heat_rest': True,
        'battery_empty': mode == 'empty', 'battery_charging': mode == 'charging', 'charge_ack': ack,
        'policy': gait[0], 'policy_ack': gait[1], 'policy_failed': None, 'policy_wait': None}), flush=True)
    time.sleep(.05)
'''


def make(tmp_path, mode):
    log = tmp_path / 'stdin.log'
    env = {**os.environ, 'FOOTHOLD_AGENT_TOKEN': 'must-not-reach-child'}
    return MujocoNode([sys.executable, '-c', FAKE, mode, str(log)], env=env), log


def lines(log):
    return [json.loads(x) for x in log.read_text().splitlines()]


async def started(bridge, seen):
    return await asyncio.wait_for(bridge.start(seen.append, on_telemetry=seen.append), 10)


def test_normal_child_feeds_session_shapes_and_receives_stop_first(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'normal')
        seen = []
        try:
            sink = await started(bridge, seen)
            await asyncio.sleep(.3)
            raw = [s for s in seen if isinstance(s, dict) and s.get('schema')]
            assert raw and raw[-1]['stop_requested'] is True
            snap = bridge.inputs.telemetry.snapshot()
            assert snap['battery'] == {'soc': 88.5, 'minutes_left': 287}
            assert snap['speed'] == pytest.approx(0.5)
            devices = bridge.inputs.device_snapshot()
            assert devices == [{'key': 'sim-battery', 'kind': 'BATTERY', 'label': '시뮬 배터리', 'state': 'OK'},
                               {'key': 'sim-joint-temp', 'kind': 'OTHER', 'label': '시뮬 관절 온도', 'state': 'OK'}]
            # SENSOR_LOG lidar: a fresh ScanSource ring (media.py on_scan) is the LIDAR device receipt.
            bridge.inputs.mailbox.put(lidar=bridge.inputs.now())
            await asyncio.sleep(.05)
            assert {'key': 'sim-lidar', 'kind': 'LIDAR', 'label': '시뮬 L1 라이다', 'state': 'OK'} in bridge.inputs.device_snapshot()
            sink.apply(MotionCommand(velocity=(0.6, 0.0, 0.0)))  # latched sink: still zero
            await asyncio.sleep(.2)
        finally:
            bridge.close()
        got = lines(log)
        assert got[0] == {'env_token': False}, 'agent token must not reach the child'
        commands = got[1:]
        assert commands[0]['t'] in ('cmd', 'stop') and any(c['t'] == 'stop' for c in commands[:3])
        assert all(c['v'] == [0, 0, 0] for c in commands if c['t'] == 'cmd')
    asyncio.run(run())


def test_child_death_is_terminal_and_holds_output(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'die')
        try:
            sink = await started(bridge, [])
            t0 = time.monotonic()
            with pytest.raises(RuntimeError, match='MuJoCo bridge failed'):
                await asyncio.wait_for(bridge.wait_failure(), 3)
            assert time.monotonic() - t0 < 1.5
            assert sink.output_safety()[1] is True  # held until fresh STOP + new unlock
        finally:
            with pytest.raises(RuntimeError):
                bridge.close()  # failed output stays visible at shutdown
    asyncio.run(run())


def test_garbage_state_line_pauses_and_invalidates(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'garbage')
        try:
            sink = await started(bridge, [])
            await asyncio.sleep(.8)
            # Codex 8 차 12/06 · 팀장 규칙: 시뮬의 깨진 상태 줄은 STOP 되먹임 hold 가 아니다 (움직임 0 · 상태 무효만)
            assert sink.output_safety()[1] is False
            assert bridge.inputs.telemetry.snapshot()['observation'] is None
        finally:
            bridge.close()
    asyncio.run(run())


def test_silent_child_goes_stale_within_state_stale(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'silent')
        try:
            sink = await started(bridge, [])
            await asyncio.sleep(1.8)  # 0.5 s output + STATE_STALE 1.0 s + margin
            # Owner 12/04: a sim state gap zeroes motion but is not a STOP feedback hold.
            assert sink.output_safety()[1] is False
            snap = bridge.inputs.telemetry.snapshot()
            assert snap['observation'] is None and snap['battery'] == {'soc': None}
            assert bridge.inputs.device_snapshot()[0]['state'] == 'MISSING'
        finally:
            bridge.close()
    asyncio.run(run())


def test_state_gap_sends_no_stop_and_resumes_without_hold(tmp_path):
    """Owner 12/01 00:09 · 12/04: only app STOP and voice STOP latch. A 1.4 s state gap (past STATE_STALE)
    must not send a STOP line to the child (which would come back as stop_requested and relatch Core)."""
    async def run():
        bridge, log = make(tmp_path, 'gap')
        try:
            sink = await started(bridge, [])
            await asyncio.sleep(.7)  # initial STOP sent and confirmed by the child's stop_requested
            stops_before = sum(1 for c in lines(log)[1:] if c['t'] == 'stop')
            await asyncio.sleep(1.4)  # gap 0.8..2.2 s: stale after 1.8 s
            assert bridge.inputs.telemetry.snapshot()['observation'] is None  # the gap is seen
            await asyncio.sleep(.6)  # state is back
            assert bridge.inputs.telemetry.snapshot()['observation'] is not None
            assert sink.output_safety()[1] is False
            assert sum(1 for c in lines(log)[1:] if c['t'] == 'stop') == stops_before  # before close's own STOP
        finally:
            bridge.close()
    asyncio.run(run())


def test_hello_identity_matches_contract_shape():
    session = Session(identity=identity(time.monotonic))
    session.update_devices([{'key': 'sim-battery', 'kind': 'BATTERY', 'label': '시뮬 배터리', 'state': 'OK'}])
    hello = session.connect().messages[0]
    # 12/06 08:10 켜짐은 잠그지 않음 (안쪽 잠금도 없음 · 팀장 12/01 · 12/04)
    assert hello['t'] == 'hello' and hello['proto'] == 'fh-agent/2' and hello['latched'] is False and not session.core.latch
    assert hello['robot_model'] == 'unitree_go2'
    caps = hello['execution_capabilities']
    assert caps['contract'] == 'scenario/2'
    # No step executor on this path: advertise nothing as SUPPORTED until run execution exists.
    assert caps['actions'] and not any(a['state'] == 'SUPPORTED' for a in caps['actions'])
    assert all(a['reason'] for a in caps['actions'])
    state = session._state()
    assert state['mode'] == 'FREE' and state['latched'] is False and not session.core.latch   # 12/06 08:10 잠그지 않음
    try:
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..'))
        import contracts.models as C
    except ModuleNotFoundError:
        pytest.skip('pydantic/apps.contracts unavailable for wire validation')
    C.AgentHello.model_validate(hello)
    C.AgentState.model_validate(state)


def test_ready_file_written_with_own_pid_only_on_server_connect(tmp_path):
    from foothold_agent.mujoco_bridge.__main__ import ReadySession
    ready = tmp_path / 'ready'
    session = ReadySession(identity=identity(time.monotonic), ready_file=str(ready))
    assert not ready.exists()  # constructing (child up, no server yet) is not readiness
    session.connect()
    assert ready.read_text() == str(os.getpid())
    ready.unlink()
    session.connect()  # reconnects do not rewrite it
    assert not ready.exists()
    plain = ReadySession(identity=identity(time.monotonic), ready_file=None)
    plain.connect()  # no file configured: unchanged Session behaviour


def test_sim_body_pose_reaches_agent_state_pose_on_the_bound_map_floor(tmp_path):
    """11/28: MuJoCo body pose (sim ground truth = map frame, as Gazebo gt_identity) fills AgentState.pose."""
    from uuid import uuid4
    from foothold_agent.link.telemetry import project
    from foothold_agent.ros_bridge.telemetry import MapBinding
    from apps.contracts.models import AgentState
    floor, version = str(uuid4()), str(uuid4())
    binding = MapBinding('plant_a', 'l1', 'plant_a-l1', floor, version, 'a' * 64, 0, 'mujoco-local')
    async def run():
        log = tmp_path / 'stdin.log'
        bridge = MujocoNode([sys.executable, '-c', FAKE, 'normal', str(log)], env=dict(os.environ), map_binding=binding)
        seen = []
        try:
            await started(bridge, seen)
            await asyncio.sleep(.3)
            snap = bridge.inputs.telemetry.snapshot()
            pose = project(snap, time.monotonic())['pose']
            assert (pose['floor_id'], pose['map_version_id'], pose['x'], pose['y'], pose['yaw']) == (floor, version, 1.0, 2.0, 0.0)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(snap)
            state = session._state()
            assert state['pose']['x'] == 1.0 and state['pose']['y'] == 2.0 and state['pose']['floor_id'] == floor
            AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
        finally:
            bridge.close()
    asyncio.run(run())


def test_no_map_binding_keeps_pose_empty(tmp_path):
    from foothold_agent.link.telemetry import project
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            pose = project(bridge.inputs.telemetry.snapshot(), time.monotonic())['pose']
            assert pose['x'] is None and pose['floor_id'] is None
        finally:
            bridge.close()
    asyncio.run(run())


def test_run_config_binds_body_pose_to_the_spawn_floor():
    import json as _json
    from uuid import uuid4
    from foothold_agent.mujoco_bridge.__main__ import run_config, body_binding
    rows = [dict(world_id='plant_a', ros_floor_id=f, ros_map_version='plant_a-' + f, floor_id=str(uuid4()),
                 map_version_id=str(uuid4()), sha256=c * 64, building_id=str(uuid4()), ros_building_id='plant_a',
                 source_pgm_sha256='0' * 64) for f, c in (('l1', 'a'), ('l2', 'b'))]
    env = dict(FH_SIM_ROBOT_ID=str(uuid4()), FH_SIM_ORG_ID=str(uuid4()), FH_SIM_MAP_BINDINGS=_json.dumps(rows),
               FOOTHOLD_SCENARIO_DATA_ORIGIN='http://127.0.0.1:1', FOOTHOLD_RUN_OUTBOX_PATH='/tmp/x.sqlite')
    b = body_binding(run_config(env))
    assert (b.ros_floor_id, b.floor_id, b.map_version_id, b.sha256, b.episode) == ('l1', rows[0]['floor_id'], rows[0]['map_version_id'], 'a' * 64, 0)
    b = body_binding(run_config({**env, 'FH_SIM_SPAWN_FLOOR': 'l2'}))
    assert b.ros_floor_id == 'l2' and b.floor_id == rows[1]['floor_id']
    assert body_binding(run_config({**env, 'FH_SIM_SPAWN_FLOOR': 'l3'})) is None  # no approved map: no pose
    assert body_binding(None) is None


def test_sim_joint_temperatures_reach_agent_state_robot_info(tmp_path):
    """11/28 14:02: 시뮬 관절 온도 (MuJoCo 토크로 적분) 가 실기와 같은 칸 robot_info.temperature.joints (정수 °C, SDK 순서)."""
    from apps.contracts.models import AgentState
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            state = session._state()
            temp = state['robot_info']['temperature']
            assert temp['joints'] == [25, 32, 40, 25, 31, 40, 25, 33, 41, 25, 33, 40]
            assert temp['battery'] == [None] * 4 and temp['imu'] is None and temp['body'] == [None, None]
            assert 0 <= temp['age_s'] <= 1.0
            assert state['battery']['soc'] == 88.5
            parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
            assert parsed.robot_info.temperature.joints == temp['joints']
            assert bridge.inputs.device_snapshot()[-1] == {'key': 'sim-joint-temp', 'kind': 'OTHER', 'label': '시뮬 관절 온도', 'state': 'OK'}
        finally:
            bridge.close()
    asyncio.run(run())


def test_sim_joint_angles_reach_agent_state_robot_info_joints(tmp_path):
    """11/29 01:57: 시뮬 관절 각 (child joint_q, SDK 순서 rad) 이 실기와 같은 칸 robot_info.joints 로 (웹 타일이 그 다리를 그린다)."""
    from apps.contracts.models import AgentState, ScreenState
    from foothold_agent.go2_readonly.state import SDK_JOINTS
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            state = session._state()
            joints = state['robot_info']['joints']
            assert joints['names'] == list(SDK_JOINTS)
            assert joints['positions'] == [-0.1, 0.8, -1.5, 0.1, 0.81, -1.51, -0.11, 1.0, -1.52, 0.12, 1.01, -1.53]
            assert 0 <= joints['age_s'] <= 1.0
            parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
            assert parsed.robot_info.joints.positions == joints['positions']
            # 웹이 받는 ScreenState 에서도 같은 칸 · 같은 순서
            screen = ScreenState.model_validate(dict(robot='00000000-0000-0000-0000-000000000001', connection='ONLINE',
                robot_info=parsed.robot_info.model_dump(mode='json'), status='IDLE', battery=None, location=None,
                devices=[], speed=None, latency_ms=None, latched=False, stop_gen=0, applied=[0, 0, 0]))
            assert screen.model_dump(mode='json')['robot_info']['joints']['positions'] == joints['positions']
        finally:
            bridge.close()
    asyncio.run(run())


def test_sim_body_quaternion_reaches_robot_info(tmp_path):
    """11/30 13:39: 웹 Go2 그림은 몸 기울기를 robot_info.quaternion 에서만 읽는다 (go2model.tsx go2Pose).
    시뮬이 그 칸을 안 보내 앉기 · 기지개의 몸 pitch 가 그림에서 0 이었다. 실기 (reporting.py) 와 같은 칸으로 보낸다."""
    import math
    from apps.contracts.models import AgentState
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            quaternion = session._state()['robot_info']['quaternion']
            w, x, y, z = quaternion['wxyz']
            # 자식 줄 roll 0.01 · pitch -0.02 · yaw 0 (ZYX) 를 다시 낸다
            assert abs(math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) - .01) < 1e-9
            assert abs(math.asin(2 * (w * y - z * x)) - -.02) < 1e-9
            assert abs(math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))) < 1e-9
            assert 0 <= quaternion['age_s'] <= 1.0
            parsed = AgentState.model_validate({**session._state(), 'stop_ref': 0, 'mode': 'IDLE'})
            assert parsed.robot_info.quaternion.wxyz == quaternion['wxyz']
            # 12/07: 사건 기록 몸 높이 (시뮬 전용 칸, 실기 position 오돔과 따로)
            assert parsed.robot_info.position is None
            assert parsed.robot_info.sim_body_height_m == .31
            # 12/07 Codex VERIFY-AME2-C 막음 2: 고정 시뮬 스스로 식히는 쉼 (시뮬 전용 보기 값)
            assert parsed.robot_info.sim_heat_rest is True
        finally:
            bridge.close()
    asyncio.run(run())


def test_bad_sim_joint_angles_are_dropped():
    from foothold_agent.mujoco_bridge.node import joint_positions
    good = [0.0] * 12
    assert joint_positions({'joint_q': good}) == good
    for bad in ([0.0] * 11, [0.0] * 11 + [float('nan')], [0.0] * 11 + [45.0], [0.0] * 11 + ['0'], None):
        assert joint_positions({'joint_q': bad}) is None
    assert joint_positions(None) is None


def test_sim_joint_temperatures_expire_with_state(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'silent')
        try:
            await started(bridge, [])
            await asyncio.sleep(1.8)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            assert 'robot_info' not in session._state()
        finally:
            bridge.close()
    asyncio.run(run())


def test_child_command_has_no_fixed_drain_and_passes_ambient():
    from foothold_agent.mujoco_bridge.__main__ import child_command
    env = {'FH_SIM_SRC': '/x', 'FH_SIM_NODE': sys.executable, 'FH_SIM_BATTERY_DRAIN': '5', 'FH_SIM_AMBIENT_C': '18'}
    cmd = child_command(env)
    assert '--battery-drain' not in cmd
    assert cmd[cmd.index('--ambient-c') + 1] == '18'
    default = child_command({'FH_SIM_SRC': '/x', 'FH_SIM_NODE': sys.executable})
    assert '--ambient-c' not in default and '--robot-id' not in default  # child picks the per-robot (else per-seed) ambient


def test_child_command_passes_robot_id_for_per_robot_thermal_spread():
    from foothold_agent.mujoco_bridge.__main__ import child_command
    env = {'FH_SIM_SRC': '/x', 'FH_SIM_NODE': sys.executable, 'FH_SIM_ROBOT_ID': 'r-1'}
    cmd = child_command(env)
    assert cmd[cmd.index('--robot-id') + 1] == 'r-1' and '--ambient-c' not in cmd
    off = child_command({**env, 'FH_SIM_VITALS_SPREAD': 'off'})
    assert off[off.index('--vitals-spread') + 1] == 'off'
    assert '--weak-joint' not in cmd  # no weak joint unless simmgr named this robot
    weak = child_command({**env, 'FH_SIM_WEAK_JOINT': 'warn'})
    assert weak[weak.index('--weak-joint') + 1] == 'warn'


def test_child_command_passes_same_body_restart_vitals():
    """11/29 재기동: simmgr 가 넣은 마지막 관절 온도 · 쉰 시간이 자식 인자로 (없으면 인자 없음)."""
    from foothold_agent.mujoco_bridge.__main__ import child_command
    base = {'FH_SIM_SRC': '/x', 'FH_SIM_NODE': sys.executable}
    cmd = child_command({**base, 'FH_SIM_BATTERY_START': '73.25', 'FH_SIM_JOINT_TEMP_START': ',51' + ',40' * 10,
                         'FH_SIM_REST_S': '600.5'})
    assert cmd[cmd.index('--battery-start') + 1] == '73.25'
    assert cmd[cmd.index('--joint-temp-start') + 1] == ',51' + ',40' * 10
    assert cmd[cmd.index('--rest-s') + 1] == '600.5'
    plain = child_command(base)
    assert '--joint-temp-start' not in plain and '--rest-s' not in plain


def test_sim_gait_attitude_fallen_and_minutes_left_reach_agent_state(tmp_path):
    """11/28 14:45: 걸음 이름 · 자세 · 넘어짐 · 남은 분도 실기와 같은 칸으로."""
    from apps.contracts.models import AgentState
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            session = Session(identity=identity(time.monotonic))
            session.gait_handler = SimGait()  # __main__ 이 꽂는 것과 같음 (A7)
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            state = session._state()
            # A7: 처음은 classic (FACTORY, 부팅한 Go2 와 같음). 시뮬은 어느 모드든 같은 ONNX 로 걷는다.
            assert state['gait'] == {'gait': 'classic', 'available': ['classic', 'sport', 'start']}
            assert state['control'] == 'FACTORY'
            info = state['robot_info']
            assert info['attitude'] == {'roll': 0.01, 'pitch': -0.02} and info['fallen'] is False
            assert state['battery'] == {'soc': 88.5, 'minutes_left': 287}
            parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': state.get('mode') or 'IDLE'})
            assert parsed.gait.gait == 'classic' and parsed.control == 'FACTORY' and parsed.battery.minutes_left == 287
            assert parsed.robot_info.attitude.pitch == -0.02 and parsed.robot_info.fallen is False
            # 걸음 요청이 거절돼도 지금 걸음은 그대로 보인다.
            session.gait_handler.result = dict(request_id='g', gait='ame2', status='REJECTED', code='GAIT_NOT_READY', sdk_code=None)
            assert session._state()['gait']['gait'] == 'classic'
        finally:
            bridge.close()
    asyncio.run(run())


def test_sim_gait_and_attitude_expire_with_state(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'silent')
        try:
            await started(bridge, [])
            await asyncio.sleep(1.8)
            session = Session(identity=identity(time.monotonic))
            session.update_telemetry(bridge.inputs.telemetry.snapshot())
            state = session._state()
            assert 'gait' not in state and 'robot_info' not in state and state['battery'] == {'soc': None}
        finally:
            bridge.close()
    asyncio.run(run())


def test_child_command_passes_slot_spawn_only_when_set():
    """app-lx 11/28 15:11: simmgr slot spawn_xyyaw -> FH_SIM_SPAWN -> child --spawn. 없으면 옛 인자 그대로."""
    from foothold_agent.mujoco_bridge.__main__ import child_command
    base = {'FH_SIM_SRC': '/x', 'FH_SIM_NODE': sys.executable}
    assert '--spawn' not in child_command(base)
    cmd = child_command({**base, 'FH_SIM_SPAWN': '438.5714,-253.4286,0.0'})
    assert cmd[cmd.index('--spawn') + 1] == '438.5714,-253.4286,0.0'
    for bad in ('1,2', '1,2,nan', 'a,b,c', '1,2,3,4'):
        with pytest.raises(ValueError):
            child_command({**base, 'FH_SIM_SPAWN': bad})


def test_robot_id_alone_is_not_a_scenario_run_config():
    """simmgr gives every slot FH_SIM_ROBOT_ID (thermal key); runs still need all the run keys, fail-closed."""
    from foothold_agent.mujoco_bridge.__main__ import run_config
    assert run_config({'FH_SIM_ROBOT_ID': 'r-1'}) is None
    with pytest.raises(ValueError):
        run_config({'FH_SIM_ROBOT_ID': 'r-1', 'FH_SIM_ORG_ID': 'o-1'})


def test_sim_policy_name_follows_the_policy_folder(tmp_path):
    # world.mjs pickStartPolicy 와 같은 순서: 후보 1 (F m250) 파일이 있으면 그 이름, 없으면 m15500
    from foothold_agent.mujoco_bridge.__main__ import sim_policy_name
    assert sim_policy_name({'FH_SIM_SRC': str(tmp_path)}) == 'start-m15500'
    (tmp_path / 'start-F-Gamp3s2-m250_map_off.onnx').write_bytes(b'')
    assert sim_policy_name({'FH_SIM_SRC': '/x', 'FH_SIM_POLICY_DIR': str(tmp_path)}) == 'start-F-Gamp3s2-m250'
    assert sim_policy_name({'FH_SIM_SRC': str(tmp_path)}) == 'start-F-Gamp3s2-m250'
    assert sim_policy_name({'FH_SIM_SRC': str(tmp_path), 'FH_SIM_START_MAP': 'reconstruction'}) == 'start-m15500'


def test_policy_line_carries_a_seq_and_the_child_report_is_read(tmp_path):
    """SimGait child = MujocoNode: 'gait' 줄에 seq, 자식 상태 줄의 policy · policy_ack · policy_failed · policy_wait 를 읽는다."""
    async def run():
        bridge, log = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            assert bridge.policy('ame2') == 1 and bridge.policy('start') == 2
            await asyncio.sleep(.3)
            report = bridge.policy_report
        finally:
            bridge.close()
        assert [c for c in lines(log)[1:] if c['t'] == 'gait'] == [{'t': 'gait', 'policy': 'ame2', 'seq': 1},
                                                                   {'t': 'gait', 'policy': 'start', 'seq': 2}]
        assert report[:4] == ('start', 2, None, None)
    asyncio.run(run())


def test_main_wires_gait_switches_to_the_child():
    import inspect
    from foothold_agent.mujoco_bridge import __main__ as main
    assert 'child=bridge' in inspect.getsource(main.run)


def test_map_pose_uses_heading_not_flipped_zyx_yaw():
    """Heart rear stand (pitch past vertical): ZYX yaw flips by pi, the child's heading does not (12/02)."""
    from foothold_agent.mujoco_bridge.node import heading_of
    assert heading_of({'yaw': 3.1, 'heading': 0.04}) == 0.04
    assert heading_of({'yaw': 0.2}) == 0.2                    # older child without heading
    assert heading_of({'yaw': 0.2, 'heading': float('nan')}) == 0.2
    assert heading_of({'yaw': 0.2, 'heading': 9.0}) == 0.2


def test_holder_line_on_change_and_loop_follows_user_lease():
    """Codex VERIFY-AME2-GAP 막음 1 (12/07): USER 조종권이면 자식에게 'holder' user=True (바뀔 때만)."""
    from types import SimpleNamespace
    from foothold_agent.mujoco_bridge.__main__ import holder_loop
    node = MujocoNode.__new__(MujocoNode)
    sent = []
    node._send = sent.append
    driver = SimpleNamespace(holder_type=None)

    async def drive():
        task = asyncio.create_task(holder_loop(driver, node, period=0.01))
        await asyncio.sleep(0.05)
        driver.holder_type = 'USER'
        await asyncio.sleep(0.05)
        driver.holder_type = 'RUN'
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    asyncio.run(drive())
    assert sent == [{'t': 'holder', 'user': False}, {'t': 'holder', 'user': True}, {'t': 'holder', 'user': False}]


def test_charge_relays_the_server_swap_state_only():
    """Codex VERIFY-AME2-C4 · C5 · C6 (12/07): 교체 끝은 서버가 정한다. 브리지는 on 의 칸 id (slot) 와 서버의 마지막 완료 교체
    칸 id (swapped) 를 그대로 옮기고 시각을 재지 않는다. 판정 (같은 칸 · 한 번) 은 자식."""
    from datetime import datetime, timedelta, timezone
    node = MujocoNode.__new__(MujocoNode)
    node.now = lambda: 1e9   # 시각과 무관
    node._charge_seq, node.charge_sent = 0, None
    sent = []
    node._send = sent.append
    receive = charge_receiver(lambda _: None, node.charge)
    a, sb = '3fd5a7d0-6b5e-5c2a-9719-56de1b331748', '9b0c1e1a-1111-4222-8333-444455556666'
    b = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat().replace('+00:00', 'Z')
    receive({'t': 'sim.charge', 'on': False, 'until': None, 'swapped': a})
    receive({'t': 'sim.charge', 'on': False, 'until': None})
    receive({'t': 'sim.charge', 'on': True, 'until': b, 'slot': sb, 'swapped': a})
    assert sent[:2] == [{'t': 'charge', 'on': False, 'swapped': a, 'seq': 1}, {'t': 'charge', 'on': False, 'swapped': None, 'seq': 2}]
    on = sent[2]
    assert (on['on'], on['slot'], on['swapped'], on['seq']) == (True, sb, a, 3) and 290 < on['for_s'] <= 300


def test_heat_resting_reads_a_fresh_child_flag_only():
    """VERIFY-AME2-C2 막음 1: LocalNav 가 기다리는 신호 = 1 초 안의 자식 heat_rest True."""
    from types import SimpleNamespace
    clock = [50.0]
    node = MujocoNode.__new__(MujocoNode)
    node.now = lambda: clock[0]
    node.inputs = SimpleNamespace(telemetry=SimpleNamespace(heat_rest=None))
    assert not node.heat_resting()
    node.inputs.telemetry.heat_rest = (True, 49.5)
    assert node.heat_resting()
    clock[0] = 51.0
    assert not node.heat_resting()   # stale
    node.inputs.telemetry.heat_rest = (False, 51.0)
    assert not node.heat_resting()
