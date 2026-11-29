"""음성 명령 (A6 · 11/29). 녹음 조각 → 이 서버 안 STT (faster-whisper, CPU) → 정해진 낱말 → 명령.

소리는 이 서버 밖으로 나가지 않는다 (모델은 FH_VOICE_MODEL 디렉터리, 내려받지 않는다).
정지는 이 자리에서 STOP 길로 건다. 그 밖의 명령은 화면이 지금 쓰는 WS 길로 보낸다 (contracts VoiceResult 주석).
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import io
import os
import re
from uuid import UUID

from fastapi import Request

from apps.contracts import models as C

MAX_BYTES = 512 * 1024
MAX_SECONDS = 10.0
RATE = 16000
TYPES = ('audio/webm', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/mp4', 'audio/mpeg')
MODEL_DIR = '/home/jay/data/models/faster-whisper-small'

# 이동 한 번의 크기 (시뮬 SI · SIM_CEILING 안). 화면이 duration_s 동안 cmd 로 넣고 0 으로 돌린다.
DRIVES = {
    'forward': ([0.5, 0.0, 0.0], 2.0),      # 1 m
    'back': ([-0.3, 0.0, 0.0], 2.0),        # 0.6 m
    'left': ([0.0, 0.3, 0.0], 2.0),         # 옆걸음 0.6 m
    'right': ([0.0, -0.3, 0.0], 2.0),
    'turn_left': ([0.0, 0.0, 0.8], 2.0),    # 약 90 도
    'turn_right': ([0.0, 0.0, -0.8], 2.0),
    'turn_around': ([0.0, 0.0, 0.8], 3.9),  # 약 180 도
}

# 낱말표: 띄어쓰기 · 문장부호를 지운 글에서 찾는다. 정지가 하나라도 들리면 정지 (안전 쪽).
WORDS = {
    'stop': ('멈춰', '멈춤', '멈추', '정지', '스톱', '스탑', '그만'),
    'return': ('복귀', '돌아와', '귀환', '충전하러', '집으로'),
    'resume': ('재개', '계속'),
    'turn_left': ('왼쪽으로돌', '좌회전', '왼쪽돌'),
    'turn_right': ('오른쪽으로돌', '우회전', '오른쪽돌'),
    'turn_around': ('돌아', '뒤로돌', '반대로'),
    'left': ('왼쪽', '좌로'),
    'right': ('오른쪽', '우로'),
    'back': ('후진', '뒤로'),
    'forward': ('전진', '앞으로', '직진'),
    'sit': ('앉아', '엎드려'),
    'stand': ('일어나', '일어서'),
}
# 더 긴 뜻이 짧은 뜻을 덮는다 (왼쪽으로 돌아 = turn_left, 돌아와 = return, 뒤로 돌아 = turn_around).
COVERS = {'turn_left': {'left', 'turn_around'}, 'turn_right': {'right', 'turn_around'},
          'return': {'turn_around'}, 'turn_around': {'back'}}
PROMPT = '전진, 후진, 왼쪽, 오른쪽, 돌아, 멈춰, 정지, 재개, 복귀, 앉아, 일어나.'


def parse(text):
    """들린 글 → VoiceCommand 하나 또는 None (모름 · 둘 이상)."""
    flat = re.sub(r'[\s\W_]+', '', text or '')
    found = {name for name, words in WORDS.items() if any(w in flat for w in words)}
    if 'stop' in found:
        return 'stop'
    for name, covered in COVERS.items():
        if name in found:
            found -= covered
    return found.pop() if len(found) == 1 else None


def result(transcript, command, stop_delivered=None):
    drive = DRIVES.get(command)
    return C.VoiceResult(
        transcript=transcript[:200], command=command,
        stop_delivered=stop_delivered if command == 'stop' else None,
        drive=C.VoiceDrive(axes=drive[0], duration_s=drive[1]) if drive else None,
        run_op=command if command in ('resume', 'return') else None,
        posture={'sit': 'stand_down', 'stand': 'stand_up'}.get(command))


class Unavailable(Exception):
    pass


class Transcriber:
    """한 번에 하나씩 (CPU), 기다리는 것은 둘까지. 모델은 처음 쓸 때 읽는다."""

    def __init__(self, model_dir=None, threads=None, waiting=2):
        self.model_dir = model_dir or os.environ.get('FH_VOICE_MODEL', MODEL_DIR)
        self.threads = int(threads or os.environ.get('FH_VOICE_THREADS', '4'))
        self.executor = ThreadPoolExecutor(1, thread_name_prefix='fh-voice')
        self.slots = asyncio.Semaphore(1 + waiting)
        self.model = None

    def _load(self):
        if self.model is None:
            try:
                from faster_whisper import WhisperModel
            except ImportError as exc:
                raise Unavailable('faster_whisper not installed') from exc
            if not os.path.isfile(os.path.join(self.model_dir, 'model.bin')):
                raise Unavailable('model missing')
            self.model = WhisperModel(self.model_dir, device='cpu', compute_type='int8', cpu_threads=self.threads)
        return self.model

    def _run(self, audio):
        model = self._load()
        from faster_whisper.audio import decode_audio
        try:
            samples = decode_audio(io.BytesIO(audio), sampling_rate=RATE)
        except Exception as exc:
            raise ValueError('decode') from exc
        if not 0 < len(samples) <= MAX_SECONDS * RATE:
            raise ValueError('length')
        segments, _ = model.transcribe(samples, language='ko', beam_size=5, initial_prompt=PROMPT,
                                       condition_on_previous_text=False, vad_filter=False)
        # 말이 없는 조각에서 지어낸 글 (낱말표 단어 포함) 로 움직이지 않게 no_speech 가 높은 토막은 버린다.
        return ''.join(s.text for s in segments if s.no_speech_prob < 0.6).strip()

    async def __call__(self, audio):
        if self.slots.locked():
            raise BlockingIOError()
        async with self.slots:
            return await asyncio.get_running_loop().run_in_executor(self.executor, self._run, audio)


async def read_audio(request, api_error):
    kind = request.headers.get('content-type', '').split(';')[0].strip().lower()
    if kind not in TYPES:
        raise api_error(415, 'VOICE_AUDIO_INVALID', '녹음 형식 (webm · ogg · wav · mp4) 을 확인하세요.')
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BYTES:
            raise api_error(413, 'VOICE_AUDIO_INVALID', '녹음이 너무 깁니다. 10 초 안으로 말해 주세요.')
    if not body:
        raise api_error(400, 'VOICE_AUDIO_INVALID', '녹음이 비어 있습니다.')
    return bytes(body)


def install(app, realtime, api_error, stop_records, transcriber=None):
    realtime.voice = transcriber or Transcriber()

    @app.post('/api/v1/robots/{robot_id}/voice')
    async def voice(robot_id: UUID, request: Request):
        if realtime.owner_connection is None:
            raise api_error(503, 'SERVER_BUSY', '실시간 중재기 연결을 확인하세요.')
        # 인증 · CSRF · 권한은 STOP 과 같다 (ROBOT_STOP). 글로 바꾸는 CPU 를 쓰기 전에 본다.
        await realtime.stop_actor(request.headers, request.cookies, robot_id)
        audio = await read_audio(request, api_error)
        try:
            transcript = await realtime.voice(audio)
        except BlockingIOError:
            raise api_error(503, 'VOICE_BUSY', '앞선 말을 알아듣는 중입니다. 잠시 뒤 다시 말해 주세요.')
        except Unavailable:
            raise api_error(503, 'VOICE_UNAVAILABLE', '이 서버에 음성 인식 모델이 없습니다.')
        except ValueError:
            raise api_error(400, 'VOICE_AUDIO_INVALID', '녹음을 읽지 못했습니다. 10 초 안으로 다시 말해 주세요.')
        command = parse(transcript)
        delivered = None
        if command == 'stop':
            # 글로 바꾸는 동안 권한이 바뀌었을 수 있어 STOP 앞에서 한 번 더 본다 (캐시면 DB 를 읽지 않음).
            actor, epoch = await realtime.stop_actor(request.headers, request.cookies, robot_id)
            records, reservations, delivered = stop_records(robot_id, actor, epoch)
            if reservations is not None:
                for reservation in reservations:
                    realtime.audit.commit(reservation)
            else:
                realtime.apply(records)
        return result(transcript, command, delivered).model_dump(mode='json')
