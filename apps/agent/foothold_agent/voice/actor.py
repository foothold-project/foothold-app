"""음성 = 로봇 안의 한 사람 (A24 · mai 17:48 결정). 폰과 같은 Hub 문으로만 움직인다.

- 정지: 언제나 (Hub.stop, cause user_stop · 폰 STOP 과 같음).
- 움직임: 조종권이 비었을 때만 잠깐 쥐고 (lease.take → 0 → cmd 20 Hz → 0 → lease.release, 넘김이라 잠김 없음).
  누가 쥐고 있거나 · 예약 중이거나 · 임무가 돌거나 · 정지 잠김이면 움직이지 않고 까닭만 돌려준다.
- 단추 동작: 서버가 조종권을 쥔 화면에 전달한다. 화면에서 기존 동작 단추 경로를 쓴다.
- 앉아 · 일어나 · 재개 · 복귀는 이 길에서 하지 않는다 (앱에서). 결과는 사건 VOICE_COMMAND 로 남는다.
Hub 는 한 이벤트 루프에서만 만진다: execute 는 그 루프에서 돈다 (runner 가 run_coroutine_threadsafe).
"""
import asyncio
import json
from uuid import NAMESPACE_URL, uuid5

from foothold_agent.go2_direct.actions import LOWLEVEL
from foothold_agent.phone.hub import Peer, PhoneError
from foothold_agent.safety.core import Z
from .relay import RelayError

TICK_S = 0.05
VOICE_USER = 'robot-voice'
COMMAND_KO = {'forward': '전진', 'back': '후진', 'left': '왼쪽 옆걸음', 'right': '오른쪽 옆걸음', 'turn_left': '왼쪽 돌기',
              'turn_right': '오른쪽 돌기', 'turn_around': '뒤로 돌기', 'stop': '정지', 'resume': '재개', 'return': '복귀',
              'sit': '앉기', 'stand': '일어서기', 'pair_qr': 'QR 등록'}
# 화면 규칙 「무엇 · 까닭」 (app-design): 한 일 · 들은 말 / 못 알아들음 · 들은 말 / 명령 거절 · 까닭. 화살표 · 「했습니다」 없음.
REFUSED_KO = {'held': '다른 사람이 조종 중', 'run_active': '임무 중', 'latched': '정지 잠김, 앱에서 정지 풀기',
              'unsupported': '앱에서 해 주세요', 'stale': '받아쓰는 동안 정지 · 조종권이 바뀌어 버림, 다시 말해 주세요',
              'server_error': '서버에 닿지 못함', 'refused': '받아들이지 않음', 'error': '오류',
              'no_lease': '조종 중인 화면 없음'}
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


# 소리 길 (A25): 본체 마이크 · 스피커를 쓰는지, 못 쓰면 까닭. 화면 문장 「{robot} 음성: {reason}」 (VOICE_SOURCE 틀은 그대로).
APP_SOUND = ' · 앱의 부르기 (앱 마이크 · 앱 스피커) 를 쓰세요'
SOURCE_KO = {'go2': '본체 마이크 · 스피커로 듣습니다', 'busy': '순정 앱 연결 중이라 본체 소리를 못 씀' + APP_SOUND,
             'no_key': '키 파일이 없어 본체 소리를 못 씀' + APP_SOUND, 'key_rejected': '키가 맞지 않아 본체 소리를 못 씀' + APP_SOUND,
             'unreachable': '본체에 닿지 않아 본체 소리를 못 씀' + APP_SOUND,
             'lost': '본체 소리 연결이 끊겨 다시 붙는 중' + APP_SOUND, 'error': '본체 소리 오류' + APP_SOUND}
PAIR_QR_WAIT_S = 120.0  # 음성 「QR 등록」 (OWNER-1859): QR 읽기 대기 시간


def qr_wait(hub):
    """서버로 가는 상태 칸 AgentState.qr_wait: 대기 중이면 {state WAITING, left_s}, 아니면 None."""
    until = getattr(hub, 'pairing_qr_until', None)
    left = None if until is None else until - hub.now()
    return {'state': 'WAITING', 'left_s': left} if left is not None and left > 0 else None


HELD = ('LEASE_HELD', 'RUN_ACTIVE', 'LEASE_ACQUIRE_LIMIT', 'STOP_CONFIRM_FAILED', 'FORBIDDEN')


class Actor:
    def __init__(self, hub, *, sleep=asyncio.sleep, forward=None):
        self.hub, self.sleep = hub, sleep
        self.forward = forward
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

    async def execute(self, result, *, mark=None, **extra):
        """VoiceResult (dict) → 한 일 (outcome) 과 사건 하나."""
        command, action, outcome = result.get('command'), result.get('action'), None
        try:
            if command != 'stop' and mark is not None and mark != self.mark():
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
        if self.hub.session.core.latch:
            return 'latched'
        if self.hub.runs.active:
            return 'run_active'
        try:
            reply = await asyncio.to_thread(self.forward, command, transcript)
        except RelayError:
            return 'server_error'
        return 'sent' if reply['delivered'] else 'no_lease'

    def audit(self, result, outcome, **extra):
        transcript = str(result.get('transcript', ''))[:200]
        # 화면 문장 (서버 VOICE_COMMAND '{robot} {reason}'). 화면 글에 « » 「」 없음 (화면 규칙 C2)
        reason = voice_reason(outcome, result.get('command'), transcript)
        self.hub._audit('VOICE_COMMAND', transcript=transcript, command=result.get('command'), outcome=outcome,
                        source='robot_mic', reason=reason[:240], **extra)

    def source(self, source, code):
        """소리 길 바뀜을 사건 VOICE_SOURCE 로 (Hub 루프에서). source 'go2' 면 본체, 'app' 이면 앱 소리를 쓰라는 뜻."""
        self.hub._audit('VOICE_SOURCE', source=source, why=code, reason=SOURCE_KO.get(code or source, SOURCE_KO['error']))

    async def _drive(self, drive):
        axes, duration = [float(v) for v in drive['axes']], float(drive['duration_s'])
        if len(axes) != 3 or not 0 < duration <= 5:
            return 'unsupported'
        hub = self.hub
        self.key = object()
        hub.peers[self.key] = Peer(user=VOICE_USER, device=self.device, purpose='control', surface='phone',
                                   name='음성', deadline=float('inf'), last_ping=hub.now())
        seq = 0
        try:
            reply = self._send('lease.take')
            if not reply.get('ok'):
                code = (reply.get('error') or {}).get('code')
                return 'held' if code in HELD else 'refused'
            lease = reply['lease_id']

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
