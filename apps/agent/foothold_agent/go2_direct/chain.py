"""앞 단계 하나로 이어 하는 앱 동작 (팀장 12/01 00:09 「어느 모드에서든 앱 동작 · 동작 명령은 다 된다」).

지금 자세에서 바로 안 되는 단추를 거절하지 않고 먼저 세운 뒤 한다:
  순정  엎드림 + 서서 하는 동작 -> 일어서기 (자세 일감) -> 동작
        앉음   + 서서 하는 동작 · 엎드리기 -> RiseSit -> 동작 · 엎드리기,  앉음 + 일어서기 -> RiseSit
  START 감쇠 (엎드림) + 실행기 동작 -> START+UP -> 동작,  개 앉기 + 동작 · 엎드리기 -> R1+B (RiseSit) -> 동작 · 엎드리기
        감쇠 + 엎드리기 -> 키를 보내지 않음 (실행기 L2+A 는 감쇠에서 일어선다) · SUCCEEDED ALREADY_LYING
각 단계는 기존 길 (자세 일감 · Actions.request · Actions.runner) 과 그 관문을 그대로 지난다. 다음 단계는 상태
(순정 자세 표본 · 실행기 phase) 로 앞 단계 끝을 본 뒤에만 낸다 (RPC 접수만으로 넘어가지 않음). 마지막 단계는 사용자의
요청 번호로 내므로 결과 · 실행기 응답 처리는 한 번에 한 길과 같다.
앱 STOP · 조종권 · 리모컨 · 조종 입력 · 시간 초과면 그 자리에서 멈춘다. 위험 동작 (DANGEROUS) 은 잇지 않는다.
모드 넘김 (순정 <-> START) 은 하지 않는다 (팀장 12/01 00:36 · SF-02 그대로): 앱 단추 일곱 (앉기 · 일어서기 · 엎드리기 ·
기지개 · 악수 · 하트 · 인사) 은 순정에서는 펌웨어로, START · AME2 에서는 실행기 키 (app_input.cpp action_table) 로 바로 한다.
"""
from .actions import LOWLEVEL, settled

STEP_S = 20.   # 한 단계 (기다림 + 실행) 상한
# 실행기 키 단계가 시작될 수 있는 phase (runner.cpp: 감쇠 · 순정에서 START+UP, 개 앉기에서 R1+B, 동작은 정책에서만)
KEY_FROM = {'StandUp': ('damping', 'high'), 'RiseSit': ('dog_sitting',)}
SITTING = ('SITTING',)
# 이어 하는 앱 단추 (보여 주는 동작). 위험 동작 · 걷기 설정 · 복구 (RecoveryStand · BalanceStand · StopMove) 는 넣지 않는다:
# 엎드린 로봇을 그런 요청이 깨우지 않는다 (test_go2_resting_stop).
SHOW = frozenset({'Sit', 'Hello', 'Heart', 'Stretch', 'Content', 'Dance1', 'Dance2', 'Scrape', 'Greet'})


class Chain:
    def __init__(self, sink):
        self.sink = sink
        self.job = None
        self.hold_generation = None

    @property
    def active(self):
        return self.job is not None

    # ---- 계획 ----
    def plan_factory(self, kind, name):
        """순정: 앞 단계 목록 (마지막이 사용자 단계) 또는 None (예전 길 그대로)."""
        sample = self.sink._posture_sample()
        state = sample.get('state')
        sitting = state in SITTING or sample.get('mode') == 10
        if kind == 'posture':
            if not sitting:
                return None
            return [('action', 'RiseSit')] if name == 'stand_up' else [('action', 'RiseSit'), ('posture', name)]
        if name == 'StandDown':   # 앱 동작 단추 「엎드리기」: 앉음이면 자세 엎드리기와 같이 먼저 일어선다 (Codex 12/08 막음 2)
            return [('action', 'RiseSit'), ('action', 'StandDown')] if sitting else None
        if name not in SHOW:   # Greet 는 순정에서 SDK Scrape 로 (actions.FACTORY_SDK · 12/07)
            return None
        if state == 'LYING':
            return [('posture', 'stand_up'), ('action', name)]
        if sitting and name != 'Sit':
            return [('action', 'RiseSit'), ('action', name)]
        return None

    def plan_start(self, kind, name):
        """START: 실행기 키 단계 목록 또는 None. 'noop' 이면 아무것도 보내지 않고 끝."""
        s = self.sink
        status = s.runner.status() if s.runner is not None else None
        phase = status['phase'] if status is not None else None
        key = ('StandUp' if name == 'stand_up' else 'StandDown') if kind == 'posture' else name
        if key not in ('StandUp', 'StandDown') and not (key in SHOW and key in LOWLEVEL):
            return None
        if phase == 'damping':
            if key == 'StandDown':
                return 'noop'
            if key not in ('StandUp', 'Damp', 'RiseSit'):
                return [('key', 'StandUp'), ('key', key)]
        if phase == 'dog_sitting' and key not in ('Sit', 'RiseSit', 'Damp'):
            return [('key', 'RiseSit')] if key == 'StandUp' else [('key', 'RiseSit'), ('key', key)]
        return None

    # ---- 시작 · 멈춤 ----
    def start(self, kind, request_id, name, lease, steps, *, params=None, confirmed=False, hold=True):
        """Caller owns the lock and has passed the request's normal gates."""
        s = self.sink
        self.job = dict(kind=kind, request_id=request_id, name=name, lease=lease, params=params or {},
                        confirmed=confirmed, steps=steps, index=0, sent=False, deadline=s.now() + STEP_S, hold=hold)
        self._report_user('RUNNING', 'PREPARING')

    def cancel(self, reason='STOPPED'):
        if self.job is not None:
            self._end('FAILED', reason)

    def stop(self, generation):
        """서버 정지 묶음. 이 일의 정지 (core_hold 번호) 되풀이면 참 (이어 간다), 아니면 멈춘다."""
        if self.job is None:
            return False
        if type(generation) is int and generation == self.hold_generation:
            return True
        self.cancel()
        return False

    def _end(self, status, code):
        self._report_user(status, code)
        self.job = None
        self.hold_generation = None

    def _report_user(self, status, code):
        j = self.job
        value = dict(request_id=j['request_id'], status=status, code=code, sdk_code=None)
        if j['kind'] == 'posture':
            self.sink.posture_result = dict(value, action=j['name'])
        else:
            self.sink.actions.report(j['request_id'], j['name'], status, code)

    # ---- 한 주기 (drain, 잠금 안) ----
    def refresh(self):
        j = self.job
        if j is None:
            return
        s = self.sink
        from .sink import ZERO
        abort = ('STOPPED' if s._operator_stop else
                 'AUTHORITY_LOST' if not s.posture_authorized(j['lease']) else
                 'REMOTE_ACTIVE' if s._remote_active() else
                 'MOVING' if s.pending != ZERO else None)
        if abort:
            return self._end('FAILED', abort)
        if j.get('mirror'):
            # 순정 앉음 + 일어서기 = RiseSit 동작 일감: 그 결과를 자세 결과 칸에 옮긴다
            r = s.actions.result
            if r is not None and r['request_id'] == j['request_id'] and r['status'] != 'RUNNING':
                self._end(r['status'], r['code'])
            return
        kind, name = j['steps'][j['index']]
        if j['sent']:
            result = self._result(kind, j['step_id'])
            if result is not None and result['status'] not in ('RUNNING', 'SUCCEEDED'):
                return self._end(result['status'], result['code'])   # 거절 · 실패는 끝을 기다리지 않는다 (검토 P1)
            if result is None or result['status'] == 'RUNNING' or not self._settled(kind, name):
                if s.now() >= j['deadline']:
                    self._end('FAILED', 'PREP_TIMEOUT')
                return
            j['index'] += 1
            j['sent'] = False
            j['deadline'] = s.now() + STEP_S
            kind, name = j['steps'][j['index']]
        if not self._ready(kind, name):
            if s.now() >= j['deadline']:
                self._end('FAILED', 'PREP_TIMEOUT')
            return
        last = j['index'] == len(j['steps']) - 1
        if last:
            # 마지막 단계는 사용자 번호로: 그 길의 결과가 곧 사용자 결과
            generation = self.hold_generation
            if j['kind'] == 'posture' and kind == 'action':
                j['mirror'] = True
            else:
                self.job = self.hold_generation = None
            self._send(kind, name, j, j['request_id'], generation, user=True)
            return
        step_id = f"{j['request_id'][:100]}~{j['index'] + 1}"
        j['step_id'], j['sent'] = step_id, True
        self._send(kind, name, j, step_id, self.hold_generation, user=False)
        if j.get('key_result') is not None and j['key_result'][0] != 'SUCCEEDED':
            return self._end(*j['key_result'])
        self._report_user('RUNNING', 'PREPARING')

    def _send(self, kind, name, j, request_id, generation, *, user):
        s = self.sink
        if kind == 'posture':
            s._posture_request(request_id, name, j['lease'], plan=False, hold=j.get('hold', True))
        elif kind == 'action':
            params = j['params'] if user else {}
            if s.actions.request(request_id, name, params, j['lease'], j['confirmed'] if user else False, plan=False,
                                 hold=j.get('hold', True)):
                if type(generation) is int and s.actions.job is not None:
                    s.actions.job['hold_stop_generation'] = generation
        else:
            pair = s.gait.stand_up_key if name == 'StandUp' else None
            status, code = s.actions.runner(request_id, name, j['lease'], j['confirmed'] if user else False, key=pair)
            j['key_result'] = (status, code)
            j['key_status'] = dict(request_id=request_id, status=status, code=code)
            if user:
                if j['kind'] == 'posture':
                    s.posture_result = dict(request_id=request_id, action=j['name'], status=status, code=code, sdk_code=None)
                else:
                    s.actions.report(request_id, j['name'], status, code)

    def _result(self, kind, step_id):
        s = self.sink
        if kind == 'key':
            return self.job.get('key_status')
        r = s.posture_result if kind == 'posture' else s.actions.result
        return r if r is not None and r['request_id'] == step_id else None

    def _ready(self, kind, name):
        s = self.sink
        if s.actions.busy or s._posture is not None:
            return False
        if kind == 'key':
            status = s.runner.status() if s.runner is not None else None
            return status is not None and status['phase'] in KEY_FROM.get(name, ('policy',))
        if kind == 'posture':
            sample = s._posture_sample()
            return settled(sample) and s._posture_start_allowed(sample, name)
        return s.actions.reason(self.job['lease'], name, False) is None

    def _settled(self, kind, name):
        s = self.sink
        if kind == 'key':   # 앞 단계 키 (StandUp · RiseSit) 는 정책 (서서 걷기) 으로 돌아와야 끝
            status = s.runner.status() if s.runner is not None else None
            return status is not None and status['phase'] == 'policy'
        if not (not s.actions.busy and s._posture is None):
            return False
        if (kind, name) in (('action', 'RiseSit'), ('posture', 'stand_up')):
            # 일어서기 앞 단계는 몸이 섰을 때 (자세 STANDING) 끝. SDK 접수만으로 다음 동작 (StandDown 등) 을 내지 않는다
            # (Codex 12/08 15:08 막음 2: RiseSit 0 뒤 계속 앉아 있는데 StandDown). 시한 (STEP_S) 넘으면 PREP_TIMEOUT 실패
            return s._posture_sample().get('state') == 'STANDING'
        return True
