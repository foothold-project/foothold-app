"""음성 = 로봇 안의 한 사람 (A24 · mai 17:48 결정). 폰과 같은 Hub 문으로만 움직인다.

- 정지: 언제나 (Hub.stop, cause user_stop · 폰 STOP 과 같음).
- 움직임: 조종권이 비었을 때만 잠깐 쥐고 (lease.take → 0 → cmd 20 Hz → 0 → lease.release, 넘김이라 잠김 없음).
  누가 쥐고 있거나 · 예약 중이거나 · 임무가 돌거나 · 정지 잠김이면 움직이지 않고 까닭만 돌려준다.
- 앉아 · 엎드려 (sit → stand_down, 11/30): 같은 조건으로 조종권을 잠깐 쥐고 Session 의 자세 길 (posture_handler, 앱 자세 단추와
  같은 받음 규칙 · 받으면 STOP 잠김) 으로만. 자세 길이 없는 Hub (지금 실기 go2_direct runtime) 에서는 하지 않는다 (unsupported).
- 일어나 · 재개 · 복귀는 이 길에서 하지 않는다 (앱에서). 결과는 사건 VOICE_COMMAND 로 남는다.
Hub 는 한 이벤트 루프에서만 만진다: execute 는 그 루프에서 돈다 (runner 가 run_coroutine_threadsafe).
"""
import asyncio
import json
from uuid import NAMESPACE_URL, uuid4, uuid5

from foothold_agent.phone.hub import Peer, PhoneError
from foothold_agent.safety.core import Z

TICK_S = 0.05
POSTURE_WAIT_S = 17.0  # 자세 처리기 자체 기한 (15 s) 보다 조금 길게: 그 뒤에는 조종권을 놓아 끊는다
VOICE_USER = 'robot-voice'
COMMAND_KO = {'forward': '전진', 'back': '후진', 'left': '왼쪽 옆걸음', 'right': '오른쪽 옆걸음', 'turn_left': '왼쪽 돌기',
              'turn_right': '오른쪽 돌기', 'turn_around': '뒤로 돌기', 'stop': '정지', 'resume': '재개', 'return': '복귀',
              'sit': '앉기', 'stand': '일어서기', 'lie_down': '엎드리기', 'status': '상태 알림'}
OUTCOME_KO = {'done': '했습니다', 'stopped': '했습니다', 'held': '안 함 (다른 사람이 조종 중)',
              'run_active': '안 함 (임무 중)', 'latched': '안 함 (정지 잠김, 앱에서 정지 풀기)',
              'interrupted': '하다가 멈춤 (정지 · 조종권 바뀜)', 'unsupported': '안 함 (앱에서 해 주세요)',
              'unknown': '알아듣지 못했습니다',
              'stale': '안 함 (받아쓰는 동안 정지 · 조종권이 바뀌어 버림, 다시 말해 주세요)',
              'gate_closed': '안 함 (현장 승인 없음, 앱에서 현장 확인)',
              'sent': '조종 중인 화면으로 보냄 (그 화면이 실행)', 'no_lease': '안 함 (조종 중인 화면 없음, 앱에서 조종 시작)',
              # 상태 알려줘 (11/30 mai 11:58): 몸 명령 없음 · 이 글이 곧 알림 말 (소리 파일 status_<무엇>.wav 가 있으면 그것)
              'status_ready': '조종할 수 있습니다', 'status_latched': '정지 잠김입니다 (앱에서 정지 풀기)',
              'status_gate_closed': '현장 승인이 없습니다 (앱에서 현장 확인)', 'status_run_active': '임무 중입니다',
              'status_held': '다른 사람이 조종 중입니다', 'status_waiting': '로봇 상태를 아직 받지 못했습니다', 'server_error': '서버에 닿지 못해 안 함',
             'remote_active': '안 함 (리모컨으로 조종 중)', 'status_remote_active': '리모컨으로 조종 중입니다', 'refused': '안 함', 'error': '오류'}
# 소리 길 (A25): 본체 마이크 · 스피커를 쓰는지, 못 쓰면 까닭. 화면 문장 「{robot} 음성: {reason}」.
APP_SOUND = ' · 앱의 부르기 (앱 마이크 · 앱 스피커) 를 쓰세요'
SOURCE_KO = {'go2': '본체 마이크 · 스피커로 듣습니다', 'busy': '순정 앱 연결 중이라 본체 소리를 못 씀' + APP_SOUND,
             'no_key': '키 파일이 없어 본체 소리를 못 씀' + APP_SOUND, 'key_rejected': '키가 맞지 않아 본체 소리를 못 씀' + APP_SOUND,
             'unreachable': '본체에 닿지 않아 본체 소리를 못 씀' + APP_SOUND,
             'lost': '본체 소리 연결이 끊겨 다시 붙는 중' + APP_SOUND, 'speaker_error': '본체 스피커가 소리를 받지 않음' + APP_SOUND, 'no_model': '로봇 안 받아쓰기 모델이 없어 로봇 마이크를 끔' + APP_SOUND, 'error': '본체 소리 오류' + APP_SOUND}
HELD = ('LEASE_HELD', 'RUN_ACTIVE', 'LEASE_ACQUIRE_LIMIT', 'STOP_CONFIRM_FAILED', 'FORBIDDEN')


def warning(core):
    """경고 · 안전 상태 (주기 알림을 쉬는 때): 몸이 STOP 을 요청함 · 시뮬 바쁨 · 상태 형식 오류."""
    st = core.st or {}
    return bool(st.get('stop_requested') or getattr(core, 'sim_busy', '') or getattr(core, 'bad_state', False))


def _result(r):
    return (r['request_id'], r['action'], r['status'], r['code']) if r else None


def run_cues(session):
    """임무 알림 말 (팀장 12/03 19:55 재개 · 다음 임무 · 복귀) 이 보는 칸. 실기 설치 길 (GatedSession.mission · ScenarioRun) 만.
    run_status: 지금 실행의 상태 (QUEUED · PREPARING · MOVING · PAUSED · COMPLETED · FAILED · CANCELED, 없으면 None).
    run_step: 지금 웨이포인트 번호. run_ending: 마지막 웨이포인트 뒤 끝 자리로 가는 중 · 화면 복귀 (ScenarioRun ending)."""
    try:
        c = session.mission.runs.current
        return {'run_status': c['status'], 'run_step': c['step'], 'run_ending': bool(c.get('ending'))}
    except Exception:  # 임무 길이 없거나 아직 실행이 없음: 모름
        return {'run_status': None, 'run_step': None, 'run_ending': None}


def scan_phase(session):
    """스캔 알림 말 (팀장 12/03 19:55) 이 보는 지도 길 단계. 'wait': start 를 받고 Classic (2010) 확인을 기다림 (아직 말 없음).
    'on': 지도 길이 start 를 받아 스캔 중 (Classic 확인 뒤). 'saving': 저장 요청을 받음 (후처리). 그 밖 None."""
    try:
        if getattr(session, 'scan_start', None) is not None:
            return 'wait'
        onboard = session.mapping.onboard
        if onboard.scanning():
            return 'on'
        # 저장 요청을 받음: 서버 GLIM 후처리 길은 같은 저장 처리에서 SAVING 을 GLIM_SERVER_POST (UNKNOWN) 로 바꾸므로
        # 상태 글자가 아니라 save_requested 로 본다 (Codex 12/03 20:27 반려 1). 취소 · 실패는 아님
        if (onboard.core.status in ('SAVING', 'SAVED') or getattr(onboard, 'save_requested', None) is not None
                and onboard.core.status not in ('CANCELLED', 'FAILED')):
            return 'saving'
    except Exception:
        pass
    return None


def gait_cues(session):
    """걸음 모드 · 앱 동작 알림 말 (runner._gait_track · _act_track) 이 보는 칸. 실기 Go2 (DriveSession.posture_sink ·
    go2_direct.gait · actions) 만: 시뮬 · 데모 Session 에는 posture_sink 가 없어 모두 None (소리는 실기 스피커만, 팀장 12/03 04:23).
    gait: 지금 걸음 칩 (앱 칩과 같은 실측 값, 모르면 None). gait_result: 마지막 걷기 요청 결과 (request_id, status, code).
    action_result · posture_result: 마지막 동작 · 자세 요청 결과 (request_id, action, status, code).
    stand: 일어섬 말이 보는 자세 쪽 (go2_direct.gait.Gait.stand_side: 'down' · 'up' · 'handover' · None)."""
    sink = getattr(session, 'posture_sink', None)
    gait = getattr(sink, 'gait', None)
    if gait is None:
        return {'gait': None, 'gait_result': None, 'action_result': None, 'posture_result': None, 'stand': None,
                'lowlevel': None}
    try:
        mode = gait.mode()
    except Exception:  # 읽기 실패는 「모름」 (알림 말은 짐작하지 않는다)
        mode = None
    try:
        stand = gait.stand_side()
    except Exception:
        stand = None
    try:
        from foothold_agent.go2_direct.sink import start_active
        lowlevel = bool(start_active())  # 우리 저수준 실행기 (START · AME2) 가 쥠. 순정이면 False
    except Exception:
        lowlevel = None
    r = gait.result
    return {'gait': mode, 'stand': stand, 'lowlevel': lowlevel, 'gait_result': (r['request_id'], r['status'], r['code']) if r else None,
            'action_result': _result(getattr(getattr(sink, 'actions', None), 'result', None)),
            'posture_result': _result(getattr(sink, 'posture_result', None))}


class Actor:
    def __init__(self, hub, *, sleep=asyncio.sleep):
        self.hub, self.sleep = hub, sleep
        self.device = str(uuid5(NAMESPACE_URL, 'fh-robot-voice:' + str(hub.robot)))
        self.n = 0
        self.key = None

    def _send(self, kind, **body):
        self.hub.peers[self.key].last_ping = self.hub.now()  # 로봇 안 입력: 연결 끊김 시계는 보낼 때마다 새로
        self.n += 1
        return self.hub.receive(self.key, json.dumps({'t': kind, 'id': f'voice-{self.n}', 'robot': self.hub.robot, **body}))

    def busy_reason(self):
        hub = self.hub
        if hub.owner is not None or (hub.reservation is not None and hub.now() < hub.reservation['until']):
            return 'held'
        if hub.runs.active:
            return 'run_active'
        if hub.session.core.latch:
            return 'latched'
        return None

    def mark(self):
        """지금 조종권 · 정지 세대. 받아쓰기 전에 잡아 두고 execute(mark=) 로 넘기면, 그 사이 STOP · 풀기 · 반납 ·
        남이 쥠이 끼었을 때 그 전 말로 움직이지 않는다 (Codex P1 · 자동 재개 금지)."""
        hub = self.hub
        core = hub.session.core
        return (core.stop_gen, core.control_gen, hub.session.lease_id, id(hub.owner) if hub.owner is not None else None,
                core.latch)

    def cues(self):
        """알림 말 (runner._watch) 이 보는 수 몇 개 (읽기만, mark 와 같이 마이크 스레드에서).
        ready: 로봇 상태가 신선함 (에이전트가 로봇 상태를 받고 있음)."""
        from foothold_agent.safety.core import STATE_STALE
        hub = self.hub
        core = hub.session.core
        st = core.st or {}
        fresh = core.st is not None and core.state_t is not None and core.now() - core.state_t <= STATE_STALE
        return {'ready': fresh, 'policy': fresh and bool(st.get('policy_running')), 'latch': core.latch,
                'cause': core.latch_cause, 'run': bool(hub.runs.active),
                # 주기 알림이 건너뛰는 때: 사람이 조종권을 쥠 (임무의 RUN 쥠은 아님) · 경고 (몸 STOP 요청 · 시뮬 바쁨 · 틀린 상태)
                'held': hub.holder()['holder_type'] == 'USER', 'warn': warning(core), **gait_cues(hub.session)}

    def voice_settings(self):
        """서버 로봇 설정의 주기 알림 값 (voice.settings 프레임, 없으면 None). runner.periodic_settings 가 검사."""
        return getattr(self.hub.session, 'voice_settings', None)

    async def execute(self, result, *, mark=None, **extra):
        """VoiceResult (dict) → 한 일 (outcome) 과 사건 하나."""
        command, outcome = result.get('command'), None
        try:
            if command not in ('stop', 'status') and mark is not None and mark != self.mark():
                outcome = 'stale'
            elif command == 'stop':
                self.hub.stop(cause='user_stop')
                outcome = 'stopped'
            elif command is None:
                outcome = 'unknown'
            elif command == 'status':
                outcome = self.status()
            elif command in ('sit', 'lie_down') and result.get('posture') == 'stand_down':
                outcome = self.busy_reason() or await self._posture('stand_down')
            elif not result.get('drive'):
                outcome = 'unsupported'
            else:
                outcome = self.busy_reason() or await self._drive(result['drive'])
            return outcome
        finally:
            self.audit(result, outcome or 'error', **extra)

    def status(self):
        """상태 알려줘: 읽기만 (몸 · 조종권 · 잠김을 건드리지 않는다). 몸 명령을 막는 까닭과 같은 차례."""
        if not self.cues()['ready']:
            return 'status_waiting'
        return 'status_' + (self.busy_reason() or 'ready')

    def status_extra(self):
        return ''

    def audit(self, result, outcome, **extra):
        transcript = str(result.get('transcript', ''))[:200]
        if result.get('command') == 'status':
            reason = f'「{transcript}」 → 상태: ' + OUTCOME_KO.get(outcome, outcome) + self.status_extra()
            self._event('VOICE_COMMAND', transcript=transcript, command='status', outcome=outcome,
                        source='robot_mic', reason=reason[:240], **extra)
            return
        said = COMMAND_KO.get(result.get('command'))
        # 화면 문장 (서버 VOICE_COMMAND 「{robot} 음성: {reason}」): 들린 글 · 한 일
        reason = f'「{transcript}」 → ' + (f'{said} {OUTCOME_KO.get(outcome, outcome)}' if said else OUTCOME_KO.get(outcome, outcome))
        self._event('VOICE_COMMAND', transcript=transcript, command=result.get('command'), outcome=outcome,
                    source='robot_mic', reason=reason[:240], **extra)

    def source(self, source, code):
        """소리 길 바뀜을 사건 VOICE_SOURCE 로 (Hub 루프에서). source 'go2' 면 본체, 'app' 이면 앱 소리를 쓰라는 뜻."""
        self._event('VOICE_SOURCE', source=source, why=code, reason=SOURCE_KO.get(code or source, SOURCE_KO['error']))

    def _event(self, code, **data):
        self.hub._audit(code, **data)

    async def _drive(self, drive):
        axes, duration = [float(v) for v in drive['axes']], float(drive['duration_s'])
        if len(axes) != 3 or not 0 < duration <= 5:
            return 'unsupported'
        hub = self.hub

        async def body(lease):
            seq = 0

            def cmd(vx, vy, wz):
                nonlocal seq
                seq += 1
                return self._send('cmd', lease_id=lease, seq=seq, vx=vx, vy=vy, wz=wz)
            cmd(*Z)  # 새 조종자는 0 부터 (fresh-neutral 관문)
            end = hub.now() + duration
            while hub.now() < end:
                if hub.owner is not self.key or hub.session.core.latch:
                    return 'interrupted'  # 정지 · 다른 사람이 가져감: 바로 멈춘다
                ack = cmd(*axes)
                if ack.get('t') != 'cmd.ack' or ack.get('applied') == list(Z):
                    if hub.session.core.latch:
                        return 'interrupted'
                await self.sleep(TICK_S)
            if hub.owner is self.key:
                cmd(*Z)
            return 'done'
        return await self._with_lease(body)

    async def _posture(self, action):
        """앉아 · 엎드려: Session 자세 길 (앱 자세 단추 · mujoco_bridge 와 같은 받음 규칙). 받으면 Session 이 STOP 으로 잠근다.
        끝날 때까지 조종권을 쥐고 있다 (놓으면 자세 일이 LEASE_CHANGED 로 끊긴다). STOP · 조종권 잃음이면 interrupted."""
        hub = self.hub
        handler = hub.session.posture_handler
        if handler is None:
            return 'unsupported'

        async def body(lease):
            request_id = 'voice-' + str(uuid4())
            session = hub.session
            authorized = hub.owner is self.key and session.holder_type == 'USER' and session.lease_id == lease
            hub._emit(session.posture({'t': 'posture', 'action': action, 'request_id': request_id, 'lease_id': lease},
                                      authorized, busy=hub.runs.active))
            end = hub.now() + POSTURE_WAIT_S
            while True:
                result = handler.result or {}
                if result.get('request_id') != request_id:
                    return 'refused'
                status = result.get('status')
                if status == 'SUCCEEDED':
                    return 'done'
                if status == 'REJECTED':
                    return 'refused'
                if status != 'RUNNING' or hub.owner is not self.key or hub.now() >= end:
                    return 'interrupted'
                # 로봇 안 입력이라 연결 감시 시계를 기다리는 동안에도 새로 (이동은 _send 마다 · 없으면 3 s 뒤 PHONE_LINK_LOST 로
                # 자세가 끊기고 잠김). 기다림은 위 기한 (POSTURE_WAIT_S) 이 끝낸다.
                hub.peers[self.key].last_ping = hub.now()
                await self.sleep(TICK_S)
        return await self._with_lease(body)

    async def _with_lease(self, body):
        """조종권이 비었을 때만 잠깐 쥐고 body(lease_id) 를 돌린 뒤 놓는다 (넘김이라 잠김 없음). 놓기가 실패하면 Hub 의 끊김 길."""
        hub = self.hub
        self.key = object()
        hub.peers[self.key] = Peer(user=VOICE_USER, device=self.device, purpose='control', surface='phone',
                                   name='음성', deadline=float('inf'), last_ping=hub.now())
        try:
            reply = self._send('lease.take')
            if not reply.get('ok'):
                code = (reply.get('error') or {}).get('code')
                return 'held' if code in HELD else 'refused'
            return await body(reply['lease_id'])
        except PhoneError:
            return 'interrupted'
        finally:
            try:
                if hub.owner is self.key:
                    self._send('lease.release')
            except PhoneError:
                pass
            finally:
                if hub.owner is self.key:  # 놓기가 실패했으면 Hub 의 끊김 길 (STOP · 잠김) 로 안전하게
                    hub.disconnect(self.key, reserve=False)
                hub.peers.pop(self.key, None)
                hub.closing.pop(self.key, None)
                self.key = None


class SessionActor(Actor):
    """설치 길 (setup --onboard · 실기 Jetson): 조종권 · 현장 승인의 주인은 서버다 (GatedSession 은 서버 lease · cmd 만 따른다).
    로봇 안 음성은 조종권을 만들거나 빌리지 않는다 (서버 lease 규칙 그대로).

    - 정지: 언제나, 로봇 안에서 바로 (GatedSession.voice_stop: 앱 · 서버 STOP 과 같은 Core 잠김 + 출력 STOP, cause user_stop).
      서버 프레임이 아니므로 연결 생존 시계는 새로 하지 않는다. 풀기는 앱에서만 (음성 재개 없음).
    - 상태 알려줘: 읽기만 (status_<무엇> · 배터리). 몸 명령 없음.
    - 그 밖 (전진 · 후진 · 옆 · 돌기 · 앉아 · 엎드려 · 일어나 · 재개 · 복귀): 로봇 안에서는 움직이지 않는다.
      현장 승인 닫힘 gate_closed · 임무 run_active · 정지 잠김 latched 이면 까닭만. 아니면 서버로 올리고 (forward =
      Relay.command), 서버가 그 로봇의 조종권을 쥔 화면 하나에만 보낸다 (시뮬 /voice 와 같은 꼴 · 몸은 화면의 기존 길).
      sent · no_lease (쥔 화면 없음) · server_error. forward 가 없으면 unsupported.
    """

    def __init__(self, session, client, gate, *, ready=lambda: False, forward=None):
        self.session, self.client, self.gate, self.ready, self.forward = session, client, gate, ready, forward

    def busy_reason(self):
        if not self.gate.allowed():
            return 'gate_closed'
        if self.session.holder_type == 'RUN' or getattr(self.session, 'mission_active', False):
            return 'run_active'
        # 리모컨 > 사람 STOP > 음성 (팀장 12/04 01:20): 손 리모컨을 쓰는 중이면 음성 움직임은 하지 않고 까닭만 (정지는 늘 먹음)
        if self.session.remote_held or getattr(self.session, 'remote_control', False):
            return 'remote_active'
        # 사람이 누른 STOP 잠금만 여기서 막는다. 시스템 잠금 (BOOT · 끊김 · 서버 회수) 은 서버로 올려 서버 음성 주인이
        # 풀고 실행한다 (팀장 12/04 01:20 · 서버 agent_voice.obey). 상태 알려줘는 잠김 그대로 알린다.
        if self.session.core.latch and (self.human_stop() or not self.forward):
            return 'latched'
        return None

    def human_stop(self):
        return bool(self.session.operator_stop or self.session.core.latch_cause == 'user_stop')

    def status(self):
        # 설치 길: 승인 닫힘이 먼저 (승인이 열려 있으면 측정 · 몸 확인이 이미 새로움 · Gate.valid). 잠김은 종류와 상관없이 알림
        return 'status_' + (self.busy_reason() or ('latched' if self.session.core.latch else 'ready'))

    def mark(self):
        core, session = self.session.core, self.session
        return (core.stop_gen, core.control_gen, session.lease_id, session.holder_type, core.latch,
                self.gate.epoch, getattr(session, 'mission_active', False))

    def cues(self):
        core = self.session.core
        ready = bool(self.ready())
        st = core.st or {}
        return {'ready': ready, 'policy': ready and bool(st.get('policy_running')), 'latch': core.latch,
                'cause': core.latch_cause, 'run': self.session.holder_type == 'RUN' or getattr(self.session, 'mission_active', False),
                'held': self.session.holder_type == 'USER' or self.session.remote_held,
                # 손 리모컨 조종 중 (막대 · 키 활동, 놓은 뒤 몇 초): 켜질 때 why-remote 한 번 (runner._watch)
                'remote': bool(getattr(self.session, 'remote_control', False)),
                # The first latch cause can still be startup after an operator STOP.
                'warn': self.session.operator_stop or warning(core), **gait_cues(self.session),
                'operator_stop': bool(self.session.operator_stop),  # 이미 잠긴 채 들어온 사람 STOP (runner 알림 말)
                # 상태 알림 말 (팀장 12/03 13:30 · runner.STATE_CUES): 앱 조종권 · 서버 연결 · 배터리
                'lease': self.session.holder_type == 'USER', 'server': bool(getattr(self.session, 'connected', False)),
                'battery': self.battery(), **run_cues(self.session), 'scan': scan_phase(self.session)}

    def battery(self):
        """배터리 % (모르면 None). 상태 알려줘 와 같은 값."""
        try:
            from foothold_agent.go2_direct.reporting import project
            soc = project(self.session.feedback.telemetry(), self.session.now())['battery']['soc']
        except Exception:
            return None
        return soc if isinstance(soc, (int, float)) and not isinstance(soc, bool) else None

    def voice_settings(self):
        return getattr(self.session, 'voice_settings', None)

    async def execute(self, result, *, mark=None, **extra):
        command, outcome = result.get('command'), None
        try:
            if command not in ('stop', 'status') and mark is not None and mark != self.mark():
                outcome = 'stale'
            elif command == 'stop':
                self.client._emit(self.session.voice_stop())
                outcome = 'stopped'
            elif command is None:
                outcome = 'unknown'
            elif command == 'status':
                outcome = self.status()
            else:
                outcome = self.busy_reason() or await self._forward(command, result.get('transcript', ''))
            return outcome
        finally:
            self.audit(result, outcome or 'error', **extra)

    async def _forward(self, command, transcript):
        if self.forward is None:
            return 'unsupported'
        from .relay import RelayError
        try:
            reply = await asyncio.to_thread(self.forward, command, transcript)  # 이 루프 (제어 · 감시) 를 막지 않게
        except RelayError:
            return 'server_error'
        if reply.get('delivered'):
            return 'sent'
        # 서버 음성 우선 (12/04): latched (사람 STOP) · remote_active (리모컨) · refused. 옛 서버는 no_lease 뿐
        return {'latched': 'latched', 'remote_active': 'remote_active', 'refused': 'refused'}.get(reply.get('reason'), 'no_lease')

    def status_extra(self):
        soc = self.battery()
        return '' if soc is None else f' · 배터리 {round(soc)}%'

    def reply(self, cue):
        """음성 대답을 앱으로 (t='voice.reply' · cue='wake' 면 「네, 말씀하세요.」). 앱 말주머니 · 앱 스피커가 받는 프레임.
        연결이 없으면 버린다 (늦은 대답은 쓸모없음)."""
        from foothold_agent.link.session import Effects
        self.client._emit(Effects((), ({'t': 'voice.reply', 'cue': cue},)))
        # 옛 · 운영 서버 (본체 모드에서 voice.reply 를 버림 · Codex 02:00 반려 4): 화면 사건 글로도 (서버 전환 전 선설치)
        if cue == 'wake':
            self._event('VOICE_COMMAND', transcript='', command='wake', outcome='app_reply', source='robot_mic',
                        reason='네, 말씀하세요. (본체 스피커가 받지 않아 앱으로)')

    def _event(self, code, **data):
        self.session.retain([{'t': 'event', 'code': code, 'severity': 'info', 'robot_at': None, 'data': data}])
        self.client._emit(self.session.tick())
