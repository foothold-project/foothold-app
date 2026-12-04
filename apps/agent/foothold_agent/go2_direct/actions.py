"""One-shot high-level SDK trial, on the existing output worker and STOP lane.

No SDK imports here. RPC timeout is configured by SportBoundary (.10 s); the
watcher also cancels jobs while a broken/blocked SDK is still in flight. A zero
return is SDK acceptance, never evidence that the physical motion completed.
"""
import math
from collections import deque

ACTIONS = frozenset('Damp BalanceStand StopMove StandUp StandDown RecoveryStand Euler Sit RiseSit SpeedLevel Hello Stretch Content Dance1 Dance2 SwitchJoystick Pose Scrape FrontFlip FrontJump FrontPounce Heart StaticWalk TrotRun EconomicGait LeftFlip BackFlip HandStand FreeWalk FreeBound FreeJump FreeAvoid ClassicWalk WalkUpright CrossStep AutoRecoverySet AutoRecoveryGet SwitchAvoidMode CheckMode SelectMode Greet'.split())
# 순정 SDK 번호가 없는 동작: START 실행기에서만 (순정에서는 FACTORY_UNSUPPORTED · 번호를 지어내지 않음)
NO_FACTORY = frozenset({'Greet'})
# 순정에서는 같은 이름의 SDK 가 없는 앱 동작을 순정 SportClient 동작으로 부른다 (팀장 최상위 규칙 12/01 00:09 「어떤 모드든
# 앱 동작 · 음성 명령 모두 가능, 모드 때문에 안 됨 금지」 · 12/04 순정 Sports 에서 「인사해」 가 FACTORY_UNSUPPORTED).
# 인사 (Greet) = 순정 Hello (1016, 앞발 들어 인사). 번호를 지어내지 않는다: SportBoundary 는 여전히 Greet 이름을 만들지 않는다.
# 결과의 action 이름은 앱 이름 (Greet) 그대로. START · AME2 는 실행기 키 (LOWLEVEL Greet L1+A) 그대로.
FACTORY_SDK = {'Greet': 'Hello'}
FACTORY_REJECT = NO_FACTORY - set(FACTORY_SDK)
# SDK 수락 뒤 몸이 실제로 끝날 때까지 (아래 executing 추적) 결과를 RUNNING 으로 두는 보여 주는 동작 (Codex 12/04 음성 인사 반려 2):
# 서버 음성 주인은 RUNNING 이 끝나야 조종권을 돌려준다. 걷기 설정 · 자세 · 조회는 지금처럼 수락이 곧 결과.
TRACKED = frozenset({'Hello', 'Heart', 'Stretch', 'Greet', 'Scrape', 'Content', 'Dance1', 'Dance2'})
FLAGS = frozenset('SwitchJoystick Pose HandStand FreeBound FreeJump FreeAvoid ClassicWalk WalkUpright CrossStep AutoRecoverySet'.split())
DANGEROUS = frozenset('FrontFlip LeftFlip BackFlip FrontJump FrontPounce HandStand WalkUpright FreeJump FreeBound Damp'.split())
# 저수준 (START) 제어 중 받는 동작 → START 실행기 리모컨 키. apps/contracts LowlevelAction 과 같아야 한다
# (팀장 11/26 08:01 · 동작표 action-table-1126 「저수준」 열). 나머지는 LOWLEVEL_UNSUPPORTED. 실행기 쪽 규약: runner_cpp/APP-MOVES.md
LOWLEVEL = {'Sit': 'R1+B', 'RiseSit': 'R1+B', 'StandDown': 'L2+A', 'Stretch': 'R2+A',
            'Hello': 'R2+B', 'Heart': 'R2+Y', 'Damp': 'L2+B', 'Greet': 'L1+A'}
# START 중에도 순정 SDK 로 보내는 읽기 전용 조회 (apps/contracts LowlevelQuery · 팀장 11/26 10:19 · #498)
LOWLEVEL_QUERY = frozenset({'CheckMode', 'AutoRecoveryGet'})
TIMEOUT_S = 2.
# Firmware does not report action completion. Bound the accepted-motion wait
# generously, then resume ordinary STOP retries. StandUp/StandDown retain their
# existing posture/STOP behavior; configuration/read-only RPCs never defer STOP.
EXECUTION_MAX_S = {action: 60. for action in ACTIONS - FACTORY_REJECT - frozenset(
    'StandUp StandDown StopMove SpeedLevel SwitchJoystick AutoRecoverySet AutoRecoveryGet SwitchAvoidMode CheckMode SelectMode'.split())}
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


class Actions:
    def __init__(self, sink):
        self.sink = sink
        self.job = None
        self.inflight = False
        self.executing = None
        self.result = None
        self.seen = deque(maxlen=256)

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
                'FACTORY_UNSUPPORTED' if action in FACTORY_REJECT else
                'NOT_AUTHORIZED' if not s.posture_authorized(lease) else
                'STALE_STATE' if sample.get('sequence', -1) < 0 else
                'MOVING' if s.pending != (0., 0., 0.) or s._ramp_velocity != (0., 0., 0.) or not sample['still'] else
                'CONFIRM_REQUIRED' if action in DANGEROUS and confirmed is not True else
                'STANDING_REQUIRED' if action in DANGEROUS and sample['state'] != 'STANDING' else
                'STANDING_REQUIRED' if s._lying_or_sitting(sample)
                    and (action in EXECUTION_MAX_S or action == 'StopMove')
                    and not (action == 'RiseSit' and sample.get('sitting_settled', False)) else None)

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
                  # 잠금 중 (연결 종료 · 출력 고장 · 「조종 시작」 전) 에는 키를 보내지 않는다: 일어서기 관문 (sink C1) 과 같은 규칙
                  'LATCHED' if s.latched else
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

    def request(self, request_id, action, params, lease, confirmed=False, *, moving=False, plan=True):
        """plan=False: chain.py 의 한 단계 (다시 계획하지 않음)."""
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
                    self.report(request_id, action, *self.runner(request_id, action, lease, confirmed))
                    return False
                reason = ('FACTORY_UNSUPPORTED' if action in FACTORY_REJECT else
                          'BUSY' if self.job is not None or self.inflight or s._posture is not None else
                          'DUPLICATE' if (lease, request_id) in self.seen else
                          'BUSY' if self.executing is not None else
                          'MOVING' if moving else self.reason(lease, action, confirmed))
            except (ValueError, TypeError):
                reason, args = 'INVALID_ARGUMENTS', ()
            if reason == 'STANDING_REQUIRED' and plan:
                steps = s.chain.plan_factory('action', action)
                if steps is not None:
                    return s._chain_request('action', request_id, action, lease, steps, params=params, confirmed=confirmed)
            if reason:
                self.report(request_id, action, 'REJECTED', reason)
                return False
            self.seen.append((lease, request_id))
            # START 중 조회는 묻기만 한다. 로봇은 실행기가 쥐고 있으니 순정 정지를 앞에 보내지 않는다 (app-lx 안 · 팀장 확인 전).
            quiet = start_active() and action in LOWLEVEL_QUERY
            if not quiet:
                s._hold()
                s._posture_stop_only = True
            self.job = dict(request_id=request_id, action=action, args=args, quiet=quiet,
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
                self._tracked_end(active, 'FAILED', reason if reason == 'STOPPED' else 'MOTION_INTERRUPTED')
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

    def _tracked_end(self, active, status, code):
        # 수락 뒤 추적이 끝남: RUNNING 이던 같은 요청의 결과만 끝 상태로 (다른 요청 결과를 덮지 않음)
        r = self.result
        if active.get('action') in TRACKED and r is not None and r['request_id'] == active['request_id'] and r['status'] == 'RUNNING':
            self.report(active['request_id'], active['action'], status, code, r.get('sdk_code'))

    def poll(self):
        with self.sink._lock:
            active = self.executing
            if active is not None:
                s = self.sink
                if (s.generation != active['generation'] or s._closed.is_set()
                        or not s.posture_authorized(active['lease'])):
                    self.cancel('AUTHORITY_LOST')
                elif s.now() >= active['deadline']:
                    self.executing = None
                    self._tracked_end(active, 'SUCCEEDED', 'SDK_ACCEPTED')
                    # Wake even a lane that had no pre-action STOP attempt.
                    s._stop_requested.set()
                elif (s._measured_stop(active['generation']) and
                      s._posture_sample().get('sequence', -1) > active['sequence']):
                    # Acceptance is not completion. Only a newer measured stop
                    # (existing identity/generation/freshness gates) ends early.
                    self.executing = None
                    self._tracked_end(active, 'SUCCEEDED', 'SDK_ACCEPTED')
            if self.job is not None:
                if self.sink.now() >= self.job['deadline']:
                    self.cancel('TIMEOUT')
                elif not self.sink.posture_authorized(self.job['lease']):
                    self.cancel('AUTHORITY_LOST')

    def step(self):
        s = self.sink
        with s._lock:
            self.poll()
            job = self.job
            if job is None or self.inflight:
                return
            reason = self.reason(job['lease'], job['action'], job['confirmed'])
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
        motion = False
        try:
            rpc = getattr(s.client, FACTORY_SDK.get(job['action'], job['action']))
            # Lookup may initialize an SDK wrapper; STOP during it cancels the call.
            # 마지막 대조와 SDK 진입을 한 원자 구간으로 (Codex 12/04 음성 인사 반려 4: 대조 직후 · 진입 전 사람 STOP 이 끼면
            # STOP 뒤에 옛 동작이 SDK 에 들어감). _lock 과 진입 관문 (sdk_entry) 을 쥔 채 대조하고, SDK 함수의 첫 프레임이
            # 열리는 순간 (_enter_sdk) 둘 다 놓는다. STOP · 취소 (actions.stop · cancel, 모두 _lock) 는 대조 전 (버림) 아니면
            # 진입 뒤 (나간 동작은 executing 취소 · 비상 StopMove) 둘 중 하나다. RPC 가 도는 동안에는 쥐지 않는다.
            s._lock.acquire()
            try:
                if self.job is not job:
                    s._lock.release()
                    return
                reason = self.reason(job['lease'], job['action'], job['confirmed'])
                if reason:
                    self.cancel(reason)
                    s._lock.release()
                    return
                motion = job['action'] in EXECUTION_MAX_S or job['action'] in ('StandUp', 'StandDown')
                if motion:
                    s._motion_inflight = True
                # 래퍼 (SportBoundary) 가 아니라 드라이버 함수에 관문을 건다 (Codex 12/04 13 차: 래퍼 첫 프레임에서 잠금을 놓으면
                # 래퍼 안 · 드라이버 앞에서 사람 STOP 이 끼어 취소된 동작이 드라이버에 들어감). 권한 만료는 여기서 PermissionError.
                resolve = getattr(type(s.client), 'resolve', None)
                driver = resolve(s.client, FACTORY_SDK.get(job['action'], job['action'])) if resolve is not None else None
                if driver is not None:
                    rpc = driver
                gate = getattr(s, 'sdk_entry', None)
                if gate is not None:
                    gate.acquire()
            except BaseException:
                s._lock.release()
                raise
            if gate is not None:
                value = s._enter_sdk(rpc, *job['args'], also=s._lock)
            else:
                s._lock.release()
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
                self.poll()
                if self.job is job:
                    self.job = None
                    valid = type(code) is int
                    ok = valid and code == 0 and failure is None
                    if not ok and not job.get('quiet'):
                        s._urgent = True
                        s._stop_requested.set()
                    elif job['action'] in EXECUTION_MAX_S:
                        self.executing = dict(job, generation=s.generation,
                            deadline=s.now()+EXECUTION_MAX_S[job['action']],
                            sequence=s._posture_sample().get('sequence', -1))
                    tracking = ok and self.executing is not None and self.executing['request_id'] == job['request_id'] \
                        and job['action'] in TRACKED
                    self.report(job['request_id'], job['action'], 'RUNNING' if tracking else 'SUCCEEDED' if ok else 'FAILED',
                                'SDK_ACCEPTED' if ok else failure or (SDK_REASONS.get(code, 'SDK_REJECTED') if valid else 'SDK_REJECTED'),
                                code if valid else None, mode=mode, enabled=enabled)
