"""음성 = 로봇 안의 한 사람 (A24 · mai 17:48 결정). 폰과 같은 Hub 문으로만 움직인다.

- 정지: 언제나 (Hub.stop, cause user_stop · 폰 STOP 과 같음).
- 움직임: 조종권이 비었을 때만 잠깐 쥐고 (lease.take → 0 → cmd 20 Hz → 0 → lease.release, 넘김이라 잠김 없음).
  누가 쥐고 있거나 · 예약 중이거나 · 임무가 돌거나 · 정지 잠김이면 움직이지 않고 까닭만 돌려준다.
- 앉아 · 일어나 · 재개 · 복귀는 이 길에서 하지 않는다 (앱에서). 결과는 사건 VOICE_COMMAND 로 남는다.
Hub 는 한 이벤트 루프에서만 만진다: execute 는 그 루프에서 돈다 (runner 가 run_coroutine_threadsafe).
"""
import asyncio
import json
from uuid import NAMESPACE_URL, uuid5

from foothold_agent.phone.hub import Peer, PhoneError
from foothold_agent.safety.core import Z

TICK_S = 0.05
VOICE_USER = 'robot-voice'
COMMAND_KO = {'forward': '전진', 'back': '후진', 'left': '왼쪽 옆걸음', 'right': '오른쪽 옆걸음', 'turn_left': '왼쪽 돌기',
              'turn_right': '오른쪽 돌기', 'turn_around': '뒤로 돌기', 'stop': '정지', 'resume': '재개', 'return': '복귀',
              'sit': '앉기', 'stand': '일어서기'}
OUTCOME_KO = {'done': '했습니다', 'stopped': '했습니다', 'held': '안 함 (다른 사람이 조종 중)',
              'run_active': '안 함 (임무 중)', 'latched': '안 함 (정지 잠김, 앱에서 정지 풀기)',
              'interrupted': '하다가 멈춤 (정지 · 조종권 바뀜)', 'unsupported': '안 함 (앱에서 해 주세요)',
              'unknown': '알아듣지 못했습니다',
              'stale': '안 함 (받아쓰는 동안 정지 · 조종권이 바뀌어 버림, 다시 말해 주세요)', 'server_error': '서버에 닿지 못해 안 함', 'refused': '안 함', 'error': '오류'}
# 소리 길 (A25): 본체 마이크 · 스피커를 쓰는지, 못 쓰면 까닭. 화면 문장 「{robot} 음성: {reason}」.
APP_SOUND = ' · 앱의 부르기 (앱 마이크 · 앱 스피커) 를 쓰세요'
SOURCE_KO = {'go2': '본체 마이크 · 스피커로 듣습니다', 'busy': '순정 앱 연결 중이라 본체 소리를 못 씀' + APP_SOUND,
             'no_key': '키 파일이 없어 본체 소리를 못 씀' + APP_SOUND, 'key_rejected': '키가 맞지 않아 본체 소리를 못 씀' + APP_SOUND,
             'unreachable': '본체에 닿지 않아 본체 소리를 못 씀' + APP_SOUND,
             'lost': '본체 소리 연결이 끊겨 다시 붙는 중' + APP_SOUND, 'speaker_error': '본체 스피커가 소리를 받지 않음' + APP_SOUND, 'no_model': '로봇 안 받아쓰기 모델이 없어 로봇 마이크를 끔' + APP_SOUND, 'error': '본체 소리 오류' + APP_SOUND}
HELD = ('LEASE_HELD', 'RUN_ACTIVE', 'LEASE_ACQUIRE_LIMIT', 'STOP_CONFIRM_FAILED', 'FORBIDDEN')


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

    mic_now = None  # Runner 가 넣는다: 지금 마이크 세대 (끊김 횟수)

    def _gen(self):
        mic_now = self.mic_now
        return (mic_now() if mic_now is not None else None, getattr(self, 'cut', 0))

    async def execute(self, result, *, mark=None, mic=None, **extra):
        """VoiceResult (dict) → 한 일 (outcome) 과 사건 하나."""
        command, outcome = result.get('command'), None
        try:
            if command != 'stop' and mark is not None and mark != self.mark():
                outcome = 'stale'
            elif command == 'stop':
                self.hub.stop(cause='user_stop')
                outcome = 'stopped'
            elif command is None:
                outcome = 'unknown'
            elif not result.get('drive'):
                outcome = 'unsupported'
            else:
                outcome = self.busy_reason() or await self._drive(result['drive'], mic)
            return outcome
        finally:
            self.audit(result, outcome or 'error', **extra)

    def audit(self, result, outcome, **extra):
        transcript = str(result.get('transcript', ''))[:200]
        said = COMMAND_KO.get(result.get('command'))
        # 화면 문장 (서버 VOICE_COMMAND 「{robot} 음성: {reason}」): 들린 글 · 한 일
        reason = f'「{transcript}」 → ' + (f'{said} {OUTCOME_KO.get(outcome, outcome)}' if said else OUTCOME_KO.get(outcome, outcome))
        self.hub._audit('VOICE_COMMAND', transcript=transcript, command=result.get('command'), outcome=outcome,
                        source='robot_mic', reason=reason[:240], **extra)

    def source(self, source, code):
        """소리 길 바뀜을 사건 VOICE_SOURCE 로 (Hub 루프에서). source 'go2' 면 본체, 'app' 이면 앱 소리를 쓰라는 뜻."""
        self.hub._audit('VOICE_SOURCE', source=source, why=code, reason=SOURCE_KO.get(code or source, SOURCE_KO['error']))

    def interrupt(self):
        """마이크를 잃음 (정지를 못 들음): 움직이는 음성 명령을 바로 멈추게 한다 (Codex 39 차 P1 · SF-03)."""
        self.cut = getattr(self, 'cut', 0) + 1

    async def _drive(self, drive, mic=None):
        axes, duration = [float(v) for v in drive['axes']], float(drive['duration_s'])
        if len(axes) != 3 or not 0 < duration <= 5:
            return 'unsupported'
        hub = self.hub
        base = self._gen()  # 이 세대에서 바뀌면 (마이크를 잃음) 움직이지 않는다
        if mic is not None:
            base = (mic, base[1])  # 받아쓰기 전에 본 세대로 (그 사이 끊김도 · Codex 40 차 P1)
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
                if self._gen() != base:
                    if hub.owner is self.key:
                        cmd(*Z)
                    return 'interrupted'  # 마이크를 잃음: 0 을 내고 멈춘다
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
