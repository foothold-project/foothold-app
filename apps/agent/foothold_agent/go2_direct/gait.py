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
    classic -> 실행기 키 START+RIGHT (ClassicWalk), sport -> START+LEFT (FreeWalk). 실행기가 멈춘 뒤 1 초를 다시
      확인하고 앉아 순정으로 넘긴다. 보냄 RUNNING · RUNNER_SENT -> 실행기 STARTED 면 RUNNING · RUNNER_STARTED ->
      표시 파일이 사라지고 순정 SportModeState 로 확인되면 SUCCEEDED · OK (mai 11/30 23:45, 표시 파일만으로는 아님:
      실행기는 앉힌 채 순정으로 돌려줄 때 지운다). classic 은 error_code 2010 이고 서 있음, sport 는 error_code 100 이고
      서 있음 (2010 이 아닌 것만으로는 아님, reviewer). 20 초 안에 확인이 안 되면 GAIT_TIMEOUT.
    start -> START 정책 중이면 그대로 SUCCEEDED · OK. AME2 정책 중이면 GAIT_UNSUPPORTED (AME2 -> START 키 없음).
    ame2 -> AME2 정책 중이면 그대로 SUCCEEDED · OK (그 밖은 아래 GAIT_NOT_READY).
  ame2 -> GAIT_NOT_READY (student ONNX 받기 전).

걸음 칩 (state().gait, 서버로는 metrics.gait_mode): Go2 X 1.1.15 SportModeState 의 mode · gait_type 은 늘 0 이고
하위 모드를 가르는 값은 error_code 하나 (11/30 trace 조사). 2010 = 순정 Classic (리모컨 START+RIGHT · 실행기 넘김 직후
100 -> 2010, LEFT · RIGHT 로 100 복귀), 100 = 순정 Sports (Agile).
규칙 (팀장 12/01 00:30, 짐작 없음):
  순정: 2010 'classic' · 100 'sport' · 그 밖의 값은 None (모름) 이고 값이 바뀔 때 한 번 GO2_GAIT_UNKNOWN error_code=<n>.
  저수준: 실행기 상태 응답의 policy 칸 그대로 ('start' · 'ame2'). 칸이 없거나 모르는 이름이면 None (start 로 채우지 않음).
  끊김 · 신선한 상태 없음 (SportModeState · 실행기 상태 0.2 초): None.
"""

GAITS = ('classic', 'sport', 'start', 'ame2')
RUNNER_KEY = ('START+RIGHT', 'ClassicWalk')
RUNNER_KEYS = {'classic': RUNNER_KEY, 'sport': ('START+LEFT', 'FreeWalk')}   # runner_cpp/src/app_input.cpp
CLASSIC_STATE = 2010   # 순정 Classic 중 SportModeState.error_code (Go2 X 1.1.15 실측, 11/30 trace 조사)
SPORT_STATE = 100      # 순정 Sports (Agile) 중 error_code (GO2-SERVER-DRIVE.md Motion Services V2, 팀장 12/01 00:30)
FACTORY_GAITS = {CLASSIC_STATE: 'classic', SPORT_STATE: 'sport'}
DEADLINE_S = 20.   # 실행기 넘김 (앉기 2 초 · 모드 선택 · 다시 서기 · 걸음 선택) 상한
# 동작 일감 코드 -> 계약 GaitRejectCode. 나머지 SDK 실패는 GAIT_SDK_ERROR.
ACTION_CODES = {
    'SDK_ACCEPTED': 'OK', 'MOVING': 'GAIT_MOVING', 'STALE_STATE': 'GAIT_MOVING',
    'STANDING_REQUIRED': 'GAIT_NOT_STANDING', 'BUSY': 'GAIT_BUSY', 'DUPLICATE': 'GAIT_BUSY', 'START_ACTIVE': 'GAIT_BUSY',
    'NOT_AUTHORIZED': 'GAIT_LEASE_LOST', 'AUTHORITY_LOST': 'GAIT_LEASE_LOST', 'TIMEOUT': 'GAIT_TIMEOUT',
    'STOPPED': 'GAIT_CANCELLED', 'UNSUPPORTED': 'GAIT_UNSUPPORTED',
}
START_KEY = ('START+UP', 'StartPolicy')
AME2_KEY = ('START+DOWN', 'Ame2Policy')   # runner_cpp/src/app_input.cpp (12/01)
RUNNER_REASONS = {'stopped': 'GAIT_LATCHED', 'not_stopped': 'GAIT_MOVING', 'remote': 'GAIT_BUSY', 'busy': 'GAIT_BUSY', 'phase': 'GAIT_NOT_STANDING',
                  # AME-2 refusals (runner.cpp ame2_unready): no model, no pose / map source, stale pose or map
                  'not_loaded': 'GAIT_NOT_READY', 'no_map_source': 'GAIT_NOT_READY', 'pose_stale': 'GAIT_NOT_READY',
                  'map_stale': 'GAIT_NOT_READY'}


def valid(request_id, gait):
    return isinstance(request_id, str) and 1 <= len(request_id) <= 128 and gait in GAITS


class Gait:
    def __init__(self, sink):
        self.sink = sink
        self.result = None
        self.pending = None   # dict(request_id, gait, route='factory' | 'runner', deadline)
        self._unknown_code = None   # 마지막으로 기록한 모르는 error_code (바뀔 때만 다시 기록)

    def _report(self, request_id, gait, status, code, sdk_code=None):
        self.result = dict(request_id=request_id, gait=gait, status=status, code=code, sdk_code=sdk_code)

    def request(self, request_id, gait, lease, *, moving, latched):
        """한 요청. 참이면 순정 동작 일감이 잡혔다 (부르는 쪽이 Core 를 정지로 묶는다, 동작 요청과 같음).
        정지 잠김이면 어느 길이든 아무것도 시작하지 않는다 (SF-02: 넘김 키는 몸을 다시 세운다)."""
        from .sink import start_active
        s = self.sink
        if gait == 'ame2' and s.runner is not None and not start_active():
            return self._factory_ame2(request_id, lease, moving=moving, latched=latched)
        with s._lock:
            if self.pending is not None:
                self.refresh()
            running = self._running_policy() if start_active() else None
            code = ('GAIT_LATCHED' if latched or s.latched else
                    'GAIT_NOT_READY' if gait == 'ame2' and running != 'ame2' else
                    'GAIT_LEASE_LOST' if not s.posture_authorized(lease) else
                    'GAIT_BUSY' if self.pending is not None or s.chain.active else   # 이어 하기 도중 (검토 C2)
                    'GAIT_MOVING' if moving else None)
            if code is None and not start_active():
                if gait == 'start':
                    code = ('GAIT_UNSUPPORTED' if s.runner is None else
                            'GAIT_LATCHED' if s._operator_stop else self._still_standing())
                    if code is None:
                        try:
                            s.runner.key(*START_KEY, request_id)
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
                if gait == running:
                    self._report(request_id, gait, 'SUCCEEDED', 'OK')
                    return False
                if gait in ('start', 'ame2'):
                    code = ('GAIT_UNSUPPORTED' if s.runner is None or running is not None else 'GAIT_BUSY')
                elif s.runner is None:
                    code = 'GAIT_UNSUPPORTED'
                elif s.actions.busy or s._posture is not None:
                    code = 'GAIT_BUSY'
                else:
                    try:
                        s.runner.key(*RUNNER_KEYS[gait], request_id)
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

    def _factory_ame2(self, request_id, lease, *, moving, latched):
        """순정 -> AME-2: 실행기 키 START+DOWN (Ame2Policy, 리모컨 아래+Start 와 같은 길 · 12/01). 관문과 결과 길은
        start (START+UP) 와 같다: 조종권 · 잠금 없음 · 앱 STOP 없음 · 서 있음 · 실측 정지, 보냄 RUNNER_SENT -> STARTED 회신
        RUNNER_STARTED -> 표시 파일 + 실행기 상태 policy 면 OK. 실행기가 모델 · 자세 · 지도가 없어 거절하면 GAIT_NOT_READY."""
        s = self.sink
        with s._lock:
            if self.pending is not None:
                self.refresh()
            code = ('GAIT_LATCHED' if latched or s.latched or s._operator_stop else
                    'GAIT_LEASE_LOST' if not s.posture_authorized(lease) else
                    'GAIT_BUSY' if self.pending is not None else
                    'GAIT_MOVING' if moving else self._still_standing())
            if code is None:
                try:
                    s.runner.key(*AME2_KEY, request_id)
                except OSError:
                    self._report(request_id, 'ame2', 'FAILED', 'GAIT_SDK_ERROR')
                    return False
                self.pending = dict(request_id=request_id, gait='ame2', route='start_key', deadline=s.now()+DEADLINE_S)
                self._own(self.pending, 'RUNNING', 'RUNNER_SENT')
                s._wait_operator_neutral = True   # 넘김 동안 화면 조종 0, 끝난 뒤 손 뗌 한 번 (start 와 같음)
                return False
            self._report(request_id, 'ame2', 'REJECTED', code)
            return False

    def runner_pending(self):
        return self.pending is not None and self.pending['route'] == 'runner'

    def start_key_pending(self):
        p = self.pending   # 한 번만 읽는다: 다른 스레드가 사이에 지울 수 있다
        return p is not None and p['route'] == 'start_key'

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
            # 같은 묶음의 새 STOP 에 버린 키 (Codex r9 P3): 풀기도 같은 묶음이면 stopped:false. 이미 풀렸으니
            # 「잠금 풀기 필요」 (GAIT_LATCHED) 가 아니라 정지가 먼저라 취소된 것으로 알린다.
            code = ('GAIT_CANCELLED' if ack.get('reason') == 'stopped' and ack.get('stopped') is False else
                    RUNNER_REASONS.get(ack.get('reason'), 'GAIT_NOT_STANDING'))
            self._report(p['request_id'], p['gait'], 'REJECTED', code)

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
                self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
            elif self.sink._operator_stop:
                self.cancel()
            elif self.sink.now() >= p['deadline']:
                self.pending = None
                self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        elif self.sink._operator_stop:
            self.cancel()
        elif not start_active() and p.get('code') == 'RUNNER_STARTED' and self._confirmed(p['gait']):
            self.pending = None
            self._report(p['request_id'], p['gait'], 'SUCCEEDED', 'OK')
        elif self.sink.now() >= p['deadline']:
            self.pending = None
            self._report(p['request_id'], p['gait'], 'FAILED', 'GAIT_TIMEOUT')
        return self.result

    def _confirmed(self, gait):
        """실행기가 순정으로 돌려준 뒤 SportModeState 로 본 넘김 끝 (feedback 의 신선한 표본만, 없으면 아님)."""
        sample = self.sink._posture_sample()
        state = sample.get('motion_state')
        return FACTORY_GAITS.get(state) == gait and sample.get('state') == 'STANDING'

    def _running_policy(self):
        """실행기가 말한 정책 이름 'start' · 'ame2'. 정책 밖 · 칸 없음 · 신선한 상태 없음이면 None (모름)."""
        s = self.sink
        status = s.runner.status() if s.runner is not None else None
        if status is None or status['phase'] != 'policy':
            return None
        return status.get('policy')

    def state(self):
        """지금 모드 · 고를 수 있는 모드. 칩 규칙은 이 파일 머리 「걸음 칩」."""
        from .sink import start_active
        s = self.sink
        if not start_active():
            state = s._posture_sample().get('motion_state')   # 신선한 SportModeState 의 error_code, 없으면 None
            gait = FACTORY_GAITS.get(state) if type(state) is int else None
            self._note_unknown(state if type(state) is int and gait is None else None)
            return dict(gait=gait, available=['classic', 'sport', 'start'] if s.runner is not None else ['classic', 'sport'])
        self._note_unknown(None)
        running = self._running_policy()
        return dict(gait=running,
                    available=['classic', 'sport', running or 'start'] if s.runner is not None else [])

    def _note_unknown(self, code):
        """모르는 순정 error_code 를 값이 바뀔 때 한 번 기록한다 (상태 보고마다 불려도 같은 값은 다시 안 남김)."""
        if code is not None and code != self._unknown_code:
            import logging
            logging.getLogger(__name__).warning('GO2_GAIT_UNKNOWN error_code=%d', code)
        self._unknown_code = code
