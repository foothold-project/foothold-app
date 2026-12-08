"""음성 = 로봇 안의 한 사람 (A24 · mai 17:48 결정). 폰과 같은 Hub 문으로만 움직인다.

- 정지: 언제나 (Hub.stop, cause user_stop · 폰 STOP 과 같음).
- 움직임: 조종권이 비었을 때만 잠깐 쥐고 (lease.take → 0 → cmd 20 Hz → 0 → lease.release, 넘김이라 잠김 없음).
  누가 쥐고 있거나 · 예약 중이거나 · 임무가 돌거나 · 정지 잠김이면 움직이지 않고 까닭만 돌려준다.
- 단추 동작: 서버가 조종권을 쥔 화면에 전달한다. 화면에서 기존 동작 단추 경로를 쓴다.
- 앉아 · 엎드려 (sit → stand_down, 11/30): 같은 조건으로 조종권을 잠깐 쥐고 Session 의 자세 길 (posture_handler, 앱 자세 단추와
  같은 받음 규칙 · 받으면 STOP 잠김) 으로만. 자세 길이 없는 Hub (지금 실기 go2_direct runtime) 에서는 하지 않는다 (unsupported).
- 일어나 · 재개 · 복귀는 이 길에서 하지 않는다 (앱에서). 결과는 사건 VOICE_COMMAND 로 남는다.
Hub 는 한 이벤트 루프에서만 만진다: execute 는 그 루프에서 돈다 (runner 가 run_coroutine_threadsafe).
"""
import asyncio
import json
from uuid import NAMESPACE_URL, uuid4, uuid5

from foothold_agent.go2_direct.actions import LOWLEVEL
from foothold_agent.phone.hub import Peer, PhoneError
from foothold_agent.safety.core import Z
from .relay import RelayError

TICK_S = 0.05
POSTURE_WAIT_S = 17.0  # 자세 처리기 자체 기한 (15 s) 보다 조금 길게: 그 뒤에는 조종권을 놓아 끊는다
VOICE_USER = 'robot-voice'
COMMAND_KO = {'forward': '전진', 'back': '후진', 'left': '왼쪽 옆걸음', 'right': '오른쪽 옆걸음', 'turn_left': '왼쪽 돌기',
              'turn_right': '오른쪽 돌기', 'turn_around': '뒤로 돌기', 'stop': '정지', 'resume': '재개', 'return': '복귀',
              'sit': '앉기', 'stand': '일어서기', 'lie_down': '엎드리기', 'status': '상태 알림', 'pair_qr': 'QR 등록',
              'go_to': '물체로 가기', 'follow': '사람 따라가기'}   # 「가방으로 가」 (detect-2216) · 「따라와」 (12/06)
OUTCOME_KO = {'done': '했습니다', 'stopped': '했습니다', 'held': '안 함 (다른 사람이 조종 중)',
              'run_active': '안 함 (임무 중)', 'latched': '안 함 (정지 잠김, 앱에서 정지 풀기)',
              'interrupted': '하다가 멈춤 (정지 · 조종권 바뀜)', 'unsupported': '안 함 (앱에서 해 주세요)',
              'unknown': '알아듣지 못했습니다',
              'not_seen': '안 함 (그 물체가 앞 카메라에 안 보임)', 'no_depth': '안 함 (물체까지 거리를 못 잼)',
              'many_people': '안 함 (여러 사람이 보여서 따라갈 수 없음)',
              'stale': '안 함 (받아쓰는 동안 정지 · 조종권이 바뀌어 버림, 다시 말해 주세요)',
              'gate_closed': '안 함 (현장 승인 없음, 앱에서 현장 확인)',
              'sent': '조종 중인 화면으로 보냄 (그 화면이 실행)', 'no_lease': '안 함 (조종 중인 화면 없음, 앱에서 조종 시작)',
              # 상태 알려줘 (11/30 mai 11:58): 몸 명령 없음 · 이 글이 곧 알림 말 (소리 파일 status_<무엇>.wav 가 있으면 그것)
              'status_ready': '조종할 수 있습니다', 'status_latched': '정지 잠김입니다 (앱에서 정지 풀기)',
              'status_gate_closed': '현장 승인이 없습니다 (앱에서 현장 확인)', 'status_run_active': '임무 중입니다',
              'status_held': '다른 사람이 조종 중입니다', 'status_waiting': '로봇 상태를 아직 받지 못했습니다', 'server_error': '서버에 닿지 못해 안 함', 'refused': '안 함', 'error': '오류'}
# 화면 규칙 「무엇 · 까닭」 (app-design): 한 일 · 들은 말 / 못 알아들음 · 들은 말 / 명령 거절 · 까닭. 화살표 · 「했습니다」 없음.
REFUSED_KO = {'held': '다른 사람이 조종 중', 'run_active': '임무 중', 'latched': '정지 잠김, 앱에서 정지 풀기',
              'unsupported': '앱에서 해 주세요', 'stale': '받아쓰는 동안 정지 · 조종권이 바뀌어 버림, 다시 말해 주세요',
              'server_error': '서버에 닿지 못함', 'refused': '받아들이지 않음', 'error': '오류',
              'no_lease': '조종 중인 화면 없음', 'gate_closed': '현장 승인 없음, 앱에서 현장 확인',
              'remote_active': '리모컨으로 조종 중',
              'not_seen': '그 물체가 앞 카메라에 안 보임', 'no_depth': '물체까지 거리를 못 잼',
              'many_people': '여러 사람이 보여서 따라갈 수 없음'}
# 서버 /api/v1/agent/voice/command 거절 까닭 (AgentVoiceCommandResult.reason) → 음성 결과. 그 밖 · 없음은 no_lease
SERVER_REFUSAL = {'remote_active': 'remote_active', 'latched': 'latched', 'refused': 'refused', 'no_lease': 'no_lease',
                  'not_seen': 'not_seen', 'no_depth': 'no_depth', 'many_people': 'many_people'}


def forwarded(reply):
    """서버에 올린 몸 명령의 결과 (서버 판: 리모컨 우선 · 사람 STOP · 넘김 중 거절을 까닭으로 돌려줌)."""
    if reply.get('delivered'):
        return 'sent'
    return SERVER_REFUSAL.get(reply.get('reason'), 'no_lease')


def human_stop(core, session):
    """사람이 건 STOP 잠금 (앱 STOP · 음성 STOP). 시스템 잠금은 서버가 음성 몸 명령을 위해 풀 수 있어 로봇 안에서 막지 않는다
    (팀장 12/04 01:59 · 서버 agent_voice.human_stop 과 같은 가름)."""
    return bool(core.latch and (getattr(core, 'human_latch', False) or core.latch_cause == 'user_stop'
                                or getattr(session, 'operator_stop', False)))


QR_WAIT_KO = '음성으로 QR 등록 대기 켬 · QR 은 앱 로봇 추가 화면에서 읽기'  # app-design 12/01: 기능 설명 없이 갈 곳만


def voice_reason(outcome, command, transcript):
    """VOICE_COMMAND reason. 서버 틀 '{robot} {reason}' 뒤에 붙는 한 줄."""
    said = COMMAND_KO.get(command) or '명령'
    heard = f' · 들은 말 {transcript}'
    if outcome in ('done', 'stopped'):
        return f'음성으로 {said}함{heard}'
    if outcome == 'unknown':
        return f'음성 못 알아들음{heard}'
    if outcome == 'sent':
        return f'음성 명령을 조종 중인 화면에 보냄{heard}'
    if outcome == 'qr_wait':
        return QR_WAIT_KO + heard
    if outcome == 'interrupted':
        # 까닭은 하나만 (app-design 12/01). execute 의 'interrupted' 는 정지 · 조종권 바뀜을 가르지 않으므로 까닭 없는 꼴.
        return f'음성 {said} 멈춤{heard}'
    return '음성 명령 거절 · ' + REFUSED_KO.get(outcome, str(outcome))


# 소리 길 (A25): 본체 마이크 · 스피커를 쓰는지, 못 쓰면 까닭. 화면 문장 「{robot} 음성: {reason}」.
APP_SOUND = ' · 앱의 부르기 (앱 마이크 · 앱 스피커) 를 쓰세요'
SOURCE_KO = {'go2': '본체 마이크 · 스피커로 듣습니다', 'busy': '순정 앱 연결 중이라 본체 소리를 못 씀' + APP_SOUND,
             'no_key': '키 파일이 없어 본체 소리를 못 씀' + APP_SOUND, 'key_rejected': '키가 맞지 않아 본체 소리를 못 씀' + APP_SOUND,
             'unreachable': '본체에 닿지 않아 본체 소리를 못 씀' + APP_SOUND,
             'lost': '본체 소리 연결이 끊겨 다시 붙는 중' + APP_SOUND, 'speaker_error': '본체 스피커가 소리를 받지 않음' + APP_SOUND, 'no_model': '로봇 안 받아쓰기 모델이 없어 로봇 마이크를 끔' + APP_SOUND, 'error': '본체 소리 오류' + APP_SOUND}
PAIR_QR_WAIT_S = 120.0  # 음성 「QR 등록」 (OWNER-1859): QR 읽기 대기 시간


def qr_wait(hub):
    """서버로 가는 상태 칸 AgentState.qr_wait: 대기 중이면 {state WAITING, left_s}, 아니면 None."""
    until = getattr(hub, 'pairing_qr_until', None)
    left = None if until is None else until - hub.now()
    return {'state': 'WAITING', 'left_s': left} if left is not None and left > 0 else None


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


def scan_fail(session):
    """스캔 시작 실패 (칸 하나 못 쌓고 위치 맞추기 · 서비스 준비 실패) 의 까닭: 'move' (몸이 움직임 · 멈춤 확인 못 함) · 'data'
    (위치 · 점 자료 · 서비스) · None (실패 아님). 실패면 지도 길은 스캔 끝 (onboard.scanning 거짓) 이라 runner 가 끝 말 대신 이 까닭을 말한다."""
    try:
        from foothold_agent.mapping.onboard import START_FAILED
        core = session.mapping.onboard.core
        if core.error_code not in START_FAILED or core.cells:
            return None
        return 'move' if any(w in (core.reason or '') for w in ('움직', '멈춘 것을 확인하지')) else 'data'
    except Exception:
        return None


def scan_keep(session):
    """스캔 끝에 스캔 전 모드로 되돌리지 않는다 (go2_direct scan_restore_skipped). 그 길이 없으면 거짓."""
    try:
        return bool(session.scan_restore_skipped())
    except Exception:
        return False


def scan_phase(session):
    """스캔 알림 말 (팀장 12/03 19:55) 이 보는 지도 길 단계. 'wait': start 를 받고 Classic (2010) 확인을 기다림 (아직 말 없음).
    'prep': 지도 길이 start 를 받았지만 Point-LIO 를 다시 켜 위치를 맞추는 중 (몸이 멈춰 있어야 함 · 아직 쌓은 칸 없음).
    'on': 첫 칸을 쌓아 실제로 스캔 중 (팀장 12/05 18:11 · 12/06 05:59: 「시작하세요」 는 준비가 된 그 순간에. 맞추는 중에 말하면
    사람이 걷기 시작해 「위치를 맞추는 동안 로봇이 움직였습니다」 로 실패하거나 화면만 보고 기다림). 한 번 쌓은 세션은 중간
    Point-LIO 재시작 · 잠시 멈춤에도 'on' 그대로. 'saving': 저장 요청을 받음 (후처리). 그 밖 None."""
    try:
        if getattr(session, 'scan_start', None) is not None:
            return 'wait'
        onboard = session.mapping.onboard
        # 스캔 중 · 새 점을 한 번의 잠금으로 읽는다: 대기열 · 처리 중인 새 start 가 있으면 core.cells 는 앞 스캔 것이라 'prep'
        # (Codex 12/06 17:17 막음 3 · 17:46 막음 2: 두 번 읽는 사이 start 를 꺼내면 앞 점으로 「시작하세요」)
        view = getattr(onboard, 'scan_view', None)
        on, fresh = view() if view else (onboard.scanning(), bool(onboard.core.cells))
        if on:
            return 'on' if fresh else 'prep'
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
                'sitting': None, 'lowlevel': None, 'motion': None}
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
    try:
        # 'down' 은 엎드림과 앉음을 함께 본다. 엎드리기 못 함 말은 앉은 채 남은 몸이면 내야 한다 (Codex ROBOT3: 1007 앉음 · 3104 에 음성 0)
        sample = sink._posture_sample()
        sitting = sample.get('state') == 'SITTING'
        motion = sample.get('motion_state')   # 순정 error_code (동작 중 1006 · 1008 · 1013 · go2_direct.gait 머리 표)
    except Exception:
        sitting = motion = None
    r = gait.result
    return {'gait': mode, 'stand': stand, 'sitting': sitting, 'lowlevel': lowlevel, 'motion': motion, 'gait_result': (r['request_id'], r['status'], r['code']) if r else None,
            'action_result': _result(getattr(getattr(sink, 'actions', None), 'result', None)),
            'posture_result': _result(getattr(sink, 'posture_result', None))}


def follow_aware(session, forward):
    """서버로 보내는 음성 몸 명령을 세션에 알린다 (따라와 9 차 막음 1 · link.session.voice_follow_request).
    「따라와」 가 전달되지 않았으면 창을 닫는다. 보내다 오류가 나면 서버가 시작했을 수 있어 창을 둔다.
    다른 명령은 서버가 받았다고 답한 뒤에만 창을 닫는다 (거절 · 오류면 그대로 · 10 · 11 차)."""
    if forward is None:
        return None
    from foothold_agent.link.session import voice_follow_request

    def call(command, transcript, **amount):
        window = getattr(session, 'voice_follow', None)
        if command == 'follow' or window is None:
            voice_follow_request(session, command)
        else:
            # 따라와 11 차 막음 1: 다음 말의 응답을 기다리는 동안에도 앞 「따라와」 회전은 이어질 수 있다 (옛 서버가
            # 거절하면 그대로 돈다). 응답 전까지 창을 연 채 두고, 그동안 버린 틀은 손 뗌 요구 없이 버린다 (pending)
            window['pending'] = True
        try:
            reply = forward(command, transcript, **amount)
        except BaseException:
            if window is not None and command != 'follow':
                window.pop('pending', None)   # 보내다 오류: 서버가 받았는지 모르니 앞 「따라와」 창을 둔다
            raise
        delivered = isinstance(reply, dict) and reply.get('delivered')
        if command == 'follow':
            if not delivered:
                voice_follow_request(session, None)
        elif window is not None:
            if delivered and getattr(session, 'voice_follow', None) is window:
                session.voice_follow = None    # 서버가 다음 말을 받음: 따라가기가 끝났으니 창을 닫는다
            else:
                window.pop('pending', None)   # 거절 (10 차): 앞 「따라와」 가 계속 돈다, 창 그대로
        return reply
    call.__wrapped__ = forward   # 서버로 보내는 원래 함수 (Relay.command)
    return call


class Actor:
    def __init__(self, hub, *, sleep=asyncio.sleep, forward=None):
        self.hub, self.sleep = hub, sleep
        self.forward = follow_aware(hub.session, forward)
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
        if human_stop(hub.session.core, hub.session):   # 사람 STOP 만 막는다 (팀장 12/06 04:29 · 안쪽 잠금은 스스로 풀림)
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

    def voice_wake(self):
        """로봇 마이크 깨움 듣기 (voice.wake 프레임). None: 서버가 아직 안 알림."""
        return getattr(self.hub.session, 'voice_wake', None)

    def voice_wake_gen(self):
        """깨움 듣기 값이 바뀐 횟수 (Session.voice_wake_gen)."""
        return getattr(self.hub.session, 'voice_wake_gen', 0)

    async def execute(self, result, *, mark=None, **extra):
        """VoiceResult (dict) → 한 일 (outcome) 과 사건 하나."""
        command, action, outcome = result.get('command'), result.get('action'), None
        try:
            if command not in ('stop', 'status') and mark is not None and mark != self.mark():
                outcome = 'stale'
            elif command == 'stop':
                self.hub.stop(cause='user_stop')
                outcome = 'stopped'
            elif command is None:
                outcome = 'unknown'
            elif command == 'pair_qr':
                # 몸은 움직이지 않는다: 조종권 · 잠김 · 임무와 상관없이 QR 읽기 대기만 켠다.
                self.hub.pairing_qr_until = self.hub.now() + PAIR_QR_WAIT_S
                outcome = 'qr_wait'
            elif action is not None:
                outcome = await self._forward_action(command, action, result.get('transcript', ''))
            elif command == 'status':
                outcome = self.status()
            elif command in ('sit', 'lie_down') and result.get('posture') == 'stand_down':
                outcome = self.busy_reason() or await self._posture('stand_down')
            elif (result.get('distance_m') or result.get('angle_deg') or command in ('go_to', 'follow')
                  or (command == 'turn_around' and self.forward is not None)):
                # 숫자 명령 (12/05 「2m 전진해 · 90 도 돌아」) · 뒤돌아 (180 도): 실기 설치 길과 같은 서버 음성 주인 길
                # (목표 이동 · 자세 각도를 보며 돌기). 시간만으로 돌면 뒤돌아가 154 ~ 164 도 (12/05 시뮬)
                outcome = await self._forward_number(command, result)
            elif not result.get('drive'):
                outcome = 'unsupported'
            else:
                outcome = self.busy_reason() or await self._drive(result['drive'])
            return outcome
        finally:
            self.audit(result, outcome or 'error', **extra)

    async def _forward_action(self, command, action, transcript):
        if self.forward is None or not isinstance(action, str) or action != command or action not in LOWLEVEL:
            return 'unsupported'
        if human_stop(self.hub.session.core, self.hub.session):
            return 'latched'
        if self.hub.runs.active:
            return 'run_active'
        try:
            reply = await asyncio.to_thread(self.forward, command, transcript)
        except RelayError:
            return 'server_error'
        return forwarded(reply)

    async def _forward_number(self, command, result):
        if self.forward is None:
            return 'unsupported'
        if human_stop(self.hub.session.core, self.hub.session):
            return 'latched'
        if self.hub.runs.active:
            return 'run_active'
        amount = {k: result[k] for k in ('distance_m', 'angle_deg', 'target') if result.get(k)}
        try:
            reply = await asyncio.to_thread(self.forward, command, result.get('transcript', ''), **amount)
        except RelayError:
            return 'server_error'
        return forwarded(reply)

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
            reason = '음성으로 상태 알림 · ' + OUTCOME_KO.get(outcome, outcome) + self.status_extra() + f' · 들은 말 {transcript}'
            self._event('VOICE_COMMAND', transcript=transcript, command='status', outcome=outcome,
                        source='robot_mic', reason=reason[:240], **extra)
            return
        # 화면 문장 (서버 VOICE_COMMAND '{robot} {reason}'). 화면 글에 « » 「」 없음 (화면 규칙 C2)
        reason = voice_reason(outcome, result.get('command'), transcript)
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
        self.session, self.client, self.gate, self.ready = session, client, gate, ready
        self.forward = follow_aware(session, forward)

    def busy_reason(self):
        if not self.gate.allowed():
            return 'gate_closed'
        if self.session.holder_type == 'RUN' or getattr(self.session, 'mission_active', False):
            return 'run_active'
        if human_stop(self.session.core, self.session):   # 사람 STOP 만 막는다 (팀장 12/06 04:29)
            return 'latched'
        return None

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
                'held': self.session.holder_type == 'USER' or self.session.remote_held is True,
                # 손 리모컨 조종 중 (막대 · 키 활동, 놓은 뒤 몇 초): 켜질 때 why-remote 한 번 (runner._watch)
                'remote': bool(getattr(self.session, 'remote_control', False)),
                # The first latch cause can still be startup after an operator STOP.
                'warn': self.session.operator_stop or warning(core), **gait_cues(self.session),
                'operator_stop': bool(self.session.operator_stop),  # 이미 잠긴 채 들어온 사람 STOP (runner 알림 말)
                # 상태 알림 말 (팀장 12/03 13:30 · runner.STATE_CUES): 앱 조종권 · 서버 연결 · 배터리
                'lease_end': getattr(self.session, 'lease_end_cause', None),
                'lease': self.session.holder_type == 'USER', 'server': bool(getattr(self.session, 'connected', False)),
                'battery': self.battery(), **run_cues(self.session), 'scan': scan_phase(self.session),
                # 스캔 전 모드로 되돌릴 일이 있음 (go2_direct scan_restore · 스캔 시작 때 적고 되돌리면 지움, 팀장 12/05 22:00)
                'scan_back': getattr(self.session, 'scan_restore', None) is not None,
                # 되돌리기를 하지 않음 (엎드림 · 앉음 · STOP · 리모컨, Codex 12/08 19:46): 복귀 예고 말을 고르지 않는다
                'scan_keep': scan_keep(self.session),
                'scan_fail': scan_fail(self.session),
                'map_registered': getattr(self.session, 'map_registered', 0)}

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

    def voice_wake(self):
        return getattr(self.session, 'voice_wake', None)

    def voice_wake_gen(self):
        return getattr(self.session, 'voice_wake_gen', 0)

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
            else:  # 몸 명령: 시스템 잠금은 서버가 판단 (사람 STOP 만 여기서 막음)
                amount = {k: result[k] for k in ('distance_m', 'angle_deg', 'target') if result.get(k)}  # 숫자 명령 (12/05) · go_to 이름
                outcome = self._forward_block() or await self._forward(command, result.get('transcript', ''), **amount)
            return outcome
        finally:
            self.audit(result, outcome or 'error', **extra)

    async def _forward(self, command, transcript, **amount):
        if self.forward is None:
            return 'unsupported'
        from .relay import RelayError
        try:
            reply = await asyncio.to_thread(self.forward, command, transcript, **amount)  # 이 루프 (제어 · 감시) 를 막지 않게
        except RelayError:
            return 'server_error'
        return forwarded(reply)

    def _forward_block(self):
        if not self.gate.allowed():
            return 'gate_closed'
        if self.session.holder_type == 'RUN' or getattr(self.session, 'mission_active', False):
            return 'run_active'
        return 'latched' if human_stop(self.session.core, self.session) else None

    def status(self):
        # 설치 길: 승인 닫힘이 먼저 (승인이 열려 있으면 측정 · 몸 확인이 이미 새로움 · Gate.valid)
        return 'status_' + (self.busy_reason() or 'ready')

    def status_extra(self):
        soc = self.battery()
        return '' if soc is None else f' · 배터리 {round(soc)}%'

    def _event(self, code, **data):
        self.session.retain([{'t': 'event', 'code': code, 'severity': 'info', 'robot_at': None, 'data': data}])
        self.client._emit(self.session.tick())
