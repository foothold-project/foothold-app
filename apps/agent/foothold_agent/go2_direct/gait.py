"""걷기 모드 요청 하나 (계약 apps/contracts AgentGait · GaitResult · GaitState, PR #525).

길 (멈춰 있을 때만, 실기 0 회):
  순정 (FACTORY, START 표시 파일 없음)
    classic -> 순정 SDK ClassicWalk(True), sport -> ClassicWalk(False). 기존 동작 일감 (actions.py) 을 그대로 써서
    정지 · 서 있음 · 조종권 · STOP 취소 관문이 같다. SDK 접수가 끝 (SUCCEEDED · OK), 실제 걸음 바뀜 확인 아님.
    start -> 실행기 키 START+UP (StartPolicy, A7 11/29 팀장 17:41 「앱으로 바꿔도 리모컨과 같은 결과」).
      실행기는 Jetson 이 켜질 때 이미 순정으로 떠 있고, 앱 키를 그 주기 리모컨 키에 더한다: 리모컨 위+Start 와
      같은 runner start() 길과 관문 (LowState 신선도 · 기울기). 이쪽 관문: 조종권 · 정지 잠금 없음 · 앱 STOP 없음 ·
      서 있음 · 실측 정지 (순정 동작과 같음). 실행기는 앱 STOP 중이면 IGNORED stopped, 리모컨 쓰는 중이면 remote.
      보냄 RUNNING · RUNNER_SENT -> 실행기 STARTED 면 RUNNING · RUNNER_STARTED (이 요청의 회신) -> START 표시 파일이 있고 실행기 상태
      (0.2 초 안) 가 policy 면 SUCCEEDED · OK (표시 파일만으로는 아님: 서기 전에 생긴다).
      20 초 안에 안 붙으면 GAIT_TIMEOUT. 실행기 앱 입력 (FH_START_MOVE_PORT) 이 없으면 GAIT_UNSUPPORTED.
  START (LOWLEVEL, 실행기가 쥠)
    classic -> 실행기 키 START+RIGHT (ClassicWalk). 실행기가 멈춘 뒤 1 초를 다시 확인하고 앉아 순정 Classic 으로 넘긴다.
      보냄 RUNNING · RUNNER_SENT -> 실행기 STARTED 면 RUNNING · RUNNER_STARTED -> 표시 파일이 사라지면 SUCCEEDED · OK.
    start -> 정책 중이면 그대로 SUCCEEDED · OK.
    sport -> GAIT_UNSUPPORTED: 「감쇠 뒤 순정 기본 걸음으로 서기」 키가 실행기에 없다 (C++ 남은 일).
  ame2 (팀장 11/30 16:10): 준비는 정해진 자리의 student 모델 파일 (policy/ame2.py · FH_AME2_MODEL) 로 정한다.
    파일이 없거나 입력 · 출력 꼴이 START 와 다르면 GAIT_NOT_READY (사람에게 「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」), GaitState.available 에도 없다.
    있으면 start 와 같은 길: 순정에서 실행기 키 START+DOWN (Ame2Policy, 리모컨 아래+Start 와 같은 키) -> 같은 회신 · 관문 · 성공 판정.
    가정: 실행기가 그 키로 student 를 START 와 같은 관측 · 행동으로 띄운다. 지금 C++ 실행기 (runner_cpp app_input.cpp
      action_table) 에는 이 키가 없어 묶음을 버린다 -> 20 초 뒤 GAIT_TIMEOUT (받은 척하지 않음). 실행기 쪽은 남은 일.
    START 중에는 이미 ame2 면 SUCCEEDED · OK, start <-> ame2 를 실행기 안에서 바로 바꾸는 키는 없어 GAIT_UNSUPPORTED.
"""

GAITS = ('classic', 'sport', 'start', 'ame2')
RUNNER_KEY = ('START+RIGHT', 'ClassicWalk')
DEADLINE_S = 20.   # 실행기 넘김 (앉기 2 초 · 모드 선택 · 다시 서기 · 걸음 선택) 상한
# 동작 일감 코드 -> 계약 GaitRejectCode. 나머지 SDK 실패는 GAIT_SDK_ERROR.
ACTION_CODES = {
    'SDK_ACCEPTED': 'OK', 'MOVING': 'GAIT_MOVING', 'STALE_STATE': 'GAIT_MOVING',
    'STANDING_REQUIRED': 'GAIT_NOT_STANDING', 'BUSY': 'GAIT_BUSY', 'DUPLICATE': 'GAIT_BUSY', 'START_ACTIVE': 'GAIT_BUSY',
    'NOT_AUTHORIZED': 'GAIT_LEASE_LOST', 'AUTHORITY_LOST': 'GAIT_LEASE_LOST', 'TIMEOUT': 'GAIT_TIMEOUT',
    'STOPPED': 'GAIT_CANCELLED', 'UNSUPPORTED': 'GAIT_UNSUPPORTED',
}
START_KEY = ('START+UP', 'StartPolicy')
AME2_KEY = ('START+DOWN', 'Ame2Policy')   # 리모컨 아래+Start (policy/run.py). C++ 실행기 action_table 에 아직 없음
POLICY_KEYS = {'start': START_KEY, 'ame2': AME2_KEY}
RUNNER_REASONS = {'stopped': 'GAIT_LATCHED', 'not_stopped': 'GAIT_MOVING', 'remote': 'GAIT_BUSY', 'busy': 'GAIT_BUSY', 'phase': 'GAIT_NOT_STANDING'}


def valid(request_id, gait):
    return isinstance(request_id, str) and 1 <= len(request_id) <= 128 and gait in GAITS


class Gait:
    def __init__(self, sink, ame2=None):
        from ..policy.ame2 import Ame2Model
        self.sink = sink
        self.result = None
        self.pending = None   # dict(request_id, gait, route='factory' | 'runner', deadline)
        self.ame2 = ame2 if ame2 is not None else Ame2Model.from_env()
        self.policy = None    # 앱 키로 띄운 저수준 정책 (start · ame2). START 가 끝나면 None (실행기 상태로는 구분 안 됨)

    def _report(self, request_id, gait, status, code, sdk_code=None):
        self.result = dict(request_id=request_id, gait=gait, status=status, code=code, sdk_code=sdk_code)
        if code == 'GAIT_NOT_READY':   # 계약 GaitResult.message: 이 코드에만 정본 문구, 다른 코드는 칸 없음 (= null)
            from ..policy.ame2 import NOT_READY_TEXT
            self.result['message'] = NOT_READY_TEXT

    def request(self, request_id, gait, lease, *, moving, latched):
        """한 요청. 참이면 순정 동작 일감이 잡혔다 (부르는 쪽이 Core 를 정지로 묶는다, 동작 요청과 같음).
        정지 잠김이면 어느 길이든 아무것도 시작하지 않는다 (SF-02: 넘김 키는 몸을 다시 세운다)."""
        from .sink import start_active
        s = self.sink
        with s._lock:
            if self.pending is not None:
                self.refresh()
            code = ('GAIT_LATCHED' if latched or s.latched else
                    'GAIT_NOT_READY' if gait == 'ame2' and not self.ame2.ready else
                    'GAIT_LEASE_LOST' if not s.posture_authorized(lease) else
                    'GAIT_BUSY' if self.pending is not None else
                    'GAIT_MOVING' if moving else None)
            if code is None and not start_active():
                self.policy = None
                if gait in POLICY_KEYS:
                    code = ('GAIT_UNSUPPORTED' if s.runner is None else
                            'GAIT_LATCHED' if s._operator_stop else self._still_standing())
                    if code is None:
                        try:
                            s.runner.key(*POLICY_KEYS[gait], request_id)
                        except OSError:
                            self._report(request_id, gait, 'FAILED', 'GAIT_SDK_ERROR')
                            return False
                        self.pending = dict(request_id=request_id, gait=gait, route='start_key', deadline=s.now()+DEADLINE_S)
                        self._own(self.pending, 'RUNNING', 'RUNNER_SENT')
                        # Codex r3 P1 #3: 넘김 동안 화면 조종 0 (sink.movement_reason · drain), 끝난 뒤 손 뗌 한 번
                        s._wait_operator_neutral = True
                        return False
                else:
                    queued = s.actions.request(request_id, 'ClassicWalk', {'enabled': gait == 'classic'}, lease, False)
                    self.pending = dict(request_id=request_id, gait=gait, route='factory', deadline=None)
                    self.refresh()
                    return queued
            elif code is None:
                status = s.runner.status() if s.runner is not None else None
                if gait in POLICY_KEYS:
                    policy = status is not None and status['phase'] == 'policy'
                    if policy and (self.policy or 'start') == gait:
                        self._report(request_id, gait, 'SUCCEEDED', 'OK')
                        return False
                    # 실행기 안에서 START <-> AME-2 를 바로 바꾸는 키는 없다 (classic 으로 나간 뒤 고른다)
                    code = 'GAIT_UNSUPPORTED' if s.runner is None or policy else 'GAIT_BUSY'
                elif gait == 'sport' or s.runner is None:
                    code = 'GAIT_UNSUPPORTED'
                elif s.actions.busy or s._posture is not None:
                    code = 'GAIT_BUSY'
                else:
                    try:
                        s.runner.key(*RUNNER_KEY, request_id)
                    except OSError:
                        self._report(request_id, gait, 'FAILED', 'GAIT_SDK_ERROR')
                        return False
                    self.pending = dict(request_id=request_id, gait=gait, route='runner', deadline=s.now()+DEADLINE_S)
                    self._own(self.pending, 'RUNNING', 'RUNNER_SENT')
                    return False
            self._report(request_id, gait, 'REJECTED', code)
            return False

    def _still_standing(self):
        """순정 동작 일감 (Actions.reason) 과 같은 실측 관문: 명령 · 경사 속도 0, 몸 정지, 서 있음."""
        s = self.sink
        sample = s._posture_sample()
        return ('GAIT_MOVING' if sample.get('sequence', -1) < 0 or s.pending != (0., 0., 0.)
                or s._ramp_velocity != (0., 0., 0.) or not sample['still'] else
                'GAIT_NOT_STANDING' if sample['state'] != 'STANDING' else None)

    def runner_pending(self):
        return self.pending is not None and self.pending['route'] == 'runner'

    def start_key_pending(self):
        p = self.pending   # 한 번만 읽는다: 다른 스레드가 사이에 지울 수 있다
        return p is not None and p['route'] == 'start_key'

    def start_key_target(self):
        """넘기는 중인 걸음 이름 (화면 글용, 조정 15:51: AME-2 로 갈 때도 「START 로」 가 나왔음). 넘기는 중이 아니면 None."""
        p = self.pending
        return ('AME-2' if p['gait'] == 'ame2' else 'START') if p is not None and p['route'] == 'start_key' else None

    def cancel(self):
        """실행기 넘김을 끊었다 (앱 STOP · 조종권 회수). 실행기 쪽은 정지 묶음이 다시 서기를 지운다."""
        p = self.pending
        if p is not None and p['route'] in ('runner', 'start_key'):
            self.pending = None
            self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_CANCELLED')

    def _own(self, p, status, code):
        # 결과 칸은 하나라 다른 요청의 거절이 덮을 수 있다: 이 요청의 진행은 pending 에 따로 둔다 (Codex pr550 M7).
        p['code'] = code
        self._report(p['request_id'], p['gait'], status, code)

    def runner_ack(self, ack):
        p = self.pending
        if p is None or p['route'] not in ('runner', 'start_key') or ack.get('request_id') != p['request_id']:
            return
        if p.get('code') != 'RUNNER_SENT':
            return
        if ack['result'] == 'STARTED':
            self._own(p, 'RUNNING', 'RUNNER_STARTED')
        else:
            self.pending = None
            self._report(p['request_id'], p['gait'], 'REJECTED', RUNNER_REASONS.get(ack.get('reason'), 'GAIT_NOT_STANDING'))

    def refresh(self):
        """동작 일감 결과 · 실행기 넘김 끝을 걷기 결과로 옮긴다 (상태 보고마다)."""
        from .sink import start_active
        p = self.pending
        if p is None:
            return self.result
        if p['route'] == 'factory':
            r = self.sink.actions.result
            if r is not None and r['request_id'] == p['request_id']:
                if r['status'] == 'RUNNING':
                    self._report(p['request_id'], p['gait'], 'RUNNING', 'STARTED')
                else:
                    code = ACTION_CODES.get(r['code'], 'GAIT_SDK_ERROR')
                    status = 'SUCCEEDED' if code == 'OK' else r['status']
                    self._report(p['request_id'], p['gait'], status, code, r.get('sdk_code'))
                    self.pending = None
            elif not self.sink.actions.busy:
                # 일감 결과를 다른 요청이 덮었고 일감도 끝났다: 결과를 모르니 끝난 척하지 않는다.
                self.pending = None
                self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_CANCELLED')
        elif p['route'] == 'start_key':
            # Codex A7 P2 #4 (90ab940f): the START marker appears when the runner takes low-level control,
            # before it stands and enters policy. Success is a fresh runner status (0.2 s) in policy, the
            # same test as the already-in-START path; an interrupted stand-up runs into GAIT_TIMEOUT.
            # Codex r3 P2: 이 요청의 STARTED 회신도 있어야 한다. 앱 키가 떨어지고 리모컨이 START 를 붙인 경우를
            # 이 요청의 성공으로 적지 않는다 (그러면 마감까지 기다려 GAIT_TIMEOUT).
            status = self.sink.runner.status() if start_active() and self.sink.runner is not None else None
            if p.get('code') == 'RUNNER_STARTED' and status is not None and status['phase'] == 'policy':
                self.pending = None
                self.policy = p['gait']
                self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
            elif self.sink._operator_stop:
                self.cancel()
            elif self.sink.now() >= p['deadline']:
                self.pending = None
                self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        elif self.sink._operator_stop:
            self.cancel()
        elif not start_active() and p.get('code') == 'RUNNER_STARTED':
            self.pending = None
            self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
        elif self.sink.now() >= p['deadline']:
            self.pending = None
            self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        return self.result

    def state(self):
        """지금 모드 · 고를 수 있는 모드. 순정 SDK 는 지금 걸음을 읽어 주지 않아 순정 중에는 모름 (None)."""
        from .sink import start_active
        s = self.sink
        if not start_active():
            self.policy = None
            if s.runner is None:
                return dict(gait=None, available=['classic', 'sport'])
            return dict(gait=None, available=['classic', 'sport', 'start'] + (['ame2'] if self.ame2.ready else []))
        status = s.runner.status() if s.runner is not None else None
        policy = self.policy or 'start'
        return dict(gait=policy if status is not None and status['phase'] == 'policy' else None,
                    available=['classic', policy] if s.runner is not None else [])
