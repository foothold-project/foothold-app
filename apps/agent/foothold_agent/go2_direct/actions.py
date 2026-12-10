"""One-shot high-level SDK trial, on the existing output worker and STOP lane.

No SDK imports here. RPC timeout is configured by SportBoundary (.10 s); the
watcher also cancels jobs while a broken/blocked SDK is still in flight. A zero
return is SDK acceptance, never evidence that the physical motion completed.
"""
import math
from collections import deque


# 동작 끝 판정 (poll): SDK 접수 뒤 이만큼은 기다린다 (동작이 시작되기 전의 멈춘 표본을 끝으로 보지 않게).
DONE_MIN_S = 1.5
WALK_STATES = (100, 2010)   # 순정 Sports · Classic 걸음 상태 (gait.SPORT_STATE · CLASSIC_STATE)


def finished(sample, sequence):
    """순정 동작이 끝나 몸이 멈춤: 새 표본 · 멈춤 (settled) · 걸음 상태로 돌아옴 또는 앉음 · 엎드림."""
    return bool(sample.get('sequence', -1) > sequence and settled(sample)
                and (sample.get('motion_state') in WALK_STATES or sample.get('state') in ('SITTING', 'LYING')))


def settled(sample):
    """자세 · 동작 명령을 시작해도 되는 멈춤: 관절까지 멈춤 (still) 또는 서 있는 몸통이 멈춰 유지 (feedback 'settled')."""
    return bool(sample.get('still') or sample.get('settled'))

ACTIONS = frozenset('Damp BalanceStand StopMove StandUp StandDown RecoveryStand Euler Sit RiseSit SpeedLevel Hello Stretch Content Dance1 Dance2 SwitchJoystick Pose Scrape FrontFlip FrontJump FrontPounce Heart StaticWalk TrotRun EconomicGait LeftFlip BackFlip HandStand FreeWalk FreeBound FreeJump FreeAvoid ClassicWalk WalkUpright CrossStep AutoRecoverySet AutoRecoveryGet SwitchAvoidMode CheckMode SelectMode Greet'.split())
# 순정 SDK 번호가 없는 동작: START 실행기에서만 (순정에서는 FACTORY_UNSUPPORTED · 번호를 지어내지 않음). 지금은 없음.
NO_FACTORY = frozenset()
# 순정 SDK 에 같은 이름이 없는 앱 동작 → 순정 SDK 동작. 팀장 12/01 00:09 「어떤 모드든 행동 명령이 안 됨으로 보이지 않게」 ·
# 인사 (Greet) 는 순정 리모컨 L1+A 동작 (팀장 12/07 21:35 「순정 모드에서 원래 인사는 greet 동작 · L1+A」, Hello 는 악수라 틀림).
# 순정 SDK 에 Greet 이름이 없어, 순정 앱 Greet (拜年 · 뒷다리로 섬, 11/25 L1+A 기록) 과 맞는 Scrape (1029) 로 보낸다
# (/home/jay/data/foothold/GREET-1201.md). 실기 확인 전 (설치 뒤 mai 제자리 확인).
FACTORY_SDK = {'Greet': 'Scrape'}
FLAGS = frozenset('SwitchJoystick Pose HandStand FreeBound FreeJump FreeAvoid ClassicWalk WalkUpright CrossStep AutoRecoverySet'.split())
DANGEROUS = frozenset('FrontFlip LeftFlip BackFlip FrontJump FrontPounce HandStand WalkUpright FreeJump FreeBound Damp'.split())
# 저수준 (START) 제어 중 받는 동작 → START 실행기 리모컨 키. apps/contracts LowlevelAction 과 같아야 한다
# (팀장 11/26 08:01 · 동작표 action-table-1126 「저수준」 열). 나머지는 LOWLEVEL_UNSUPPORTED. 실행기 쪽 규약: runner_cpp/APP-MOVES.md
LOWLEVEL = {'Sit': 'R1+B', 'RiseSit': 'R1+B', 'StandDown': 'L2+A', 'Stretch': 'R2+A',
            'Hello': 'R2+B', 'Heart': 'R2+Y', 'Damp': 'L2+B', 'Greet': 'L1+A'}
# START 중에도 순정 SDK 로 보내는 읽기 전용 조회 (apps/contracts LowlevelQuery · 팀장 11/26 10:19 · #498)
LOWLEVEL_QUERY = frozenset({'CheckMode', 'AutoRecoveryGet'})
# START 에서 정지 잠금 중에도 실행기로 보내는 제자리 낮추기 키 (엎드리기 · 앉기). 일어서기 · 동작 · 걷기는 풀기 뒤.
LOWER_IN_PLACE = frozenset({'StandDown', 'Sit'})
TIMEOUT_S = 2.
# 순정 SDK 회신이 SDK_TIMEOUT_S (0.10 s) 안에 오지 않은 (3104 · TimeoutError) 움직이는 동작: 실패로 끝내지 않고 이 시간 안에
# 몸 상태값 (자세 · motion_state) 이 바뀌면 한 것으로 본다 (BODY_CONFIRMED). 12/08 13:45~13:53 실기: 일어서기 · 앉기 · 엎드리기를
# 몸이 다 했는데 회신 3104 로 「실패 · 제시간에 응답하지 않음」, 곧바로 낸 StopMove 가 인사 · 하트를 끊었다 (demo-fix-1405).
CONFIRM_S = 3.
# 말 먼저 → 동작 (팀장 12/09 21:52): 악수 · 하트는 그 말 (act-shake · act-heart) 을 먼저 내고 끝난 뒤에 SDK 로 보낸다. 12/09 21:3x 실기:
# 동작 중 audiohub 가 3104 (바쁨) 로 말을 버리거나 끊었다. 말이 SAY_START_S 안에 시작하지 않으면 (바쁨 · 실패) 곧 보내고, 기다림은
# 다 해서 SAY_MAX_S 까지. 기다리는 동안 STOP (cancel) 이 오면 일감이 없어져 보내지 않는다. say_first 는 voice.runner.attach 가 단다.
SAY_FIRST = {'Hello': 'shake', 'Heart': 'heart', 'Stretch': 'stretch'}   # 기지개: 12/10 10:1x 실기 동작 중 3104 로 말 버림 (팀장 승인 10:23)
SAY_START_S = 3.
SAY_MAX_S = 5.
# 말이 실제로 나기 시작한 (audiohub 올리기 받음 · on_sound) 뒤 이만큼 지나 동작을 보낸다. 끝까지 기다리지 않는다
# (12/09 22:47 실기 악수: 말과 동작이 같이 나와도 좋음 · 팀장. 23:0x 실기: 1 초 안 시작을 못 봐 동작이 먼저 나가고 말은 3104)
SAY_LEAD_S = .3
# 음성 Runner 의 say_first (voice.runner.attach 가 단다). 모듈 값인 까닭: setup 길은 attach(None, ...) 로 hub 없이 음성을 띄우고
# 연결 · 승인마다 Go2Sink (Actions) 를 새로 만든다 (12/09 22:10 실기: 인스턴스에 단 값이 붙지 않아 동작이 먼저 나감).
SAY_HOOK = None
# Firmware does not report action completion. Bound the accepted-motion wait
# generously, then resume ordinary STOP retries. StandUp/StandDown retain their
# existing posture/STOP behavior; configuration/read-only RPCs never defer STOP.
EXECUTION_MAX_S = {action: 60. for action in ACTIONS - NO_FACTORY - frozenset(
    'StandUp StandDown StopMove SpeedLevel SwitchJoystick AutoRecoverySet AutoRecoveryGet SwitchAvoidMode CheckMode SelectMode'.split())}
# 늦은 회신 몸 확인의 목표 (Codex 12/08 막음 1). 자세 · 일어서기는 표본 state, 걸음 설정은 그 모드의 motion_state,
# 인사 · 하트 같은 몸짓은 순정 동작 상태값 (1006 동작 시작 · 끝 · 1008 동작 하나 · 1013 동작 뒤 다시 서는 중, gait.py 표).
TARGET_STATE = {'Sit': 'SITTING', 'StandDown': 'LYING', 'StandUp': 'STANDING', 'RiseSit': 'STANDING',
                'BalanceStand': 'STANDING', 'RecoveryStand': 'STANDING'}
GESTURE_STATES = frozenset({1006, 1008, 1013})
GESTURES = frozenset('Hello Stretch Content Dance1 Dance2 Scrape Heart Greet'.split())
# 몸짓마다 그 동작만 내는 motion_state (Codex 12/08 15:15 막음 3: 공통값 1006 → 1013 만으로 Heart 성공이 아니다).
# 근거가 있는 값만 적는다. 12/08 13:22~ 실기 기록 (demo-fix-1405/raw/run-since-1322.log GO2_POSTURE) 에 나온 값은
# 100 · 1004 · 1006 · 1007 · 1013 뿐이고 1006 → 1013 은 일어서기 때도 나와 어느 몸짓의 고유 값이 아니다.
# 순정 SDK 문서의 동작별 상태값 표는 찾지 못했다 (미확인). 그래서 지금은 비어 있고, 모든 몸짓은 늦은 회신 뒤 몸 반응만
# BODY_MOVED (보냄 · 몸 반응 확인, 성공도 실패도 아님) 로 알린다.
GESTURE_STATE = {}


def reached(action, args, sample, before=None):
    """늦은 회신 동작이 몸에서 목표에 닿았나. 표에 없는 동작은 몸으로 확인하지 않는다 (시한 뒤 TIMEOUT).
    몸짓은 그 동작의 고유 상태값 (GESTURE_STATE) 에 들어왔을 때만. 고유 값을 모르는 몸짓은 moved 로 중립만."""
    if action in TARGET_STATE:
        return sample.get('state') == TARGET_STATE[action]
    if action == 'ClassicWalk':
        return bool(args) and sample.get('motion_state') == (2010 if args[0] else 100)
    if action in GESTURE_STATE:
        return sample.get('motion_state') == GESTURE_STATE[action] and sample.get('motion_state') != before
    return False


def moved(action, sample, before=None):
    """고유 상태값을 모르는 몸짓: 보내기 전 값에서 공통 몸짓 상태값으로 바뀌었나 (몸 반응만 · 이 동작을 했다는 증거 아님).
    요청 전부터 1013 이면 아님 (Codex 15:08 막음 1)."""
    return (action in GESTURES and action not in GESTURE_STATE
            and sample.get('motion_state') in GESTURE_STATES and sample.get('motion_state') != before)


# Unitree SDK pinned rpc/internal.py; unknown firmware codes stay SDK_REJECTED.
SDK_REASONS = {
    3102: 'SDK_SEND_FAILED', 3103: 'UNSUPPORTED', 3104: 'TIMEOUT',
    3105: 'SDK_VERSION_MISMATCH', 3106: 'SDK_ARGUMENTS', 3107: 'SDK_AUTHORITY',
    3203: 'UNSUPPORTED', 3204: 'SDK_ARGUMENTS', 3205: 'SDK_AUTHORITY',
    3206: 'SDK_AUTHORITY', 3207: 'SDK_BUSY',
}


def arguments(action, params):
    """Exact, finite, typed parameters; conservative Euler trial bounds in rad."""
    if not isinstance(action, str) or action not in ACTIONS or not isinstance(params, dict):
        raise ValueError('unknown action')
    # Wire defaults may contain nulls; an extra key is still never accepted.
    if set(params) - {'roll', 'pitch', 'yaw', 'level', 'enabled', 'mode'}:
        raise ValueError('extra parameter')
    p = {k: v for k, v in params.items() if v is not None}
    keys = ('roll', 'pitch', 'yaw') if action == 'Euler' else ('level',) if action == 'SpeedLevel' else ('enabled',) if action in FLAGS else ('mode',) if action == 'SelectMode' else ()
    if set(p) != set(keys):
        raise ValueError('exact parameters required')
    if action == 'Euler' and not all(type(p[k]) in (int, float) and math.isfinite(p[k]) and -.5 <= p[k] <= .5 for k in keys):
        raise ValueError('Euler outside trial bounds')
    if action == 'SpeedLevel' and (type(p['level']) is not int or p['level'] not in (-1, 0, 1)):
        raise ValueError('invalid speed level')
    if action in FLAGS and type(p['enabled']) is not bool:
        raise ValueError('boolean required')
    if action == 'SelectMode':
        import re
        if not isinstance(p['mode'], str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,31}', p['mode']):
            raise ValueError('invalid mode name')
    return tuple(p[k] for k in keys)


class _ActionSkipped(Exception):
    """순정 동작 송신 바로 앞 확인이 송신을 막았다."""


class Actions:
    def __init__(self, sink):
        self.sink = sink
        self.job = None
        self.inflight = False
        self.executing = None
        # 몸 멈춤 (finished) 으로 끝난 동작의 정지 세대: 그 동작 앞 정지 묶음 (action requested) 은 동작이 끝났다고
        # 몸에 StopMove 를 새로 내지 않는다 (final9c · Codex LIVE9 막음 2). 새 세대 (사람 STOP 등) 면 무관
        self.done_generation = None
        self._result = None
        self.seen = deque(maxlen=256)
        self.say_first = None   # (행동 이름, 요청 번호) -> 말 기다림 (voice.runner.Ahead) 또는 None

    @property
    def result(self):
        return self._result

    @result.setter
    def result(self, value):
        # 결과가 바뀔 때마다 한 줄 GO2_ACTION_RESULT (그때 몸 상태 포함 · 12/07 앉기 거절 까닭이 어디에도 남지 않음).
        # 잠금 안에서는 크기 제한 큐에 넣기만 하고 기록은 잠금 밖 (sink._flush_action_log) 에서 한다. report · runner_acks 둘 다 이 길.
        log = getattr(self.sink, '_action_line', None)
        if value is not None and value != self._result and log is not None:
            try:
                sample = self.sink._posture_sample() or {}
            except Exception:   # noqa: BLE001 - 기록 때문에 결과를 잃지 않는다
                sample = {}
            log((value['request_id'], value['action'], value['status'], value['code'], value.get('sdk_code'),
                        sample.get('state'), sample.get('motion_state'), sample.get('still'), sample.get('settled')))
        self._result = value

    @property
    def busy(self):
        return self.job is not None or self.inflight or self.executing is not None

    def report(self, request_id, action, status, code, sdk_code=None, *, mode=None, enabled=None):
        self.result = dict(request_id=request_id, action=action, status=status, code=code,
                           sdk_code=sdk_code, mode=mode, enabled=enabled)

    def reason(self, lease, action, confirmed):
        s = self.sink
        sample = s._posture_sample()
        from .sink import start_active
        # START 중 순정 SDK 로는 읽기 전용 조회만. 나머지 새 요청은 request() 의 실행기 길로 간다.
        return ('START_ACTIVE' if start_active() and action not in LOWLEVEL_QUERY else
                'FACTORY_UNSUPPORTED' if action in NO_FACTORY else
                'NOT_AUTHORIZED' if not s.posture_authorized(lease) else
                'STALE_STATE' if sample.get('sequence', -1) < 0 else
                'MOVING' if s.pending != (0., 0., 0.) or s._ramp_velocity != (0., 0., 0.) or not settled(sample) else
                'CONFIRM_REQUIRED' if action in DANGEROUS and confirmed is not True else
                'STANDING_REQUIRED' if action in DANGEROUS and sample['state'] != 'STANDING' else
                'STANDING_REQUIRED' if s._lying_or_sitting(sample)
                    and (action in EXECUTION_MAX_S or action == 'StopMove')
                    and not (action == 'RiseSit' and sample.get('sitting_settled', False)) else None)

    def lowers(self, action):
        """잠금 중 보내도 되는 키인가: 제자리에서 지금보다 낮추는 것만. 실행기 정책 중 (서 있음 · STANDING) 일 때만
        엎드리기 · 앉기를 보낸다. 앉아 있는 몸에 R1+B 는 dog_rise (일어서기), 그 밖 (엎드림 · 바뀌는 중 · 모름) 도 보내지 않는다
        (Codex 12/06 20:21 VERIFY-STARTLOCK1 막음 2)."""
        if action not in LOWER_IN_PLACE:
            return False
        snapshot = self.sink.posture_feedback
        try:
            posture = snapshot() if snapshot is not None else None
        except Exception:   # noqa: BLE001 - 모르면 보내지 않음
            return False
        return bool(posture) and posture.get('state') == 'STANDING' and bool(posture.get('walkable'))

    def runner(self, request_id, action, lease, confirmed, key=None):
        """START 중 요청 하나: (status, code). 실행기는 리모컨 키와 같은 조건 (정책 중 · 앉아 있는 중) 에서만 시작한다.
        SDK 자세 · 정지 판정은 순정 상태 보고가 없어 쓰지 않는다. 보냄은 실행기 접수도 동작 완료도 아니다.
        key: LOWLEVEL 표 밖의 (키, 실행기 동작 이름) 한 쌍. 자세 일어서기만 gait.START_KEY 로 쓴다."""
        s = self.sink
        if key is None and action in LOWLEVEL:
            key = (LOWLEVEL[action], action)
        reason = ('LOWLEVEL_UNSUPPORTED' if key is None else
                  'BUSY' if self.job is not None or self.inflight or self.executing is not None or s._posture is not None else
                  'DUPLICATE' if (lease, request_id) in self.seen else
                  'NOT_AUTHORIZED' if not s.posture_authorized(lease) else
                  # 앱 · 조이스틱 · 음성 이동 목표가 살아 있으면 실행기 키를 보내지 않는다: 순정 reason() 의 MOVING 과 같은 규칙
                  # (실행기는 앉기 키에 이동 목표를 보지 않고 dog_sitting 으로 넘어간다 · Codex VERIFY-SIT-3 막음 1)
                  # 잠금 중에는 기다리지 않는다 (아래 LATCHED 관문이 475b 그대로 정함 · STOP 중 속도 UDP 는 나가지 않아 마지막 값이
                  # 비영으로 남는다 · Codex VERIFY-SIT-5 막음 1). 잠금 아니면 받은 목표 (첫 비영 UDP 전 · 6 차 막음 1) · 램프 · 실제로
                  # 내보낸 마지막 속도 중 하나라도 0 이 아니면 MOVING.
                  'MOVING' if (not s.latched
                               and (s.pending != (0., 0., 0.) or s._ramp_velocity != (0., 0., 0.)
                                    or tuple(getattr(s.runner, 'sent_velocity', (0., 0., 0.))) != (0., 0., 0.))) else
                  # 잠금 중 (연결 종료 · 출력 고장 · 「조종 시작」 전) 에는 키를 보내지 않는다: 일어서기 관문 (sink C1) 과 같은 규칙.
                  # 제자리에서 낮추는 키 (엎드리기 L2+A · 앉기 R1+B 정책 중) 는 잠금 중에도 보낸다 (팀장 12/06 19:33 · 19:34 「앱에
                  # 엎드리기 있잖아. 왜 못 앉아.」): 실행기는 앱 STOP 중에도 이 키를 받고 (app_input.cpp: START 키만 stopped) 리모컨이
                  # 쓰는 중이면 remote 로 버린다. 순정 엎드리기도 잠금 중 그대로 받는다 (sink.posture_blocked).
                  'LATCHED' if s.latched and not self.lowers(action) else
                  'CONFIRM_REQUIRED' if action in DANGEROUS and confirmed is not True else None)
        if reason:
            return 'REJECTED', reason
        if s.runner is None:   # FH_START_MOVE_PORT 를 정하지 않음
            return 'REJECTED', 'RUNNER_NOT_CONNECTED'
        try:
            s.runner.key(*key, request_id)
        except OSError:
            return 'FAILED', 'RUNNER_SEND_FAILED'
        self.seen.append((lease, request_id))
        return 'SUCCEEDED', 'RUNNER_SENT'

    def runner_acks(self):
        """실행기 응답이 오면 RUNNER_SENT 를 RUNNER_STARTED · RUNNER_IGNORED_<까닭> 으로 바꾼다.
        STARTED 는 실행기가 그 키로 상태를 바꿨다는 뜻 (동작 완료 아님). 응답이 없으면 RUNNER_SENT 그대로."""
        s = self.sink
        if s.runner is None:
            return
        with s._lock:   # Codex r3 P2: 한 번에 읽는다 (세션 스레드가 사이에 pending 을 지울 수 있다)
            waiting = s.gait.start_key_pending()
        if waiting:
            s.runner.poll()   # 순정 중에는 실행기 출력 길이 poll 하지 않는다: 앱 START 키 응답만 받는다 (A7)
        for ack in s.runner.take_acks():
            with s._lock:
                s.gait.runner_ack(ack)   # 걷기 모드 넘김 키 (gait.py)
            started = ack['result'] == 'STARTED'
            code = 'RUNNER_STARTED' if started else 'RUNNER_IGNORED_' + (ack['reason'] or 'phase').upper()
            with s._lock:
                j = s.chain.job   # 이어 하기 앞 단계 키: 거절이면 시간 초과를 기다리지 않고 그 까닭으로 끝낸다 (검토 P1)
                if j is not None and j.get('key_status') is not None and j['key_status']['request_id'] == ack['request_id'] \
                        and j['key_status']['code'] == 'RUNNER_SENT':
                    j['key_status'] = dict(j['key_status'], status='SUCCEEDED' if started else 'REJECTED', code=code)
                for holder, name in ((self, 'result'), (s, 'posture_result')):
                    result = getattr(holder, name)
                    if result and result['request_id'] == ack['request_id'] and result['code'] == 'RUNNER_SENT':
                        setattr(holder, name, dict(result, status='SUCCEEDED' if started else 'REJECTED', code=code))

    def request(self, request_id, action, params, lease, confirmed=False, *, moving=False, plan=True, hold=True):
        """plan=False: chain.py 의 한 단계 (다시 계획하지 않음).
        hold=False: 스캔이 내는 걷기 바꾸기 (ClassicWalk). 출력 잠금 (_hold: 세대 +1 · StopMove · 세션 robot_stop 잠금) 없이
        속도만 0 으로 둔다. 일감이 도는 동안 drain 은 Move 를 내지 않는다 (actions.busy). 팀장 규칙: 에이전트 스스로 거는
        STOP · 잠금 없음 (Codex 12/06 17:46 막음 3)."""
        s = self.sink
        from .sink import start_active
        with s._lock:
            if not isinstance(action, str) or action not in ACTIONS or not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
                return False
            try:
                args = arguments(action, params)
                if type(confirmed) is not bool: raise ValueError('boolean confirmation required')
                if plan and s.chain.active:
                    self.report(request_id, action, 'REJECTED', 'BUSY')
                    return False
                if start_active() and action not in LOWLEVEL_QUERY:
                    # START 중에는 순정 SDK 일감을 만들지 않는다. moving 은 START 자체로 참이 되므로 보지 않는다.
                    steps = s.chain.plan_start('action', action) if plan else None
                    if steps is not None:
                        return s._chain_request('action', request_id, action, lease, steps, params=params, confirmed=confirmed)
                    if action == 'StandUp' and s._operator_stop:
                        self.report(request_id, action, 'REJECTED', 'RUNNER_IGNORED_STOPPED')
                    else:
                        # START 의 동작 단추 「일어서기」 는 자세 일어서기와 같은 실행기 START+UP 길 (팀장 규칙: 어느 모드든
                        # 행동 명령이 된다 · Codex 12/06 17:3x 막음 3). 실행기가 정책 · 감쇠 조건을 다시 본다.
                        key = s.gait.stand_up_key if action == 'StandUp' else None
                        self.report(request_id, action, *self.runner(request_id, action, lease, confirmed, key=key))
                    return False
                reason = ('FACTORY_UNSUPPORTED' if action in NO_FACTORY else
                          'BUSY' if self.job is not None or self.inflight or s._posture is not None else
                          'DUPLICATE' if (lease, request_id) in self.seen else
                          'BUSY' if self.executing is not None else
                          'MOVING' if moving else self.reason(lease, action, confirmed))
            except (ValueError, TypeError):
                reason, args = 'INVALID_ARGUMENTS', ()
            if (reason == 'STANDING_REQUIRED' or not reason and action == 'StandDown') and plan:
                steps = s.chain.plan_factory('action', action)
                if steps is not None:
                    return s._chain_request('action', request_id, action, lease, steps, params=params, confirmed=confirmed)
            if reason:
                self.report(request_id, action, 'REJECTED', reason)
                return False
            self.seen.append((lease, request_id))
            # START 중 조회는 묻기만 한다. 로봇은 실행기가 쥐고 있으니 순정 정지를 앞에 보내지 않는다 (app-lx 안 · 팀장 확인 전).
            quiet = start_active() and action in LOWLEVEL_QUERY
            if not quiet and hold:
                s._hold()
                s._posture_stop_only = True
            elif not quiet:
                s.pending = s._ramp_velocity = (0., 0., 0.)
            self.job = dict(request_id=request_id, action=action, args=args, quiet=quiet, hold=hold,
                            lease=lease, confirmed=confirmed, deadline=s.now()+TIMEOUT_S)
            self.report(request_id, action, 'RUNNING', 'STARTED')
            return True

    def core_hold(self, generation):
        # The action itself locks Core; its routine held-STOP is still published.
        with self.sink._lock:
            if self.job is not None:
                self.job['hold_stop_generation'] = generation
            elif self.sink.chain.active:
                self.sink.chain.hold_generation = generation

    def stop(self, generation=None, *, source=None):
        with self.sink._lock:
            active = self.job if self.job is not None else self.executing
            if (source == 'server' and active is not None and type(generation) is int
                    and active.get('hold_stop_generation') == generation):
                # Keep posture/configuration STOP generations unchanged.
                return active['action'] in EXECUTION_MAX_S
            if (source == 'server' and active is None and type(generation) is int
                    and self.sink.chain.active and self.sink.chain.hold_generation == generation):
                return False   # 이어 하는 일 (chain.py) 의 정지 되풀이: 단계 사이에도 이어 간다
            self.cancel()
            return False

    def cancel(self, reason='STOPPED'):
        with self.sink._lock:
            if self.executing is not None:
                active = self.executing
                self.executing = None
                if active.get('unconfirmed') or active.get('moved'):
                    # 몸 확인 전 · BODY_MOVED 로 연 채 끊긴 동작 (앱 · 음성 STOP 은 STOPPED): 결과 칸이 RUNNING 으로 남지 않게 까닭으로 끝낸다
                    self.report(active['request_id'], active['action'], 'FAILED', reason)
                # Safety interruption must send immediately on BOTH lanes even
                # if their last same-generation STOP was less than .20 s ago.
                hold_reason = self.sink._hold_reason
                if type(active.get('hold_stop_generation')) is int:
                    hold_reason = ('stop', 'server', active['hold_stop_generation'])
                self.sink._hold()
                # Repeated publication of the old Core hold is still the same
                # cause; it must not create another epoch after this safety STOP.
                self.sink._hold_reason = hold_reason
                self.sink._stop_requested.set()
            if self.job is not None:
                job, self.job = self.job, None
                self.report(job['request_id'], job['action'], 'FAILED', reason)
                if not job.get('quiet'):
                    self.sink._stop_requested.set()
            # 정지 · 취소는 이어 하는 일 (chain.py) 의 남은 단계도 지운다
            self.sink.chain.cancel(reason)

    def poll(self):
        with self.sink._lock:
            active = self.executing
            if active is not None:
                s = self.sink
                if (s.generation != active['generation'] or s._closed.is_set()
                        or not s.posture_authorized(active['lease'])):
                    self.cancel('AUTHORITY_LOST')
                elif active.get('unconfirmed'):
                    self._confirm(active)
                elif s.now() >= active['deadline']:
                    self.executing = None
                    # 시한: 몸이 아직 움직이면 끝남 (MOVED_DONE) 이 아니다 (Codex 15:40). 결과는 닫고 조종은 돌려주되 성공 · 실패
                    # 어느 말도 없는 MOVED_UNFINISHED (voice ACT_QUIET) 로
                    self._close_moved(active, done=finished(s._posture_sample(), active['sequence']))
                    # Wake even a lane that had no pre-action STOP attempt.
                    s._stop_requested.set()
                elif (s._measured_stop(active['generation']) and
                      s._posture_sample().get('sequence', -1) > active['sequence']):
                    # Acceptance is not completion. Only a newer measured stop
                    # (existing identity/generation/freshness gates) ends early.
                    self.executing = None
                    self._close_moved(active)
                elif s.now() - active.get('accepted_at', s.now()) >= DONE_MIN_S and finished(s._posture_sample(), active['sequence']):
                    # 12/06 19:52 실기 Sports: 서 있는 몸은 관절 떨림으로 measured stop 이 오지 않아 기지개 · 악수 · 하트 뒤
                    # 60 s 동안 다음 동작이 BUSY (act-sit-no · act-greet-no) 였다. 순정이 걸음 상태 (100 · 2010) 로 돌아오거나
                    # 앉음 · 엎드림에 멈춰 머물면 동작이 끝난 것으로 본다.
                    self.executing = None
                    self.done_generation = active['generation']
                    self._close_moved(active)
            if self.job is not None:
                if self.sink.now() >= self.job['deadline']:
                    # 몸이 멈추기를 기다리다 (step 의 MOVING) 시한이 지나면 그 까닭으로 끝낸다 (음성 why-moving 이 맞게)
                    self.cancel(self.job.get('waiting') or 'TIMEOUT')
                elif not self.sink.posture_authorized(self.job['lease']):
                    self.cancel('AUTHORITY_LOST')

    def _confirm(self, active):
        """Caller owns the lock. SDK 회신이 늦은 동작: 시한 (CONFIRM_S) 안에 새 표본이 이 동작의 목표 (_reached) 에 닿았을 때만 한 것으로 본다.
        시한을 먼저 본다 (늦은 첫 확인이 성공으로 가지 않게 · Codex 12/08). 다른 상태 변화 (걸음 2010 · 자세 동작 1006 등) 는 성공이 아니다."""
        s = self.sink
        sample = s._posture_sample()
        if s.now() >= active['deadline']:
            self.executing = None
            s._urgent = True
            s._stop_requested.set()
            self.report(active['request_id'], active['action'], 'FAILED', 'TIMEOUT', active.get('sdk_code'))
        elif sample.get('sequence', -1) > active['before'][2] and reached(active['action'], active.get('args', ()), sample, active['before'][1]):
            self.report(active['request_id'], active['action'], 'SUCCEEDED', 'BODY_CONFIRMED', active.get('sdk_code'))
            self._hold_confirmed(active, sample)
        elif sample.get('sequence', -1) > active['before'][2] and moved(active['action'], sample, active['before'][1]):
            # 고유 값을 모르는 몸짓: 성공도 실패도 아닌 「보냄 · 몸 반응 확인」 (RUNNING BODY_MOVED). 음성은 시작 · 못 함 어느 말도
            # 내지 않는다 (voice ACT_STARTED · 실패 말 밖). 뒤는 접수된 동작처럼 끝 (finished · 측정 정지 · 시한) 을 기다린다
            self.report(active['request_id'], active['action'], 'RUNNING', 'BODY_MOVED', active.get('sdk_code'))
            self._hold_confirmed(active, sample, moved=True)

    def _hold_confirmed(self, active, sample, moved=False):
        """몸 확인 뒤: 접수된 동작처럼 「실행 중」 으로 잡아 둔다 (정지 재발행을 미룸). moved: BODY_MOVED 로 연 결과는 끝날 때 닫는다."""
        s = self.sink
        if active['action'] in EXECUTION_MAX_S and active.get('hold', True):
            self.executing = dict(active, unconfirmed=False, accepted_at=s.now(), moved=moved,
                                  deadline=s.now()+EXECUTION_MAX_S[active['action']], sequence=sample['sequence'])
        else:
            self.executing = None
            self._close_moved(dict(active, moved=moved))

    def _close_moved(self, active, done=True):
        """BODY_MOVED (RUNNING) 로 연 결과를 동작이 끝나 busy 가 풀릴 때 끝남으로 닫는다 (SUCCEEDED MOVED_DONE: 동작이 끝남 ·
        그 몸짓을 했다는 확인은 아님, 음성 없음). RUNNING 으로 남으면 서버 음성 조종 반환이 12 s 늦고 웹이 조작을 막았다 (Codex 15:25)."""
        if active.get('moved') and done:
            self.report(active['request_id'], active['action'], 'SUCCEEDED', 'MOVED_DONE', active.get('sdk_code'))
        elif active.get('moved'):
            self.report(active['request_id'], active['action'], 'FAILED', 'MOVED_UNFINISHED', active.get('sdk_code'))

    def _wait_still(self, job, reason):
        """받은 일감의 다시 확인이 몸 흔들림 (MOVING) 만이면 거절하지 않고 다음 틱에 다시 본다 (시한 TIMEOUT_S 안).
        12/07 실기: 앱 일어서기 뒤 몸이 1002 (서서 잠금) 일 때 동작 앞 정지 StopMove 가 몸을 1002 → 100 으로 바꿔
        settled 가 잠깐 거짓이 되고, 앉기가 자기 앞 정지에 걸려 MOVING 으로 거절됐다 (sit-refuse-1624).
        앱 · 음성 이동 입력 (pending · 램프) 이 있으면 지금처럼 바로 MOVING (사람 입력이 이긴다). 새 정지는 걸지 않는다."""
        s = self.sink
        if reason != 'MOVING' or s.pending != (0., 0., 0.) or s._ramp_velocity != (0., 0., 0.):
            job.pop('waiting', None)
            return False
        job['waiting'] = 'MOVING'
        return True

    def _say_wait(self, job):
        """Caller owns the lock. 악수 · 하트: 말이 시작되고 SAY_LEAD_S 지날 때까지 (시작이 SAY_START_S 안에 없거나 말이 실패 ·
        끝나면 그때까지, 다 해서 SAY_MAX_S) 참.
        처음 부를 때 말을 맡긴다. 기다린 시간은 일감 시한 (TIMEOUT_S) 에 넣지 않는다."""
        if job['action'] not in SAY_FIRST or job.get('quiet') or 'ahead' in job and job['ahead'] is None:
            return False
        s = self.sink
        ahead = job.get('ahead')
        if ahead is None:
            try:
                say = self.say_first or SAY_HOOK
                ahead = say(SAY_FIRST[job['action']], job['request_id']) if say is not None else None
            except Exception:   # noqa: BLE001 - 말 때문에 동작을 잃지 않는다
                ahead = None
            job['ahead'] = ahead
            if ahead is None:
                return False
            job['say_at'] = s.now()
            job['deadline'] = max(job['deadline'], s.now()+SAY_MAX_S+TIMEOUT_S)
            return True
        waited = s.now() - job['say_at']
        lead = ahead.lead()
        if (ahead.done() or waited >= SAY_MAX_S or (lead is None and waited >= SAY_START_S)
                or (lead is not None and lead >= SAY_LEAD_S)):
            ahead.sent = True   # 이제 동작을 보낸다: 몸짓 말은 더 다시 내지 않는다 (두 번 나옴 막기)
            job['ahead'] = None
            job['deadline'] = s.now()+TIMEOUT_S
            return False
        return True

    def human_input(self):
        """사람 이동 입력 (앱 · 조이스틱 · 음성 이동 · 폰) 이 왔다. 아직 SDK 로 나가지 않은 몸 움직이는 동작 일감보다 사람 입력이
        이긴다: MOVING 으로 끝낸다 (Codex VERIFY-SIT 1 · 2 차). 첫 다시 확인 전이든 기다리는 중이든 같다. SDK 메서드를 찾는
        중 (inflight) 이면 표시만 하고 송신 바로 앞 (rpc) 에서 막는다. 조회 · 잠금 없는 걷기 바꾸기 (hold=False) 는 그대로.
        새 정지 세대는 만들지 않는다."""
        with self.sink._lock:
            job = self.job
            if job is None or not job.get('hold', True) or not (
                    job['action'] in EXECUTION_MAX_S or job['action'] in ('StandUp', 'StandDown')):
                return
            if self.inflight:
                job['moved'] = True
            else:
                self.cancel('MOVING')

    def step(self):
        s = self.sink
        with s._lock:
            self.poll()
            job = self.job
            if job is None or self.inflight:
                return
            if self._say_wait(job):
                return
            reason = self.reason(job['lease'], job['action'], job['confirmed'])
            if self._wait_still(job, reason):
                return
            if reason:
                self.cancel(reason)
                return
            # Never switch an unverified mode. CheckMode is the only switcher RPC.
            if job['action'] == 'SelectMode':
                self.job = None
                self.report(job['request_id'], job['action'], 'REJECTED', 'MODE_READ_ONLY')
                return
            self.inflight = True
        code, mode, enabled, failure = None, None, None, None
        motion = deferred = False
        try:
            send = getattr(s.client, FACTORY_SDK.get(job['action'], job['action']))

            def rpc(*args):
                # 송신 바로 앞 다시 확인 (Codex 12/06 8 차 막음 1 · 2): 마지막 관문 뒤 SDK 호출 전에 들어온 앱 · 음성 STOP (cancel) 과
                # 손 리모컨 (움직이는 동작만) 은 이 동작을 내보내지 않는다. LowState · 앱 STOP 길은 이 확인을 기다리지 않는다.
                with s._lock:
                    if self.job is not job:
                        raise _ActionSkipped()
                    if job.get('moved'):   # SDK 메서드 찾는 사이 사람 이동 입력 (human_input)
                        self.cancel('MOVING')
                        raise _ActionSkipped()
                    if s.now() >= job['deadline']:
                        # SDK 메서드 찾기 등으로 시한을 넘겼으면 보내지 않는다 (Codex VERIFY-SIT 막음 3 · 송신 뒤 poll 이 늦게 봄)
                        self.cancel(job.get('waiting') or 'TIMEOUT')
                        raise _ActionSkipped()
                    if motion and s._remote_holding():
                        self.job = None
                        self.report(job['request_id'], job['action'], 'REJECTED', 'REMOTE_HELD')
                        raise _ActionSkipped()
                return send(*args)
            # Lookup may initialize an SDK wrapper; STOP during it cancels the call.
            with s._lock:
                if self.job is not job:
                    return
                reason = self.reason(job['lease'], job['action'], job['confirmed'])
                if self._wait_still(job, reason):
                    deferred = True
                    return
                if reason:
                    self.cancel(reason)
                    return
                motion = job['action'] in EXECUTION_MAX_S or job['action'] in ('StandUp', 'StandDown')
                if motion:
                    s._motion_inflight = True
                    before = s._posture_sample()
                    job['before'] = (before.get('state'), before.get('motion_state'), before.get('sequence', -1))
            value = rpc(*job['args'])
            if job['action'] in ('CheckMode', 'AutoRecoveryGet'):
                code, data = value
                if job['action'] == 'CheckMode' and isinstance(data, dict):
                    name = data.get('name')
                    if isinstance(name, str): mode = name[:64].replace('\x00', '')
                elif job['action'] == 'AutoRecoveryGet' and type(data) is bool:
                    enabled = data
            else:
                code = value
        except _ActionSkipped:
            return   # SDK 호출 없음 · 일감은 이미 끝남 (finally 가 inflight 를 푼다)
        except (AttributeError, NotImplementedError):
            failure = 'UNSUPPORTED'
        except TimeoutError:
            failure = 'TIMEOUT'
        except PermissionError:
            failure = 'AUTHORITY_LOST'
        except Exception:
            failure = 'SDK_ERROR'
        finally:
            with s._lock:
                if motion:
                    s._motion_returned()
                self.inflight = False
                if job['action'] in GESTURES or FACTORY_SDK.get(job['action']) in GESTURES:
                    with s._lock:
                        # 몸짓 RPC 가 돌아옴: 일감이 곧 닫혀도 순정 동작 상태값 (1006 등) 이 보이는 동안은 몸짓 (sink._gesture_hold)
                        s._gesture_mark, s._gesture_ended = (s.now(), False), False
                self.poll()
                if self.job is job and not deferred:
                    self.job = None
                    valid = type(code) is int
                    ok = valid and code == 0 and failure is None
                    late = (not ok and motion and not job.get('quiet') and 'before' in job
                            and (failure == 'TIMEOUT' or valid and code == 3104 and failure is None))
                    if late:
                        # 회신만 늦음: 몸 상태값으로 확인한다 (CONFIRM_S). 그동안 정지 재발행 · StopMove 를 미루는 「실행 중」 과 같고
                        # 결과는 RUNNING 그대로 (_confirm 이 BODY_CONFIRMED · TIMEOUT 으로 끝냄)
                        self.executing = dict(job, generation=s.generation, accepted_at=s.now(), unconfirmed=True,
                                              deadline=s.now()+CONFIRM_S, sdk_code=code if valid else None)
                    elif not ok and not job.get('quiet'):
                        s._urgent = True
                        s._stop_requested.set()
                    elif job['action'] in EXECUTION_MAX_S and job.get('hold', True):
                        # 잠금 없는 걷기 모드 바꾸기 (hold=False) 는 SDK 접수로 끝난다: 끝을 알릴 정지 세대가 없어 「실행 중」 으로
                        # 남기면 60 s 동안 조종 · 되돌리기가 BUSY 로 막힌다
                        self.executing = dict(job, generation=s.generation, accepted_at=s.now(),
                            deadline=s.now()+EXECUTION_MAX_S[job['action']],
                            sequence=s._posture_sample().get('sequence', -1))
                    if not late:
                        self.report(job['request_id'], job['action'], 'SUCCEEDED' if ok else 'FAILED',
                                    'SDK_ACCEPTED' if ok else failure or (SDK_REASONS.get(code, 'SDK_REJECTED') if valid else 'SDK_REJECTED'),
                                    code if valid else None, mode=mode, enabled=enabled)
