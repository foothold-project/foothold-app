"""Bounded DDS receipt cache; only owning-loop consume() can touch Hub/Core.

DDS has no cryptographic identity. SportModeState has no serial at all. This
requires an operator-confirmed exclusive robot NIC and fresh matching LowState.
Another LowState identity permanently faults this process, including at startup.
"""
from collections import Counter, deque
from copy import deepcopy
import math
import logging
import threading
import time

from foothold_agent.go2_readonly.state import State, attitude, integer, number
from foothold_agent.link.metrics import RATES
from foothold_agent.safety.core import SCHEMA
from .remote import FACTORY_GAIT_STATES, FACTORY_POSE_STATES, RemoteActivity, REMOTE_MOTION_STATES
from .sink import FEEDBACK_MAX_AGE_S

STILL_VZ_MAX_M_S = .06  # ponytail: 실측 정지 분포 보고 조정 (현장 승인).
# 몸 정지 (lowstate): 한 표본이 아니라 최근 STILL_WINDOW_S 평균으로 본다. 12/03 21:14 Go2 X 가 엎드려 가만히 있는데
# 한 표본 문턱 (gyro .05 · dq .10) 이 23 초에 40 번 넘나들었다 (GO2_STOP_CONFIRM confirmed/body_moving 반복).
# 평균 문턱은 그대로 두고, 한 표본이라도 STILL_*_HARD 를 넘으면 곧바로 움직임이다. 정지 확인은 다시 STILL_HOLD_S
# 동안 기준 안이어야 선다 (움직임은 즉시 거둠).
STILL_WINDOW_S = .04
STILL_GYRO_MAX = .05
STILL_DQ_MAX = .10
STILL_GYRO_HARD = .25
BODY_STILL_GYRO_MAX = .10   # 앉음 · 엎드림 정지: 몸통 각속도 (rad/s) 한 표본 문턱 (12/06)
STILL_DQ_HARD = .50
STILL_HOLD_S = .3
# 서 있는 순정 자세 (100 등) 의 균형 흔들림: 관절 평균 속도 문턱만 넓힌 「멈춤」 (자이로 평균 · 한 표본 HARD 문턱은 같음).
# 12/09 00:33 실기 Go2 X STANDING 100, vx · vy 1e-8 에서 관절 하나 0.10~0.14 rad/s 로 body_moving → body_settling 이 되풀이돼 정지 잠금이 풀리지 않았다.
STAND_SWAY_DQ_MAX = .20
# 앉음 · 엎드림 정지 유지는 「최근 STILL_HOLD_S (0.3 s) 창 안의 Sport 표본이 모두 정지」 다 (12/06 08:10 지시 · Codex CTLMATRIX4).
# 움직이는 표본 하나는 처음부터 다시 세고, 수신 공백은 창 (0.3 s) 을 넘을 때만 다시 센다 (그 사이 못 본 움직임이 있을 수 있음).
# 199/201 ms 교대 · 201 · 250 ms 고정도 0.3 s 가 지나면 확인된다 (0.2 s 공백 문턱은 그 간격에서 유지를 끝없이 다시 시작했다).
# 1 µs 여유는 수신 시각 뺄셈의 부동소수만 흡수 (Codex CTLMATRIX3 0.200000000000045). 실기 Sport 는 평균 280 Hz · 공백 분포 미측정.
SPORT_HOLD_GAP_S = STILL_HOLD_S + 1e-6
RESTING_STATES = ('SITTING', 'LYING')
LYING_HEIGHT_MAX_M = .15  # Go2 X idle (mode 0) can also mean lying down.
# Seated Go2 X (stock remote sit, real robot 2026-11-30): sport mode 0, height
# .33 m, pitch -.88 rad, rear calf -2.81 rad. Stand calf is about -1.3 rad and
# the stand-down (lying) target -2.65 rad, so -2.3 rad separates folded rear
# legs from any stance. Level standing/walking pitch stays near 0; 20 degrees
# (.35 rad) is far from both that and the measured 50 degree sit.
SIT_PITCH_MIN_RAD = .35
REAR_CALF_FOLDED_MAX_RAD = -2.3
REAR_CALVES = (8, 11)  # SDK motor order FR, FL, RR, RL x (hip, thigh, calf)


def legs_upright(low):
    """Measured joints exist and neither rear calf is folded; else never walkable."""
    q = low.get('q')
    return q is not None and all(q[i] > REAR_CALF_FOLDED_MAX_RAD for i in REAR_CALVES)


def seated(low):
    """Both rear legs folded and the body pitched like a sit (either sign)."""
    q, pitch = low.get('q'), low['attitude']['pitch']
    return (q is not None and pitch is not None and abs(pitch) >= SIT_PITCH_MIN_RAD
            and all(q[i] <= REAR_CALF_FOLDED_MAX_RAD for i in REAR_CALVES))


def vector(value, length):
    if not isinstance(value, (list, tuple)) or len(value) != length or not all(number(x) for x in value):
        return None
    return tuple(float(x) for x in value)



def lowstate_version(message):
    """LowState version[2] (uint32 둘) → 'lowstate 판 a.b'. 둘 다 0 이거나 꼴이 틀리면 None (뜻은 실기에서 아직 대조 안 함)."""
    v = getattr(message, 'version', None)
    if not isinstance(v, (tuple, list)) or len(v) != 2 or not all(integer(x, 0xFFFFFFFF) for x in v) or not any(v):
        return None
    return f'lowstate {v[0]}.{v[1]}'

# START 에서 낡은 순정 몸 속도가 움직임이었을 때 멈춤 판정을 미루는 시간 (그 뒤는 START 의 LowState 기준)
START_SPORT_MOVING_S = 1.
# 같은 주제 수신 간격이 이보다 길면 공백으로 본다 (신선도 한도 .20 s 보다 짧게: 한도 직전에 돌아온 공백도 잡음)
RECEIPT_GAP_S = .15


class Feedback:
    def __init__(self, serial, *, now=time.monotonic, wall=time.time, accept_error_codes=()):
        self.serial, self.now = serial, now
        self._gesture_held = False   # 앱 몸짓을 순정 동작 상태값에서 본 뒤 걸음 상태로 돌아오기 전 (_gesture_upright)
        self.accept_error_codes = frozenset(accept_error_codes)
        if any(type(x) is not int or not 0<=x<=0xFFFFFFFF for x in self.accept_error_codes):
            raise ValueError('explicit uint32 state list required')
        self.remote = RemoteActivity.configured(now)
        self.state = State(now=now, wall=wall)
        self._lock = threading.Lock()
        self._low = self._sport = None
        self._gap_end = None   # 마지막 수신 공백이 끝난 시각 (_note_gap)
        self.firmware = None  # LowState version[2] (같은 기체 표본만 · hello 펌웨어 판 · 12/05)
        self._sequence = 0
        self._consumed = -1
        self.stop_confirm = None   # 마지막 정지 확인 계산 (DriveSession 이 stop_ref 와 함께 기록 · 보고)
        self._consumed_low = None
        self._last_ready = False
        self._drops = Counter()
        self.lock_evidence = {'accepted_errors': self.accept_error_codes}
        self._consumed_failure = 'unchecked'
        self._fault = False
        self.sink = None
        self._journal_posture_value = None
        self._still_samples = deque()   # (received, gyro, dq) 최근 STILL_WINDOW_S
        self._still_since = None        # 마지막 움직임 뒤 처음 기준 안이 된 시각
        self._body_since = None         # 몸통 각속도가 BODY_STILL_GYRO_MAX 안으로 처음 든 시각 (앉음 · 엎드림 정지)
        self._sport_quiet_since = None  # SportModeState 몸 속도 (vx · vy · vz · yaw) 가 정지 문턱 안으로 처음 든 표본 시각
        self._settling = False          # 움직임을 본 뒤 아직 STILL_HOLD_S 를 채우지 못함
        self._sway_since = None         # 서 있는 흔들림 기준 (STAND_SWAY_DQ_MAX) 안으로 처음 든 lowstate 시각

    def attach_journal(self, evidence):
        with self._lock:
            evidence.update(self.lock_evidence)
            self.lock_evidence = evidence

    @property
    def sink(self):
        return self._sink

    @sink.setter
    def sink(self, value):
        self._sink = value
        if value is not None:
            value.remote = self.remote
            value.stop_feedback = lambda: self.stop_snapshot(value)
            value.stop_feedback_reason = self.stop_failure_reason
            value.latest_sport_sequence = self.latest_sport_sequence
            value.feedback_gap_end = self.gap_end

    def stop_failure_reason(self):
        """Fixed diagnostic vocabulary; never include a robot identity."""
        with self._lock:
            return '기체' if self._fault else '만료'

    def latest_sport_sequence(self):
        """Last accepted SportModeState, even when LowState has aged out."""
        with self._lock:
            return self._sequence

    def stop_snapshot(self, sink):
        """Identity-bound measurements for STOP RPC timeout handling only.

        Never acknowledges Core or unlocks it; both DDS receipts must belong to
        the same sink generation and remain within the existing freshness gate.
        """
        sample = self.sample()
        if sample is None or self.sink is not sink:
            return None
        low, sport = sample
        if low['generation'] != sport['generation']:
            return None
        return dict(generation=sport['generation'],
                    received_at=min(low['received'], sport['received']),
                    stationary=self._posture(sample)['still'])

    @property
    def fault(self):
        with self._lock:
            return self._fault

    def lowstate(self, message):
        received = self.now()  # callback entry, BEFORE parsing or any lock wait
        sink = self.sink
        generation = None if sink is None else sink.generation  # nonblocking epoch snapshot
        sn, tick = getattr(message, 'sn', None), getattr(message, 'tick', None)
        if not isinstance(sn, (tuple, list)) or len(sn) != 2 or not all(integer(x, 0xFFFFFFFF) for x in sn):
            with self._lock:
                self._drops['low_serial_invalid'] += 1
            return
        serial = f'{sn[0]}-{sn[1]}'
        with self._lock:
            # Identity conflict is permanent evidence, even if motion evidence
            # aged out or crossed STOP while this callback waited for the lock.
            if serial != self.serial:
                self.lock_evidence['feedback_fault'] = True
                self._drops['low_identity_conflict'] += 1
                self._fault = True
                return
            if (not 0 <= self.now()-received <= FEEDBACK_MAX_AGE_S or self.sink is not sink
                    or (sink is not None and sink.generation != generation)):
                reason = ('low_generation_changed' if self.sink is not sink or
                          (sink is not None and sink.generation != generation) else 'low_callback_age')
                self._drops[reason] += 1
                return
            if not integer(tick, 0xFFFFFFFF):
                self._drops['low_tick_invalid'] += 1
                return
            if self._low is not None:
                previous = self._low['tick']
                if tick <= previous and not (previous > 0xF0000000 and tick < 0x0FFFFFFF):
                    self._drops['low_tick_replay'] += 1
                    return
            self.firmware = lowstate_version(message) or self.firmware
            gyro = vector(getattr(getattr(message, 'imu_state', None), 'gyroscope', None), 3)
            motors = getattr(message, 'motor_state', None)
            dq = (vector([getattr(m, 'dq', None) for m in motors[:12]], 12)
                  if isinstance(motors, (tuple, list)) and len(motors) >= 12 else None)
            q = (vector([getattr(m, 'q', None) for m in motors[:12]], 12)
                 if isinstance(motors, (tuple, list)) and len(motors) >= 12 else None)
            still, held, moving_axis, sway, sway_held = self._still(received, gyro, dq)
            body_quiet, body_held = self._body_quiet(received, gyro, dq)
            self._note_gap(self._low, received)
            self._low = dict(tick=tick, received=received, generation=generation, attitude=attitude(message),
                             gyro=gyro, dq=dq, q=q, still=still, still_held=held, moving_axis=moving_axis,
                             body_quiet=body_quiet, body_held=body_held, sway=sway, sway_held=sway_held)
            confirm = self.stop_confirm or {}
            if (not still and confirm.get('confirmed') and not (confirm.get('rest') and body_quiet)
                    and not (confirm.get('sway') and sway)):
                # 움직임 표본을 받은 그 순간 확인을 거둔다 (새 SportModeState 를 기다리지 않음 · Codex 21:38 반려).
                # DriveSession._state 는 이 값으로 stop_ref 를 0 으로 돌린다. 다시 서는 것은 consume 의 새 표본 계산만.
                self.stop_confirm = dict(self.stop_confirm, confirmed=False, reason='body_moving', still=False,
                                         moving_axis=moving_axis)
            self.lock_evidence['low'] = self._low
            RATES.tick('imu')  # D6 보기 전용
            if not self._fault:
                self.remote.observe(getattr(message, 'wireless_remote', None), received)
            self.state.lowstate(message)

    def _body_quiet(self, received, gyro, dq):
        """(몸통 각속도 세 축이 BODY_STILL_GYRO_MAX 안이고 관절 한 표본이 STILL_DQ_HARD 아래, 그 상태가 STILL_HOLD_S
        이어짐). 잠금 안에서 부른다. 앉음 · 엎드림의 정지 확인용 (12/06 Codex 막음 1: 관절 떨림 0.155 rad/s 로 확인이
        끝나지 않던 것). 떨림 (평균 문턱 STILL_DQ_MAX 언저리) 은 보지 않고, 다리를 실제로 움직이는 큰 관절 속도는 본다."""
        if (gyro is None or dq is None or any(abs(g) > BODY_STILL_GYRO_MAX for g in gyro)
                or any(abs(x) > STILL_DQ_HARD for x in dq)):
            self._body_since = None
            return False, False
        if self._body_since is None:
            self._body_since = received
        return True, received - self._body_since >= STILL_HOLD_S

    @staticmethod
    def _rest_still(posture, low):
        """앉음 · 엎드림이고 몸통이 멈춰 STILL_HOLD_S 유지: 관절 떨림이 있어도 정지 확인의 「정지」 로 본다.
        서 있는 몸은 지금처럼 관절까지 포함한 _still 만 쓴다."""
        return bool(posture['state'] in RESTING_STATES and posture['body_still'] and low.get('body_held')
                    and posture.get('body_held', True))

    @staticmethod
    def _stand_sway(posture, low):
        """서 있는 순정 자세의 균형 흔들림을 멈춤으로: lowstate 가 STAND_SWAY_DQ_MAX 기준 안으로 STILL_HOLD_S 유지 ·
        Sport 몸 속도 · 회전 0 이 STILL_HOLD_S 유지 (body_held). 걷기 (몸 속도) · 다리 큰 속도는 여기서 거짓."""
        return bool(posture['state'] == 'STANDING' and posture.get('body_held') and low.get('sway')
                    and low.get('sway_held'))

    def _still(self, received, gyro, dq):
        """(정지, 정지 유지, 가장 크게 넘은 축 'name=평균/표본' 또는 None, 서 있는 흔들림 안, 그 유지 STILL_HOLD_S).
        잠금 안에서 부른다."""
        window = self._still_samples
        if gyro is None or dq is None:
            window.clear()
            self._still_since = self._sway_since = None
            self._settling = True
            return False, False, 'missing', False, False
        window.append((received, gyro, dq))
        while received - window[0][0] > STILL_WINDOW_S:
            window.popleft()
        n = len(window)
        checks = [(f'gyro_{a}', sum(s[1][i] for s in window)/n, gyro[i], STILL_GYRO_MAX, STILL_GYRO_HARD)
                  for i, a in enumerate('xyz')]
        checks += [(f'joint_{i}', sum(s[2][i] for s in window)/n, dq[i], STILL_DQ_MAX, STILL_DQ_HARD)
                   for i in range(12)]
        over = [(max(abs(mean)/limit, abs(raw)/hard), name, mean, raw) for name, mean, raw, limit, hard in checks
                if abs(mean) > limit or abs(raw) > hard]
        sway = not any(abs(mean) > (STAND_SWAY_DQ_MAX if name.startswith('joint_') else limit) or abs(raw) > hard
                       for name, mean, raw, limit, hard in checks)
        if not sway:
            self._sway_since = None
        elif self._sway_since is None:
            self._sway_since = received
        sway_held = sway and received - self._sway_since >= STILL_HOLD_S
        if over:
            _, name, mean, raw = max(over)
            self._still_since = None
            self._settling = True
            return False, False, f'{name}={mean:.3f}/{raw:.3f}', sway, sway_held
        if self._settling:   # 움직임 뒤: STILL_HOLD_S 동안 기준 안이어야 정지 확인
            if self._still_since is None:
                self._still_since = received
            if received - self._still_since < STILL_HOLD_S:
                return True, False, None, sway, sway_held
            self._settling = False
        return True, True, None, sway, sway_held

    def sportmodestate(self, message):
        received = self.now()  # preserve receipt through cache-lock contention
        sink = self.sink
        generation = None if sink is None else sink.generation
        stamp = getattr(message, 'stamp', None)
        sec, nsec = getattr(stamp, 'sec', None), getattr(stamp, 'nanosec', None)
        if not integer(sec, 0x7FFFFFFF) or not integer(nsec, 999999999):
            with self._lock:
                self._drops['sport_stamp_invalid'] += 1
            return
        marker = sec*1000000000+nsec
        velocity = vector(getattr(message, 'velocity', None), 3)
        yaw = getattr(message, 'yaw_speed', None)
        mode, error = getattr(message, 'mode', None), getattr(message, 'error_code', None)
        progress, height = getattr(message, 'progress', None), getattr(message, 'body_height', None)
        with self._lock:
            now = self.now()
            if (not 0 <= now-received <= FEEDBACK_MAX_AGE_S or self.sink is not sink
                    or (sink is not None and sink.generation != generation) or
                    self._fault or self._low is None or
                    not 0 <= now-self._low['received'] <= FEEDBACK_MAX_AGE_S or marker <= 0 or
                    (self._sport is not None and marker <= self._sport['marker'])):
                if not 0 <= now-received <= FEEDBACK_MAX_AGE_S:
                    reason = 'sport_callback_age'
                elif self.sink is not sink or (sink is not None and sink.generation != generation):
                    reason = 'sport_generation_changed'
                elif self._fault:
                    reason = 'sport_identity_conflict'
                elif self._low is None:
                    reason = 'sport_low_missing'
                elif not 0 <= now-self._low['received'] <= FEEDBACK_MAX_AGE_S:
                    reason = 'sport_low_stale'
                else:
                    reason = 'sport_stamp_zero' if marker <= 0 else 'sport_stamp_replay'
                self._drops[reason] += 1
                return
            if velocity is None or not number(yaw) or not integer(mode, 255) or not integer(error, 0xFFFFFFFF):
                self._drops['sport_invalid_fields'] += 1
                return
            # 12/06 07:08 Codex CTLMATRIX2: 정지 유지 시작은 받은 표본마다 센다 (소비 틱 사이에 덮인 회전 표본 ·
            # 수신 공백 SPORT_HOLD_GAP_S 초과도 유지를 처음부터). _posture 가 부를 때만 세면 놓친다.
            quiet = (all(abs(x) <= .02 for x in velocity[:2]) and abs(velocity[2]) <= STILL_VZ_MAX_M_S
                     and abs(float(yaw)) <= .03)
            previous = self._sport
            if not quiet:
                self._sport_quiet_since = None
            elif (self._sport_quiet_since is None or previous is None
                    or not 0 <= received-previous['received'] <= SPORT_HOLD_GAP_S):
                self._sport_quiet_since = received
            self._note_gap(previous, received)
            self._sequence += 1
            self._sport = dict(marker=marker, received=received, sequence=self._sequence,
                               generation=generation, velocity=velocity, yaw=float(yaw),
                               mode=mode, error=error, progress=progress, height=height)
            self.lock_evidence['sport'] = self._sport
            self.state.sportmodestate(message)

    def take_drops(self):
        with self._lock:
            drops, self._drops = self._drops, Counter()
        return drops

    @staticmethod
    def _sample_failures(stamp, low, sport, fault):
        fields = ['identity_conflict'] if fault else []
        for topic, sample in (('low', low), ('sport', sport)):
            if sample is None:
                fields.append(topic + '_missing')
            elif not 0 <= stamp-sample['received'] <= FEEDBACK_MAX_AGE_S:
                fields.append(topic + '_stale')
        return fields

    @staticmethod
    def _posture_failures(sport, tilt, error_ok, low):
        return [name for name, valid in (
            ('mode', sport['mode'] in (0, 1, 3)), ('error', error_ok),
            ('progress', number(sport['progress']) and sport['progress'] == 0),
            ('height', number(sport['height'], .20, .50)),
            ('tilt', tilt is not None and tilt < math.pi/3),
            ('legs', legs_upright(low))) if not valid]

    @classmethod
    def journal_readiness(cls, stamp, evidence):
        low, sport = evidence.get('low'), evidence.get('sport')
        fields = cls._sample_failures(stamp, low, sport, evidence.get('feedback_fault'))
        if not fields:
            angles = low['attitude'].values()
            tilt = None if None in angles else max(abs(x) for x in angles)
            error_ok = (sport['error'] == 0 or sport['error'] in FACTORY_GAIT_STATES or
                        (evidence.get('server_source') and sport['error'] in evidence['accepted_errors']))
            fields = cls._posture_failures(sport, tilt, error_ok, low)
            if sport['error'] in REMOTE_MOTION_STATES or sport['error'] in FACTORY_POSE_STATES:
                fields = [field for field in fields if field == 'tilt']
        return ','.join(fields) or 'none'

    def sample(self, *, record_failure=False):
        with self._lock:
            return self._sample_locked(record_failure)

    def _sample_locked(self, record_failure=False):
        # Caller owns the cache lock.
        now = self.now()
        if (self._fault or self._low is None or self._sport is None or
                any(not 0 <= now-s['received'] <= FEEDBACK_MAX_AGE_S for s in (self._low, self._sport))):
            if record_failure:
                self.lock_evidence['feedback_failed'] = ','.join(
                    self._sample_failures(now, self._low, self._sport, self._fault))
            return None
        return deepcopy((self._low, self._sport))

    def telemetry(self):
        """Measured display cache; reporting freshness is separate from motion."""
        with self._lock:
            low = deepcopy(self._low)
            sport = deepcopy(self._sport)
            fault = self._fault
        self._journal_posture(sport)
        snapshot = self.state.snapshot()
        # The read-only display cache stamps when it is updated. Preserve the
        # actual DDS callback-entry receipts for phone/relay freshness instead.
        now = self.now()
        for topic, sample in (('lowstate', low), ('sportmodestate', sport)):
            source = snapshot['sources'][topic]
            age = None if sample is None else now-sample['received']
            source['age_s'] = None if age is None else max(0., age)
            source['fresh'] = source['fresh'] and age is not None and age >= 0
        snapshot['speed_sample'] = (None if sport is None or fault else dict(
            speed=math.hypot(*sport['velocity'][:2]), received=sport['received']))
        if fault:
            # Do not publish the previous robot's healthy battery on an ID conflict.
            for source in snapshot['sources'].values():
                source['fresh'] = False
        error = snapshot.get('error_code')
        if type(error) is int:
            accepted = error != 0 and self.error_allowed(error)
            snapshot['status_code'] = dict(raw=error,
                level='ACCEPTED' if accepted else 'ERROR' if error else 'OK',
                reason=('REMOTE_MOTION_STATE' if error in REMOTE_MOTION_STATES else
                        None if error in FACTORY_GAIT_STATES else
                        'EXPLICIT_SERVER_ALLOWLIST') if accepted else None)
        return snapshot

    def _journal_posture(self, sport):
        if sport is None:
            return
        height = float(sport['height']) if number(sport['height']) else -1.
        value = (sport['mode'], sport['error'])
        if value != self._journal_posture_value:
            self._journal_posture_value = value
            # Numeric diagnostics only: no identity, address, token or SDK text.
            # Called on the reporting loop, outside the DDS/cache lock.
            logging.getLogger(__name__).warning(
                'GO2_POSTURE 리모컨 상태값 mode=%d motion_state=%d height_m=%.2f'
                if sport['error'] in REMOTE_MOTION_STATES else
                'GO2_POSTURE mode=%d motion_state=%d height_m=%.2f', *value, height)

    def error_allowed(self, error):
        """Measured remote states are healthy observations, never walk permission."""
        return (error == 0 or error in REMOTE_MOTION_STATES or error in FACTORY_GAIT_STATES or
                (error in self.accept_error_codes and getattr(self.sink, 'source', None) == 'server'))

    def _note_gap(self, previous, received):
        # Caller owns the cache lock. 수신 간격이 RECEIPT_GAP_S 를 넘었으면 이 수신 시각을 공백 끝으로 남긴다: 감시 틱이
        # 공백을 한 번도 못 봐도 (틱 사이에 시작 · 끝) sink 가 그 앞에 받은 입력을 새 입력으로 치지 않는다 (Codex 12/08 20:35).
        if previous is not None and received - previous['received'] > RECEIPT_GAP_S:
            self._gap_end = received if self._gap_end is None else max(self._gap_end, received)

    def gap_end(self):
        """마지막 수신 공백 (RECEIPT_GAP_S 초과) 이 끝난 수신 시각 · 없으면 None. sink 가 자기 잠금 안에서 부르므로
        캐시 잠금을 잡지 않는다 (한 속성 읽기 · 잠금 순서 뒤집힘 없음)."""
        return self._gap_end

    def last_receipt(self):
        """두 피드백 표본 중 오래된 쪽의 수신 시각 (self.now 시계) · 하나라도 받은 적 없으면 None. 공백 시작 시각 (runtime)."""
        with self._lock:
            if self._low is None or self._sport is None:
                return None
            return min(self._low['received'], self._sport['received'])

    def healthy(self, sample=None):
        """Fresh remote operations are healthy feedback, not walking readiness.
        sample 을 주면 그 표본으로만 판정한다 (한 틱 안에서 공백 판정과 같은 표본을 쓰려고)."""
        sample = self.sample() if sample is None else sample
        if sample is None:
            return False
        low, sport = sample
        self._note_gesture(sport)
        angles = low['attitude'].values()
        tilt = None if None in angles else max(abs(x) for x in angles)
        # DDS can advance between consume() and this check. Inspect that fresh
        # sample instead of treating an unconsumed sequence as a receipt loss.
        failures = self._posture_failures(sport, tilt, self.error_allowed(sport['error']), low)
        if sport['error'] in REMOTE_MOTION_STATES or sport['error'] in FACTORY_POSE_STATES:
            # 리모컨 · 순정 자세 동작 중 값: 자세 (높이 · 다리 접힘) 는 건강 판정에 넣지 않는다 (기울기만 · remote.py)
            failures = [field for field in failures if field == 'tilt']
            if self._gesture_upright(sport):
                failures = []
        return not failures

    def _gesture_upright(self, sport):
        """앱이 보낸 순정 몸짓 (하트 · 인사) 이 도는 중이고 순정 동작 상태값 (FACTORY_POSE_STATES) 이면 몸을 세운 기울기를 넘어짐으로
        보지 않는다. 12/09 00:3x 실기 Go2 X: 하트 · 인사 직후 기울기 60° 이상으로 healthy 가 거짓 → GO2_LOCK feedback_lost STOP
        (low_rx_ms 2.5, 수신 지연 아님) 으로 동작이 취소되고 앱은 fallen=true · 1006. 표본 없음 · 낡음 (진짜 끊김) 은 그대로 잠근다."""
        return bool(sport['error'] in FACTORY_POSE_STATES and (self._gesture_held or self._gesture_now()))

    def _gesture_now(self):
        running = getattr(self.sink, 'gesture_running', None)
        return running is not None and running()

    def _note_gesture(self, sport):
        """앱 몸짓이 도는 중 순정 동작 상태값을 보면 걸음 상태 (100 등 FACTORY_POSE_STATES 밖) 로 돌아올 때까지 몸짓으로 본다.
        12/09 22:49 실기 하트: 1006 · 1013 동안 동작 일감이 먼저 닫혀 (몸통 멈춤 측정 정지 등) gesture_running 이 거짓이 되자
        기울기로 feedback_lost 정지 · 몸짓 중 정지 (22:1x 악수는 넘어짐). 순정 순서 1006 → 1013 → 100."""
        if sport['error'] not in FACTORY_POSE_STATES:
            self._gesture_held = False
        elif not self._gesture_held and self._gesture_now():
            self._gesture_held = True

    def _start_sample(self, *, with_gap=False):
        """START + 실행기 길: (LowState, 실행기 상태) 둘 다 신선할 때만. 순정 SportModeState 는 START 중 쓰지 않는다.
        실행기 상태는 실행기가 앱 묶음에 돌려준 응답 (runner_link · 0.2 초 안). 없으면 None (닫힌 쪽).
        with_gap: (표본, 같은 잠금에서 읽은 마지막 공백 끝)."""
        sink = self.sink
        runner = getattr(sink, 'runner', None)
        if runner is None:
            return (None, self.gap_end()) if with_gap else None
        status = runner.status()
        with self._lock:
            low = self._low
            value = (None if (status is None or self._fault or low is None
                              or not 0 <= self.now()-low['received'] <= FEEDBACK_MAX_AGE_S)
                     else (deepcopy(low), status))
            return (value, self._gap_end) if with_gap else value

    def activation_ready(self):
        """출력 켜기 (현장 승인 activation) 에 쓸 신선한 같은 기체 표본. 순정은 sample() (LowState + SportModeState) 그대로,
        START 표시 파일이 있으면 신선한 LowState 만으로 (Go2 X 12/06 19:46 에이전트 재시작: START 중 sport 0 이라 activation_pending
        이 76 초 넘게 안 풀려 앱 STOP 이 로봇에 닿지 않았다). 실행기 연결은 출력을 켠 뒤에 생기므로 여기서는 보지 않는다."""
        if self.sample() is not None:
            return True
        from .sink import start_active
        if not start_active():
            return False
        with self._lock:
            low = self._low
            return not self._fault and low is not None and 0 <= self.now()-low['received'] <= FEEDBACK_MAX_AGE_S

    def confirm_fresh(self):
        """정지 확인을 보고할 만큼 신선한 표본이 있다. 순정은 (LowState, SportModeState) 둘 다, START 는 (LowState, 실행기 상태):
        START 중에는 순정 SportModeState 가 오지 않는다 (Go2 X 12/06 19:27 ~ sport 0 · lowstate 30 초 14,952 건). 예전에는 START 에서도
        sample() 을 봐 정지 확인이 늘 sample_old 로 꺾여 stop_ref 0 · 「조종 시작」 풀기가 거절됐다."""
        if self._start_mode():
            return self._start_sample() is not None
        return self.sample() is not None

    def low_moving(self):
        """신선한 LowState (자이로 · 관절 속도) 가 몸 움직임을 보이면 참, 멈춤이면 거짓, 표본 없음 · 낡음이면 None.
        START 에서 앱 자세 키를 실행기로 넘기기 전의 에이전트 관문 (Codex 12/06 16:39 막음 2)."""
        from .sink import start_active
        start = start_active()
        with self._lock:
            low = self._low
            if self._fault or low is None or not 0 <= self.now()-low['received'] <= FEEDBACK_MAX_AGE_S:
                return None
            if not low['still'] or not low.get('still_held', True):
                return True   # 정지 유지가 비어도 움직임 (Codex 12/06 17:3x 막음 2)
            # 몸 속도 추정 (신선한 SportModeState 몸 속도) 이 남으면 움직임. 순정 정지 기준 0.02 m/s · 회전 0.03 rad/s.
            # 순정에서 선속도 확인 자료가 없거나 낡으면 None (관문에서 MOVING 과 같게). START 중에는 순정 SportModeState 가
            # 오지 않으니 (Go2 X 12/06 19:27 ~ sport 0) 신선한 LowState 정지 · 정지 유지만으로 멈춤이다 (START 잠금 가지와
            # 같은 기준 · Codex 12/06 8 차 합침 막음: 잠금 중 엎드리기 · 앉기 RUNNER_SENT · 속도 0 표시). 신선한 몸 속도가 오면 그 값도 본다.
            # 다만 1 초 안의 마지막 몸 속도가 움직임이었으면 낡았어도 멈춤 증거가 아니다 (Codex 12/06 17:3x 막음 2 · sport_stale).
            sport = self._sport
            age = self.now()-sport.get('received', float('-inf')) if sport is not None else float('inf')
            moving = sport is not None and bool(
                any(abs(x) > .02 for x in sport['velocity'][:2]) or abs(sport.get('yaw') or 0.) > .03)
            if 0 <= age <= FEEDBACK_MAX_AGE_S:
                return moving
            if not start or (moving and 0 <= age <= START_SPORT_MOVING_S):
                return None
            return False

    def _start_mode(self):
        from .sink import start_active
        return getattr(self.sink, 'runner', None) is not None and start_active()

    def _start_posture(self, sample):
        result = dict(state='UNKNOWN', mode=None, still=False, body_still=False, sequence=-1, sitting_settled=False,
                      standing_locked=False, walkable=False, motion_state=None, height=None)
        if sample is None:
            return result
        low, status = sample
        angles = low['attitude']
        tilt = None if any(x is None for x in angles.values()) else max(abs(x) for x in angles.values())
        upright = tilt is not None and tilt < math.pi/3
        phase = status['phase']
        with self._lock:
            result['sequence'] = self._sequence
        result['still'] = low['still']
        result['body_still'] = bool(low.get('body_quiet'))
        # 실행기 phase 가 자세의 근거: policy = 서서 걷기 가능 · damping = 엎드려 힘 뺌 · 그 밖은 바뀌는 중
        result['state'] = ('STANDING' if phase == 'policy' and upright else
                           'LYING' if phase == 'damping' else 'TRANSITIONING')
        if self._rest_still(result, low):
            result['still'] = True
        result['walkable'] = phase == 'policy' and upright
        return result

    def _start_consume(self, hub):
        sample = self._start_sample()
        if sample is None:
            self.lock_evidence['feedback_failed'] = 'start_runner_or_low_stale'
            return False
        low, status = sample
        if low['tick'] == self._consumed_low:
            return self._last_ready   # 같은 LowState 로는 Core 시각을 새로 하지 않는다
        self._consumed_low = low['tick']
        posture = self._start_posture(sample)
        ready = posture['walkable']
        rest = self._rest_still(posture, low)
        still = low['still'] or rest
        self._consumed_failure = 'none' if ready else 'start_phase_' + status['phase']
        self.lock_evidence['feedback_failed'] = self._consumed_failure
        generation, latched = self.sink.feedback_context()
        with self._lock:
            self._sequence += 1
            sequence = self._sequence
        block = self._stop_block()
        same = low['generation'] == generation
        held = (low['still'] and low.get('still_held', True)) or rest
        confirmed = (block is None and held and same and self.sink.confirm_stopped(
            generation=generation, sequence=sequence, received_at=low['received'], stationary=True))
        self._note_stop_confirm(latched, confirmed, block, still, same, posture['state'],
                                'start_' + str(status['phase']), None, None, None, held, low.get('moving_axis'), rest)
        self._last_ready = ready
        angles = low['attitude']
        tilt = None if any(x is None for x in angles.values()) else max(abs(x) for x in angles.values())
        checks = [(axis, value, .05, 'rad/s') for axis, value in zip(('gyro_x', 'gyro_y', 'gyro_z'), low['gyro'] or ())]
        if not rest:   # 앉음 · 엎드림 정지면 관절 떨림은 정지를 막는 축이 아니다
            checks += [(f'joint_{i}', value, .10, 'rad/s') for i, value in enumerate(low['dq'] or ())]
        violations = [dict(axis=axis, value=value, limit=limit, unit=unit)
                      for axis, value, limit, unit in checks if abs(value) > limit]
        hub.on_robot_state(dict(schema=SCHEMA, episode=0, sim_t=None,
            still_violations=violations,
            stop_requested=bool(latched and confirmed), reset_in_progress=False, policy_running=ready,
            body_still=still, fallen=None if tilt is None else tilt >= math.pi/3,
            tilt_deg=None if tilt is None else math.degrees(tilt), z=None, vx=None, vy=None, wz=None))
        return ready

    def _stop_block(self):
        check = getattr(self.sink, 'stop_confirm_block', None)
        return check() if check is not None else None

    def _note_stop_confirm(self, latched, confirmed, block, still, same, posture, motion_state, vx, vy, wz,
                           held=True, moving_axis=None, rest=False, sway=False):
        # body_settling: 움직임 뒤 STILL_HOLD_S 를 아직 못 채움. moving_axis 는 기록용 (lowstate 쪽이 넘었을 때만)
        reason = ('none' if confirmed else block or ('body_moving' if not still else
                  'body_settling' if not held else 'generation' if not same else 'sample_old'))
        self.stop_confirm = dict(confirmed=bool(confirmed), reason=reason, posture=posture,
                                 motion_state=motion_state, still=bool(still), remote=block == 'remote_active',
                                 vx=vx, vy=vy, wz=wz, moving_axis=moving_axis, rest=bool(rest), sway=bool(sway))

    def stop_confirmed_now(self):
        """풀기 관문용 지금 정지 확인: 마지막 계산이 확인이고 그 뒤 받은 lowstate 도 정지 · 유지 (0.3 s) 상태.
        Core 의 이전 stop_requested 가 아직 참이어도 그 사이 움직임 표본이 왔으면 거짓 (Codex 21:44 반려)."""
        confirm, low = self.stop_confirm or {}, self._low
        if not confirm.get('confirmed') or low is None:
            return False
        if not self._start_mode():   # 순정 앉음 · 엎드림: 지금 Sport 몸 속도 · 회전도 0.3 s 이어진 정지 (관절 갈래도 · Codex CTLMATRIX2)
            posture = self._posture(self.sample())
            if ((confirm.get('posture') in RESTING_STATES or posture['state'] in RESTING_STATES)
                    and not posture.get('body_held')):
                return False
        done = getattr(self.sink, 'finished_action_hold', None)
        if done is not None and done() and not self._start_mode():
            posture = self._posture(self.sample())
            if posture['state'] == 'STANDING' and posture.get('settled'):
                return True   # 끝난 동작의 정지 묶음: 서 있는 몸통 정지 유지 (Codex ROBOT3 · 관절 떨림)
        if confirm.get('rest'):   # 앉음 · 엎드림 확인: 그 뒤 표본도 몸통 정지 유지여야 (관절 떨림은 보지 않음)
            return bool((low['still'] and low.get('still_held', True)) or (low.get('body_quiet') and low.get('body_held')))
        if confirm.get('sway'):   # 서 있는 흔들림 확인: 그 뒤 표본도 흔들림 기준 안 · 유지 (Sport 몸 속도는 다음 consume 이 본다)
            return bool((low['still'] and low.get('still_held', True)) or (low.get('sway') and low.get('sway_held')))
        return bool(low['still'] and low.get('still_held', True))

    def posture_snapshot(self):
        """Fresh identity-bound posture, never inferred from an RPC return code.

        Unitree unitree_ros2 README Sportmode state: 5 lieDown, 8
        recoveryStand, 0 idle/default stand, 1 balanceStand, 3 locomotion.
        Height/progress/attitude disambiguate incomplete stand transitions.
        """
        # 자세 표본과 마지막 수신 공백 끝 (gap_end) 을 한 캐시 잠금에서 함께 읽는다 (Codex 12/08 21:33 4 차). sink 출력은
        # 이 한 번의 읽기로 「걸을 수 있음」 과 「입력이 공백 끝보다 뒤」 를 같이 판정하므로, 복구 표본이 읽기 앞에 오면
        # gap_end 가 보이고 뒤에 오면 표본이 낡아 걷지 않는다. 어느 순서든 공백 전 입력은 나가지 않는다.
        if self._start_mode():
            sample, gap_end = self._start_sample(with_gap=True)
            result = self._start_posture(sample)
        else:
            with self._lock:
                sample, gap_end = self._sample_locked(), self._gap_end
            result = self._posture(sample)
        result['gap_end'] = gap_end
        return result

    def _posture(self, sample):
        result = dict(state='UNKNOWN', mode=None, still=False, body_still=False, sequence=-1, sitting_settled=False,
                      standing_locked=False, walkable=False, motion_state=None, height=None)
        if sample is None:
            return result
        low, sport = sample
        result['mode'] = sport['mode']
        result['motion_state'] = sport['error']
        result['height'] = sport['height'] if number(sport['height']) else None
        result['sequence'] = sport['sequence']
        angles = low['attitude']
        tilt = None if any(x is None for x in angles.values()) else max(abs(x) for x in angles.values())
        safe = (tilt is not None and tilt < math.pi/3
                and number(sport['progress']) and sport['progress'] == 0)
        # A measured sit (rear legs folded, body pitched) is SITTING in any
        # ordinary mode: Go2 X reports a stock remote sit as mode 0, not 10.
        sitting = safe and sport['mode'] in (0, 1, 3, 10) and seated(low)
        result['sitting_settled'] = (sport['mode'] == 10 or sitting) and safe
        # 12/06 05:10 실기 정지 폭주: 앉음 · 엎드림은 관절 떨림 (dq 0.1 언저리) 이 아니라 몸통 속도 · 각속도로 정지를 본다.
        # 12/06 Codex NOLATCH2 막음 1 · 2: 몸통 회전 (Sport yaw, 서 있는 몸과 같은 0.03 rad/s) 도 보고, Sport 몸 속도가
        # 멈춘 뒤 STILL_HOLD_S 이어진 표본이어야 유지 (LowState 자이로 · 관절만으로 세던 유지 시간에 Sport 쪽을 더함).
        gyro = low.get('gyro')
        sport_quiet = (all(abs(x) <= .02 for x in sport['velocity'][:2])
            and abs(sport['velocity'][2]) <= STILL_VZ_MAX_M_S and abs(sport['yaw']) <= .03)
        received = sport.get('received')
        since = self._sport_quiet_since   # sportmodestate 가 받은 표본마다 센 값
        result['body_still'] = (gyro is not None and all(abs(g) <= BODY_STILL_GYRO_MAX for g in gyro) and sport_quiet)
        result['body_held'] = bool(sport_quiet and since is not None and number(received)
            and received - since >= STILL_HOLD_S)
        result['still'] = (low['still'] and all(abs(x) <= .02 for x in sport['velocity'][:2])
            and abs(sport['velocity'][2]) <= STILL_VZ_MAX_M_S and abs(sport['yaw']) <= .03)
        # Preserve the existing mode-5 range; Go2 X also lies down in mode 0.
        if safe and ((sport['mode'] == 5 and number(sport['height'], 0., .50)) or
                (sport['mode'] in (0, 5) and number(sport['height'], 0.)
                 and sport['height'] < LYING_HEIGHT_MAX_M)):
            result['state'] = 'LYING'
        elif sitting:
            result['state'] = 'SITTING'
        elif (safe and sport['mode'] in (0, 1, 3) and number(sport['height'], .20, .50)
                and legs_upright(low)):
            result['state'] = 'STANDING'
            result['walkable'] = self.error_allowed(sport['error'])
        elif (sport['mode'] == 8 or
                (sport['mode'] in (0, 1, 3, 5) and number(sport['progress']) and sport['progress'] != 0)):
            result['state'] = 'TRANSITIONING'
        # Keep UNKNOWN on the existing wire: TRANSITIONING disables the web's
        # recovery buttons. A measured joint lock is recoverable, never walkable.
        result['standing_locked'] = (safe and sport['mode'] == 6 and
            number(sport['height'], .20, .50) and result['still'])
        # 앉음 · 엎드림의 「정지」 는 몸통 기준 (관절 떨림 무시). 자세 동작 (RiseSit · 일어서기) 의 MOVING 관문도 같은 값을
        # 본다 (Codex 12/06 05:51 막음 1: 떨리는 앉은 몸에서 RiseSit 이 MOVING 으로 거절). 서 있는 몸은 그대로.
        if self._rest_still(result, low):
            result['still'] = True
        # 서 있는 몸의 「멈춤」 (12/06 19:49 실기 Sports): 균형 잡는 관절 떨림 때문에 still 이 늘 거짓이라 앉기 · 엎드리기가
        # MOVING 으로 거절되고 일어서기 확인이 시간 초과로 끝났다. 자세 · 동작 명령의 시작 관문과 자세 확인만 몸통 기준
        # (몸통 속도 · 각속도가 STILL_HOLD_S 유지) 을 함께 본다. 정지 확인 (still) 은 그대로.
        result['settled'] = bool(result['still'] or self._stand_sway(result, low) or (
            result['state'] == 'STANDING' and result['body_still'] and low.get('body_held') and result.get('body_held', True)))
        return result

    def consume(self, hub):
        if self._start_mode():
            return self._start_consume(hub)
        sample = self.sample(record_failure=True)
        if sample is None:
            return False
        low, sport = sample
        if sport['sequence'] == self._consumed:
            self.lock_evidence['feedback_failed'] = self._consumed_failure
            return self._last_ready  # never refresh Core time or confirm a new generation from cache
        self._consumed = sport['sequence']
        angles = low['attitude']
        tilt = None if any(x is None for x in angles.values()) else max(abs(x) for x in angles.values())
        # Unitree's documented ordinary stand/balance/locomotion modes only.
        # No mode switch or stand-up is issued. Unknown modes/errors stay closed.
        motion_error_ok = self.error_allowed(sport['error'])
        ready = (sport['mode'] in (0, 1, 3) and motion_error_ok and
                 number(sport['progress']) and sport['progress'] == 0 and
                 number(sport['height'], .20, .50) and tilt is not None and tilt < math.pi/3
                 and legs_upright(low))
        self._consumed_failure = ('none' if ready else ','.join(
            self._posture_failures(sport, tilt, motion_error_ok, low)))
        self.lock_evidence['feedback_failed'] = self._consumed_failure
        joint_still = (low['still'] and all(abs(x) <= .02 for x in sport['velocity'][:2])
                       and abs(sport['velocity'][2]) <= STILL_VZ_MAX_M_S and abs(sport['yaw']) <= .03)
        generation, latched = self.sink.feedback_context()
        posture = self._posture(sample)
        # 앉음 · 엎드림은 몸통 속도 · 각속도로 정지 (sink 의 정지 출력 생략과 같은 기준). 서 있는 몸은 지금 기준 그대로.
        rest = self._rest_still(posture, low)
        # 끝난 순정 동작의 앞 정지 묶음뿐이면 서 있는 몸통 정지 (settled) 로 확인 (sink.finished_action_hold · Codex ROBOT3)
        done = getattr(self.sink, 'finished_action_hold', None)
        settle_ok = bool(posture['state'] == 'STANDING' and posture.get('settled') and done is not None and done())
        sway = self._stand_sway(posture, low)   # 서 있는 균형 흔들림 (12/09 00:33 실기 · STAND_SWAY_DQ_MAX)
        still = joint_still or rest or settle_ok or sway
        # 정지 확인은 자세 · 상태값을 보지 않는다 (12/03 20:36 Go2 X 리모컨으로 세운 1002 · 2006 에서 「조종 시작」
        # STOP_CONFIRM_FAILED). 앱 움직임 0 · 몸 정지 · 리모컨 손 안 씀이면 서 있든 엎드려 있든 확인이다.
        block = self._stop_block()
        same = low['generation'] == sport['generation']
        # 앉음 · 엎드림은 Sport 몸 속도가 0.3 s 이어진 정지여야 유지 (관절 갈래도 · Codex CTLMATRIX2: 관절 정지 + Sport 첫 정지 표본으로 확인되던 것)
        held = (((joint_still and low.get('still_held', True)) or rest or settle_ok or sway)
                and (posture['state'] not in RESTING_STATES or posture.get('body_held', False)))
        confirmed = (block is None and held and same and self.sink.confirm_stopped(
            generation=sport['generation'], sequence=sport['sequence'],
            received_at=sport['received'], stationary=True))
        self._note_stop_confirm(latched, confirmed, block, still, same, posture['state'], sport['error'],
                                sport['velocity'][0], sport['velocity'][1], sport['yaw'], held,
                                low.get('moving_axis'), rest, sway)
        self._last_ready = ready
        checks = [(axis, value, limit, 'm/s') for axis, value, limit in
                  zip(('vx', 'vy', 'vz'), sport['velocity'], (.02, .02, STILL_VZ_MAX_M_S))]
        checks += [('wz', sport['yaw'], .03, 'rad/s')]
        checks += [(axis, value, .05, 'rad/s') for axis, value in
                   zip(('gyro_x', 'gyro_y', 'gyro_z'), low['gyro'] or ())]
        if not rest:
            checks += [(f'joint_{i}', value, STAND_SWAY_DQ_MAX if sway else .10, 'rad/s')
                       for i, value in enumerate(low['dq'] or ())]
        violations = [dict(axis=axis, value=value, limit=limit, unit=unit)
                      for axis, value, limit, unit in checks if abs(value) > limit]
        hub.on_robot_state(dict(schema=SCHEMA, episode=0, sim_t=None,
            still_violations=violations,
            stop_requested=bool(latched and confirmed), reset_in_progress=False, policy_running=ready,
            body_still=still, fallen=None if tilt is None else tilt >= math.pi/3 and not self._gesture_upright(sport),
            tilt_deg=None if tilt is None else math.degrees(tilt), z=sport['height'],
            vx=sport['velocity'][0], vy=sport['velocity'][1], wz=sport['yaw']))
        return ready
