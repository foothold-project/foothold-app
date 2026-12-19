"""Node MuJoCo child (apps/simagent/child.mjs) in place of rclpy; everything else is ros_bridge's.

The child speaks one JSON object per line (apps/simagent/README.md). Its state
lines use the Gazebo `/v2_live/state` schema, so ros_bridge.Inputs, StateGate,
Telemetry and RosSink are reused unchanged: the safety contract stays in Python.
Only the transport (pipes instead of DDS topics) and the sim's own measurements are added
here: battery soc and joint motor temperatures, both integrated by the child from MuJoCo's
joint torques and velocities (apps/simagent/vitals.mjs), plus their devices. Temperatures
go out in the same field as the real Go2 (AgentState.robot_info.temperature, int degC,
SDK motor order); joint angles (child joint_q, rad, SDK order) in the real Go2's
robot_info.joints, so the web tile draws the legs the policy actually moves.
"""

import asyncio
from datetime import datetime, timezone
import json
import math
import os
import subprocess
import threading
import time

from foothold_agent.go2_readonly.state import SDK_JOINTS
from foothold_agent.link.metrics import RATES
from foothold_agent.safety.core import STATE_STALE, finite
from foothold_agent.ros_bridge.diagnostics import StallDiagnostics
from foothold_agent.ros_bridge.node import Inputs
from foothold_agent.ros_bridge.sink import RosSink
from foothold_agent.ros_bridge.telemetry import Telemetry
from .actions import child_result

# key -> (kind, label); same descriptor shape as ros_bridge SENSOR_TOPICS.
DEVICES = {'sim-camera': ('CAMERA_RGB', '시뮬 앞 카메라'), 'sim-battery': ('BATTERY', '시뮬 배터리'), 'sim-joint-temp': ('OTHER', '시뮬 관절 온도'),
           'sim-lidar': ('LIDAR', '시뮬 L1 라이다')}  # sim-lidar: media.ScanSource ring (map grid, same as the relay)
FIRST_STATE_TIMEOUT = 30.0  # wasm compile + world load on a cold start
MAX_LINE = 65536


def joint_temperatures(raw):
    """Child joint_temp_c (12 finite degC, SDK order) -> contract ints, or None."""
    values = raw.get('joint_temp_c') if isinstance(raw, dict) else None
    if not isinstance(values, list) or len(values) != 12 or not all(finite(v) for v in values):
        return None
    return [round(v) for v in values]


def joint_positions(raw):
    """Child joint_q (12 finite rad within one turn, SDK order) -> list, or None."""
    values = raw.get('joint_q') if isinstance(raw, dict) else None
    if (not isinstance(values, list) or len(values) != 12
            or not all(finite(v) and -2 * math.pi <= v <= 2 * math.pi for v in values)):
        return None
    return [float(v) for v in values]


POSTURES = ('UNKNOWN', 'LYING', 'STANDING', 'TRANSITIONING', 'SITTING')  # contract PostureState.state


def battery_refusal(raw):
    """Run start/resume refusal code from the child's battery (S16), or None.

    The child itself zeroes motion and lies down while charging or empty (apps/simagent/child.mjs);
    this only names the reason for run.start / run.control resume (observer.run_gate)."""
    if not isinstance(raw, dict):
        return None
    if raw.get('battery_charging') is True:
        return 'BATTERY_CHARGING'
    if raw.get('battery_empty') is True:
        return 'BATTERY_EMPTY'
    return None


def sim_charge(frame, now=None):
    """Server AgentSimCharge (scheduler.py, demo BATTERY_SWAP slot) -> (on, for_s, slot, swapped), else None.

    on needs the slot end (until): for_s = seconds left, so a missed off frame never extends charging.
    A deadline already past is off. slot = the on's schedule slot id, swapped = the server's last completed swap
    slot id (scheduler.Scheduler.swaps_ended), passed as is: the child decides once per id (Codex VERIFY-AME2-C5 · C6)."""
    if isinstance(frame, (str, bytes)):
        if b'sim.charge' not in (frame if isinstance(frame, bytes) else frame.encode('utf-8', 'replace')):
            return None
        try:
            frame = json.loads(frame)
        except (ValueError, UnicodeError, RecursionError):
            return None
    if not isinstance(frame, dict) or frame.get('t') != 'sim.charge' or type(frame.get('on')) is not bool:
        return None
    swapped = frame.get('swapped') if isinstance(frame.get('swapped'), str) else None
    if not frame['on']:
        return False, None, None, swapped
    try:
        until = datetime.fromisoformat(str(frame.get('until')).replace('Z', '+00:00'))
        left = (until - (now or datetime.now(timezone.utc))).total_seconds()
    except (ValueError, TypeError):
        return None
    if until.tzinfo is None or not math.isfinite(left):
        return None
    slot = frame.get('slot') if isinstance(frame.get('slot'), str) else None
    return (True, left, slot, swapped) if left > 0 else (False, None, None, swapped)


SIM_EVENT_VALUE = {'BATTERY_DRAIN': ('soc_pct', 1, 100), 'OVERHEAT': ('temp_c', 1, 150), 'LINK_DROP': ('seconds', 1, 120),
                   'FALL': (None, None, None), 'PUSH': (None, None, None)}


def sim_event(frame):
    """Server AgentSimEvent (fh_server/sim_events.py, 현실 사건 모의) -> {kind, value}, else None.
    value: soc_pct · temp_c · seconds of that kind (None for FALL · PUSH). A frame out of the contract is None (ignored)."""
    if isinstance(frame, (str, bytes)):
        if b'sim.event' not in (frame if isinstance(frame, bytes) else frame.encode('utf-8', 'replace')):
            return None
        try:
            frame = json.loads(frame)
        except (ValueError, UnicodeError, RecursionError):
            return None
    if not isinstance(frame, dict) or frame.get('t') != 'sim.event' or frame.get('kind') not in SIM_EVENT_VALUE:
        return None
    name, low, high = SIM_EVENT_VALUE[frame['kind']]
    if name is None:
        return {'kind': frame['kind'], 'value': None}
    value = frame.get(name)
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        return None
    return {'kind': frame['kind'], 'value': float(value)}


def posture(raw):
    """Child posture (apps/simagent/posture.mjs) and body_still -> (state, still), or None."""
    if not isinstance(raw, dict) or raw.get('posture') not in POSTURES:
        return None
    return raw['posture'], raw.get('body_still') if type(raw.get('body_still')) is bool else None


def attitude(raw):
    """Child roll/pitch (rad, body quaternion) and fallen -> ((roll, pitch), fallen) or None."""
    if not isinstance(raw, dict):
        return None
    angles = tuple(raw.get(k) if finite(raw.get(k)) and -math.pi <= raw[k] <= math.pi else None
                   for k in ('roll', 'pitch'))
    fallen = raw.get('fallen') if type(raw.get('fallen')) is bool else None
    if all(v is None for v in angles) and fallen is None:
        return None
    return angles, fallen


def heading_of(raw):
    """Map-pose yaw: the child's heading (body y axis, child.mjs) when it is a finite angle, else its ZYX yaw.
    ZYX yaw flips by pi while the body is past vertical (Heart · Hello rear stand); heading does not (12/02)."""
    h = raw.get('heading')
    return h if finite(h) and -math.pi <= h <= math.pi else raw['yaw']


def body_height(raw):
    """Child base_height (m, body minus the mean of the four feet, world.mjs baseHeight) -> rounded m, or None.
    사건 기록의 몸 높이 (incident_capture): 서 있으면 약 0.3, 엎드리거나 넘어지면 0 가까이 (팀장 12/07 00:45)."""
    h = raw.get('base_height') if isinstance(raw, dict) else None
    return round(h, 3) if finite(h) and -1 <= h <= 2 else None


def body_quaternion(raw):
    """Child roll · pitch · yaw (ZYX of the MuJoCo body quaternion, child.mjs) -> unit [w, x, y, z], or None.

    The real agent sends the IMU quaternion as robot_info.quaternion (go2_direct/reporting.py); the web
    Go2 figure tilts the body only from it (go2model.tsx go2Pose), so a sim without it drew every
    sit and stretch with a level body (11/30 13:39)."""
    if not isinstance(raw, dict) or not all(finite(raw.get(k)) and -math.pi <= raw[k] <= math.pi
                                            for k in ('roll', 'pitch', 'yaw')):
        return None
    cr, sr = math.cos(raw['roll'] / 2), math.sin(raw['roll'] / 2)
    cp, sp = math.cos(raw['pitch'] / 2), math.sin(raw['pitch'] / 2)
    cy, sy = math.cos(raw['yaw'] / 2), math.sin(raw['yaw'] / 2)
    return [cr * cp * cy + sr * sp * sy, sr * cp * cy - cr * sp * sy,
            cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy]


class SimTelemetry(Telemetry):
    """Adds the child's own measurements; each expires with STATE_STALE like the state itself."""

    battery = None  # (soc, received_monotonic_s, minutes_left int | None)
    temperature = None  # (12 int degC SDK order, received_monotonic_s)
    joints = None  # (12 rad SDK order, received_monotonic_s, received wall ISO UTC)
    attitude = None  # ((roll, pitch), fallen, received_monotonic_s)
    quaternion = None  # ([w, x, y, z], received_monotonic_s, received wall ISO UTC)
    heat_rest = None  # (bool, received_monotonic_s): 고정 시뮬이 스스로 식히려 쉬는 중 (child.mjs heat_rest)
    body_height = None  # (m, received_monotonic_s): child base_height, 몸통 − 네 발 평균 높이 (사건 기록 몸 높이)
    policy = None  # (policy_running bool, received_monotonic_s, policy_hz float | None)
    posture = None  # (state, body_still bool | None, received_monotonic_s)
    action_sample = None  # (child serial, action, status, code)

    def _fresh(self, sample, at):
        return sample is not None and 0 <= self.now() - sample[at] <= STATE_STALE

    def snapshot(self):
        snapshot = super().snapshot()
        observation = snapshot['observation']
        if observation is None:
            return snapshot
        snapshot['action_sample'] = self.action_sample
        if self._fresh(self.battery, 1):
            snapshot['battery'] = {'soc': self.battery[0], 'minutes_left': self.battery[2]}
        # Walking mode and control come from mujoco_bridge.gait.SimGait on the Session (A7), not from here.
        if self._fresh(self.posture, 2):
            # Same PostureState as the real agent (go2_direct server._state); the sim has no
            # Unitree sport mode, so mode stays unknown. posture_sample feeds posture.SimPosture only.
            snapshot['posture'] = {'state': self.posture[0], 'mode': None}
            snapshot['posture_sample'] = self.posture
        if self._fresh(self.policy, 1):
            if len(self.policy) > 2 and self.policy[2] is not None:
                snapshot['metrics'] = {'policy_hz': self.policy[2]}  # D6 · imu · lidar 는 RATES (link/metrics.py) 가 잰다
        temperature, pose = self._fresh(self.temperature, 1), self._fresh(self.attitude, 2)
        joints = self._fresh(self.joints, 1)
        if temperature or pose or joints:
            # Same Go2RobotInfo shape the real agent sends (go2_direct/reporting.py). The contract's
            # only source value is 'GO2_DDS'; RobotSummary.simulation marks this robot. error_code is
            # not modelled here, so it stays unknown (None), never invented.
            (roll, pitch), fallen = self.attitude[:2] if pose else ((None, None), None)
            info = dict(source='GO2_DDS', attitude=dict(roll=roll, pitch=pitch), error_code=None,
                        fallen=fallen, fallen_source='imu_tilt_estimate')
            if temperature:
                info['temperature'] = dict(joints=list(self.temperature[0]), battery=[None] * 4, imu=None,
                                           body=[None, None], age_s=self.now() - self.temperature[1])
            if joints:
                # Same Go2Joints shape as go2_readonly.State (real LowState motor_state[i].q).
                info['joints'] = dict(received_at=self.joints[2], age_s=self.now() - self.joints[1],
                                      names=list(SDK_JOINTS), positions=list(self.joints[0]))
            if self._fresh(self.quaternion, 1):
                info['quaternion'] = dict(received_at=self.quaternion[2], age_s=self.now() - self.quaternion[1],
                                          wxyz=list(self.quaternion[0]))
            if self._fresh(self.body_height, 1):
                info['sim_body_height_m'] = self.body_height[0]
            if self._fresh(self.heat_rest, 1) and self.heat_rest[0]:
                info['sim_heat_rest'] = True
            snapshot['robot_info'] = info
        return snapshot


class SimInputs(Inputs):
    def _consume(self, bundle):
        camera = bundle.pop('camera', None)
        if camera is not None:
            self.devices['sim-camera'] = camera
        lidar = bundle.pop('lidar', None)
        if lidar is not None:
            self.devices['sim-lidar'] = lidar
        battery = bundle.pop('battery', None)
        if battery is not None:
            self.telemetry.battery = battery
            self.devices['sim-battery'] = battery[1]
        temperature = bundle.pop('temperature', None)
        if temperature is not None:
            self.telemetry.temperature = temperature
            self.devices['sim-joint-temp'] = temperature[1]
        joints = bundle.pop('joints', None)
        if joints is not None:
            self.telemetry.joints = joints
        pose = bundle.pop('attitude', None)
        if pose is not None:
            self.telemetry.attitude = pose
        quaternion = bundle.pop('quaternion', None)
        if quaternion is not None:
            self.telemetry.quaternion = quaternion
        height = bundle.pop('body_height', None)
        if height is not None:
            self.telemetry.body_height = height
        rest = bundle.pop('heat_rest', None)
        if rest is not None:
            self.telemetry.heat_rest = rest
        policy = bundle.pop('policy', None)
        if policy is not None:
            self.telemetry.policy = policy
        measured = bundle.pop('posture', None)
        if measured is not None:
            self.telemetry.posture = measured
        if 'action_sample' in bundle:
            self.telemetry.action_sample = bundle.pop('action_sample')
        super()._consume(bundle)

    # 시뮬 상태 입력의 어떤 거절 (늦음 · 되감김 · 깨진 줄 · 잘못된 측정 · 옛 에피소드) 도 실기처럼 hold 하지 않는다. hold 는
    # 출력기가 자식에게 STOP 줄을 보내고 자식 stop_requested 를 Core 가 robot_stop 으로 잠가, 사람이 요청하지 않은 STOP 과
    # 잠금 세대 +1 이 된다 (Codex 7 차 · 8 차 12/06: 늦은 상태 · cmd_applied 축 하나가 문자열인 invalid_measurement · 같은
    # 시뮬 시각의 policy_running=false). 팀장 규칙: STOP 은 음성 · 앱 둘뿐, 에이전트 · 서버는 스스로 STOP 하지 않는다.
    # 그 프레임은 버리고 (상태 끊김 · 측정 무효로만) 움직임 0 (pause) 과 기록만 남긴다.
    def reject(self, reason):
        self.sink.pause('sim_' + reason)
        self.mailbox.put(state=None, invalid=reason)

    def unsafe_same_stamp(self):
        self.sink.pause('sim_same_stamp_unsafe')
        return False  # 프레임 버림: Core 에도 안 감

    def feedback_gap(self, reason):
        # Owner 12/01 00:09 · 12/04: a sim or server hitch never latches STOP. Zero motion only (no STOP line
        # to the child, so it never reports stop_requested and Core never relocks); motion goes on when state returns.
        self.sink.pause('sim_' + reason)

    def device_snapshot(self):
        return [{"key": key, "kind": DEVICES[key][0], "label": DEVICES[key][1],
                 "state": "OK" if 0 <= self.now() - receipt <= STATE_STALE else "MISSING"}
                for key, receipt in sorted(self.devices.items())]


POLICIES = ('start', 'ame2')   # child.mjs walking ONNX


class MujocoNode:
    """Same surface as ros_bridge.node.RosNode: start() -> sink, inputs, wait_failure(), close()."""

    def __init__(self, command, *, env=None, now=time.monotonic, cwd=None, state_log=None, map_binding=None, rates=RATES):
        self.command, self.env, self.cwd, self.now, self.rates = list(command), env, cwd, now, rates
        # ros_bridge MapBinding of the floor the MuJoCo body walks. The child's body pose is the
        # simulation ground truth in that map's frame (Gazebo's 'gt_identity'), so it goes through
        # the same v2_map_status/1 -> Telemetry.location -> AgentState.pose path as Gazebo.
        self.map_binding = map_binding
        # Optional local measurement tap (JSON lines + host monotonic receipt) for
        # validation tools; never an input to safety decisions.
        self.state_log = open(state_log, 'a', buffering=1) if state_log else None
        self.battery_flags = None  # (empty, charging, received, charge_ack) from the child line itself (clean_state drops them)
        # seq of the last charge-on line: pending until a child line confirms it (charge_ack >= seq). A line the child
        # wrote before reading the charge line can arrive after it, so receive time is not proof (Codex P2, 8a8dbf93).
        self.charge_sent = None
        self._charge_seq = 0
        # (policy, policy_ack, policy_failed, policy_wait, received) from the child line: the ONNX it walks (SimGait)
        self.policy_report = None
        self._policy_seq = 0
        self.diagnostics = StallDiagnostics(now=now)
        self.sink = self.inputs = self.child = None
        self.error = None
        self.camera = None  # render_camera.RenderCamera, set by build_hub when runs are configured
        self._write_lock = threading.Lock()
        self._closing = threading.Event()
        self._threads = []
        self._loop = self._ready = self._failure = None

    def _send(self, message):
        line = (json.dumps(message, allow_nan=False) + '\n').encode()
        with self._write_lock:
            self.child.stdin.write(line)
            self.child.stdin.flush()

    def _notify_failure(self, exc):
        self.error = self.error or exc
        if self._failure is not None and not self._failure.done():
            self._failure.set_result(exc)

    def _set_ready(self):
        if not self._ready.done():
            self._ready.set_result(None)

    def _set_failed(self, exc):
        if not self._ready.done():
            self._ready.set_exception(exc)
        self._notify_failure(exc)

    def _fail(self, exc):
        """Terminal: emergency ZERO/STOP via RosSink, then surface on the owning loop."""
        self.error = self.error or exc
        if self.sink is not None:
            try:
                self.sink.fail(exc)
            except BaseException:
                pass
        try:
            self._loop.call_soon_threadsafe(self._set_failed, exc)
        except RuntimeError:
            pass

    async def start(self, on_state, *, on_telemetry=None, on_devices=None):
        self._loop = asyncio.get_running_loop()
        self._ready = self._loop.create_future()
        self._failure = self._loop.create_future()
        self.diagnostics.start()
        # The child never needs agent credentials.
        env = {k: v for k, v in (self.env if self.env is not None else os.environ).items()
               if not k.startswith('FOOTHOLD_AGENT_')}
        self.child = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      env=env, cwd=self.cwd)
        # Buffered pipes (#640): an unbuffered stdout readline reads one byte per syscall and
        # re-takes the GIL per byte, so in-process grid/A* work starved state past STATE_STALE.
        # _send flushes every line, so stdin latency is unchanged.
        self.sink = RosSink(
            self.diagnostics.wrap('publish_velocity', lambda v: self._send({'t': 'cmd', 'v': list(v)})),
            self.diagnostics.wrap('publish_stop', lambda: self._send({'t': 'stop'})),
            self.diagnostics.wrap('publish_resume', lambda: self._send({'t': 'resume'})),
            now=self.now, diagnostics=self.diagnostics, soft_deadline=True,
            on_error=lambda exc: self._loop.call_soon_threadsafe(self._set_failed, exc))
        self.inputs = SimInputs(self._loop, self.sink, on_state, now=self.now, on_error=self._notify_failure,
                                telemetry=SimTelemetry(now=self.now, binding=self.map_binding),
                                on_telemetry=on_telemetry, on_devices=on_devices)
        self._first = threading.Event()
        for target, name in ((self._read, 'mujoco-child-reader'), (self._publish, 'mujoco-child-output')):
            thread = threading.Thread(target=target, name=name, daemon=True)
            thread.start()
            self._threads.append(thread)
        await self._ready
        return self.sink

    def posture(self, action):
        """One child posture line (stand_down / stand_up / halt); acceptance is posture.SimPosture's."""
        self._send({'t': 'posture', 'action': action})

    def goal(self, point):
        """AME-2 세계 목표 (mujoco_bridge.goal): (x, y, heading) 또는 None (지움). 자식은 살아 있는 cmd 가 있을 때만 쓴다."""
        if point is None:
            if getattr(self, '_goal_sent', False):
                self._send({'t': 'goal', 'clear': True})
                self._goal_sent = False
            return
        self._send({'t': 'goal', 'x': float(point[0]), 'y': float(point[1]), 'yaw': float(point[2])})
        self._goal_sent = True

    def action(self, frame):
        self._send(frame)

    def heat_resting(self):
        """True while the child reports a fixed sim's self-cooling rest (heat_rest, fresh within 1 s): route.LocalNav holds."""
        t = getattr(self.inputs, 'telemetry', None) if getattr(self, 'inputs', None) is not None else None
        rest = getattr(t, 'heat_rest', None) if t is not None else None
        return bool(rest and rest[0] and 0 <= self.now() - rest[1] <= 1)

    def holder(self, user):
        """Lease holder line (child.mjs 'holder'): user=True while a USER (app) lease is held, so a fixed sim does not
        carry a fallen body back to a safe spot under the operator's hands (Codex VERIFY-AME2-GAP 막음 1). Sent on change."""
        user = bool(user)
        if getattr(self, '_holder_sent', None) is not user:
            self._send({'t': 'holder', 'user': user})
            self._holder_sent = user

    def policy(self, name):
        """Walking ONNX line (child.mjs 'gait'): 'start' | 'ame2' (SimGait). Returns its seq: the child's
        policy_ack in policy_report reaches it once the child has read this line."""
        self._policy_seq += 1
        self._send({'t': 'gait', 'policy': name, 'seq': self._policy_seq})
        return self._policy_seq

    def charge(self, on, for_s=None, slot=None, swapped=None):
        """Charger on/off line (child.mjs): the sim battery rises at the charger rate and the body lies still.
        on needs for_s (seconds to the slot end); the child stops charging by itself after it. slot (the on's slot
        id) and swapped (the server's last completed swap slot, sim_charge) are relayed as is: a fixed sim's child
        completes a swap once, for the slot it charged for (Codex VERIFY-AME2-C5). The bridge measures nothing."""
        self._charge_seq += 1
        if on:
            self.charge_sent = self._charge_seq  # gate stand_up at once, before the child confirms it
            self._send({'t': 'charge', 'on': True, 'for_s': float(for_s), 'slot': slot, 'swapped': swapped,
                        'seq': self._charge_seq})
            return
        self._send({'t': 'charge', 'on': False, 'swapped': swapped, 'seq': self._charge_seq})

    def event(self, kind, value=None):
        """현실 사건 모의 줄 (child.mjs 'event'): BATTERY_DRAIN 배터리를 value % 로 · OVERHEAT 가장 뜨거운 관절을 value °C 로 ·
        FALL 몸을 옆으로 밀어 넘어뜨림. LINK_DROP 은 자식이 아니라 서버 연결의 일 (link.client.Client.drop_link)."""
        self._send({'t': 'event', 'kind': kind, 'value': value})

    def battery_refusal(self):
        """BATTERY_CHARGING / BATTERY_EMPTY from the latest fresh child line, else None (S16 run · posture gate)."""
        flags, sent = self.battery_flags, self.charge_sent
        if sent is not None and (flags is None or flags[3] is None or flags[3] < sent):
            return 'BATTERY_CHARGING'  # charge-on sent, the child has not confirmed it: it would drop a stand_up
        if flags is None or self.now() - flags[2] > STATE_STALE:
            return None  # no fresh state: the state gates already refuse
        return battery_refusal({'battery_empty': flags[0], 'battery_charging': flags[1]})

    async def wait_failure(self):
        error = await self._failure
        raise RuntimeError('MuJoCo bridge failed') from error

    def _map_status(self, raw):
        b = self.map_binding
        if b is None or not isinstance(raw, dict) or raw.get('episode') != b.episode:
            return None
        if not all(finite(raw.get(k)) for k in ('sim_t', 'x', 'y', 'yaw')):
            return None
        return {'schema': 'v2_map_status/1', 'map_frame': 'map', 'epoch': raw['episode'], 'sim_t': raw['sim_t'],
                'world_id': b.world_id, 'floor_id': b.ros_floor_id, 'map_version': b.ros_map_version,
                'run_id': b.run_id, 'map_accepting': True, 'map_error': None, 'pose_map_null_reason': None,
                'pose_map': {'source': 'gt_identity', 'x': raw['x'], 'y': raw['y'], 'yaw': heading_of(raw),
                             'stamp_sim': raw['sim_t']}}

    def _read(self):
        try:
            for line in self.child.stdout:
                if self._closing.is_set():
                    return
                received = self.now()
                if len(line) > MAX_LINE:
                    self.inputs.reject('oversize_line')
                    continue
                text = line.decode('utf-8', errors='replace')
                try:
                    raw = json.loads(text)
                except (ValueError, RecursionError):
                    raw = None
                if self.camera is not None and self.camera.available:  # renderer ready and a body pose to shoot from
                    self.inputs.mailbox.put(camera=received)
                soc = raw.get('battery_soc') if isinstance(raw, dict) else None
                if finite(soc) and 0 <= soc <= 100:
                    minutes = raw.get('battery_minutes_left')
                    self.inputs.mailbox.put(battery=(float(soc), received,
                                                     minutes if type(minutes) is int and minutes >= 0 else None))
                if isinstance(raw, dict):
                    ack = raw.get('charge_ack')
                    self.battery_flags = (raw.get('battery_empty') is True, raw.get('battery_charging') is True, received,
                                          ack if type(ack) is int else None)
                    if raw.get('policy') in POLICIES:
                        seq, failed, wait = raw.get('policy_ack'), raw.get('policy_failed'), raw.get('policy_wait')
                        self.policy_report = (raw['policy'], seq if type(seq) is int else None,
                                              failed if failed in POLICIES else None,
                                              wait if wait in ('loading', 'posture') else None, received)
                pose = attitude(raw)
                if pose is not None:
                    self.inputs.mailbox.put(attitude=(*pose, received))
                height = body_height(raw)
                if height is not None:
                    self.inputs.mailbox.put(body_height=(height, received))
                if isinstance(raw, dict) and type(raw.get('heat_rest')) is bool:  # 고정 시뮬 스스로 식히는 쉼 (child.mjs REST_*)
                    self.inputs.mailbox.put(heat_rest=(raw['heat_rest'], received))
                wxyz = body_quaternion(raw)
                if wxyz is not None:
                    self.inputs.mailbox.put(quaternion=(wxyz, received, datetime.now(timezone.utc).isoformat()))
                    if None not in pose[0]:
                        # D6 imu_hz 보기 전용: 몸 자세 (MuJoCo 몸 사원수의 roll · pitch, 실기 IMU rpy 와 같은 뜻) 가
                        # 실린 자식 줄의 도착. 실기 Feedback.lowstate 의 RATES.tick('imu') 와 같은 셈 (20 Hz 상태 줄)
                        self.rates.tick('imu')
                measured = posture(raw)
                if measured is not None:
                    self.inputs.mailbox.put(posture=(*measured, received), action_sample=child_result(raw))
                if isinstance(raw, dict) and type(raw.get('policy_running')) is bool:
                    # 자식이 잰 정책 걸음 주기. 형 · 범위를 먼저 본다 (큰 정수를 float 로 바꾸면 OverflowError)
                    hz = raw.get('policy_hz')
                    hz = float(hz) if type(hz) in (int, float) and 0 <= hz <= 1000 else None
                    self.inputs.mailbox.put(policy=(raw['policy_running'], received, hz))
                temperature = joint_temperatures(raw)
                if temperature is not None:
                    self.inputs.mailbox.put(temperature=(temperature, received))
                positions = joint_positions(raw)
                if positions is not None:
                    self.inputs.mailbox.put(joints=(positions, received, datetime.now(timezone.utc).isoformat()))
                self.inputs.state(text, received)
                status = self._map_status(raw)
                if status is not None:
                    self.inputs.mailbox.put(map=(status, received))
                if self.state_log is not None and isinstance(raw, dict):
                    self.state_log.write(json.dumps({'mono': received, 'state': raw}) + '\n')
                if not self._first.is_set() and self.inputs.last_state is not None:
                    self._first.set()
            if not self._closing.is_set():
                raise RuntimeError('MuJoCo child closed its state output')
        except BaseException as exc:
            if not self._closing.is_set():
                self._fail(exc)

    def _publish(self):
        try:
            self.sink.flush()  # startup ZERO/STOP before readiness/hello
            deadline = time.monotonic() + FIRST_STATE_TIMEOUT
            while not self._first.is_set():
                if self._closing.is_set():
                    return
                if self.child.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError('MuJoCo child produced no valid state')
                self.sink.flush()
                time.sleep(0.01)
            self._loop.call_soon_threadsafe(self._set_ready)
            while not self._closing.is_set():
                if self.child.poll() is not None:
                    raise RuntimeError('MuJoCo child exited')
                self.inputs.stale()
                self.sink.flush()
                time.sleep(0.01)
        except BaseException as exc:
            if not self._closing.is_set():
                self._fail(exc)

    def close(self):
        self._closing.set()
        if self.inputs is not None:
            self.inputs.mailbox.close()
        try:
            if self.sink is not None:
                self.sink.close()  # final ZERO/STOP to the child before its stdin closes
        finally:
            if self.child is not None:
                try:
                    self.child.stdin.close()  # the child exits on stdin EOF
                except OSError:
                    pass
                try:
                    self.child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.child.kill()
                    self.child.wait(timeout=2)
            for thread in self._threads:
                thread.join(timeout=1.0)
            self.diagnostics.close()
            if self.state_log is not None:
                self.state_log.close()
        if self.sink is not None:
            self.sink.check_health()
