"""음성 명령 (A6 · 11/29). 녹음 조각 → 이 서버 안 STT (faster-whisper, CPU) → 정해진 낱말 → 명령.

소리는 이 서버 밖으로 나가지 않는다 (모델은 FH_VOICE_MODEL 디렉터리, 내려받지 않는다).
정지는 이 자리에서 STOP 길로 건다. 그 밖의 명령은 화면이 지금 쓰는 WS 길로 보낸다 (contracts VoiceResult 주석).
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import io
import math
import os
import logging
import re
import threading
import time
from uuid import UUID

from fastapi import Request

from apps.contracts import models as C

log = logging.getLogger(__name__)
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

# 정지: 띄어쓰기 · 문장부호를 지운 글 어디에든 있으면 정지 (안전 쪽, 「전진 말고 멈춰」 · 「멈추지 마」 도 정지).
STOP_WORDS = ('멈춰', '멈춤', '멈추', '정지', '스톱', '스탑', '그만')
# 그 밖: 말 전체가 정해진 말 (+ 높임 · 부탁 끝말) 일 때만 (Codex 07203ea8 P1: 「앞으로도 잘 부탁해」 를 전진으로
# 읽지 않는다. 「전진하지 마」 · 「전진 후진」 도 명령 없음).
WORDS = {
    'stop': STOP_WORDS,
    'return': ('복귀', '돌아와', '돌아오세요', '귀환', '충전하러가', '충전하러가세요', '집으로가', '집으로가세요', '집으로'),
    'resume': ('재개', '계속', '계속가', '계속가세요'),
    'turn_left': ('왼쪽으로돌아', '좌회전', '왼쪽돌아'),
    'turn_right': ('오른쪽으로돌아', '우회전', '오른쪽돌아'),
    'turn_around': ('돌아', '뒤로돌아', '뒤돌아', '뒤돌라', '돌라', '반대로', '반대로돌아'),  # 뒤돌라: SenseVoice 가 적은 꼴 (12/05)
    'left': ('왼쪽', '왼쪽으로', '좌로', '왼쪽으로가', '왼쪽으로가세요'),
    'right': ('오른쪽', '오른쪽으로', '우로', '오른쪽으로가', '오른쪽으로가세요'),
    'back': ('후진', '뒤로', '뒤로가', '뒤로가세요'),
    'forward': ('전진', '앞으로', '앞으로가', '앞으로가세요', '직진'),
    'sit': ('앉아', '앉으세요'),
    # 엎드려 는 sit 에서 뗌 (11/30 mai 11:58): 계약에 lie_down 이 따로 있고, Go2 의 stand_down 은 «엎드림» 그대로라
    # 이 말이 정확히 그 자세다. 앉아 는 Go2 Sit 동작 (화면 「앉기」 단추와 같은 길 · 12/04 LIST 06).
    'lie_down': ('엎드려', '엎드리세요', '엎드리'),
    'stand': ('일어나', '일어나세요', '일어서', '일어서세요'),
    'Stretch': ('기지개', '기지개켜', '기지개펴'),
    'Hello': ('악수',),
    'Heart': ('하트',),
    'Greet': ('인사',),
    'status': ('상태', '상태알려', '상태보고', '상태말해'),  # 몸 명령 없음: 말로 상태만
    # 18:59 OWNER-1859 「Hey Foothold, QR 등록」: 몸 명령 없음. 로봇 마이크면 에이전트가 QR 읽기 대기를 켠다.
    'pair_qr': ('QR등록', 'qr등록', 'Qr등록', '큐알등록', '큐아르등록'),
    # 「헤이 풋홀드, 따라와」 · 「Follow Me」 (팀장 12/06 04:32): 앞 카메라 사람 박스 + 깊이로 1 m 안팎 따라감 (agent_voice.follow).
    # 「그만 따라와」 는 그만 (STOP_WORDS) 이 먼저라 정지
    'follow': ('따라와', '따라오세요', '따라와라', '따라오너라', '나따라와', '날따라와', '나를따라와',
               'followme', 'FollowMe', 'Followme', 'followMe', 'FOLLOWME', '팔로우미', '팔로미'),
}
ENDINGS = ('', '해', '해요', '해줘', '해주세요', '하세요', '하라', '요', '줘', '주세요', '네')  # 네: SenseVoice 가 「전진해」 를 「전진네」 로 (12/05)
PHRASES = {phrase + ending: name for name, phrases in WORDS.items() if name != 'stop'
           for phrase in phrases for ending in ENDINGS}
# 받아쓰기 안내 글 (낱말표의 말을 미리 알려 줌). 「앞으로 · 앞으로 가 · 뒤로 가」 가 없어 같은 소리를 로봇 안 받아쓰기
# (안내 글에 「앞으로 가」 있음) 는 「앞으로.」 로, 서버는 「아트로」 · 「하드로프」 로 적었다 (12/03 드라이런 · Jetson 줄에서 합침).
PROMPT = '전진, 앞으로, 앞으로 가, 후진, 뒤로 가, 왼쪽, 오른쪽, 돌아, 멈춰, 정지, 재개, 복귀, 앉아, 엎드려, 일어나, 기지개 켜, 악수, 하트, 인사해, 상태 알려줘, QR 등록, 따라와, Follow Me.'


def parse(text):
    """들린 글 → VoiceCommand 하나 또는 None (모름 · 정해진 말이 아님)."""
    return parse_amount(text)[0]


# 숫자 명령 (팀장 12/05 19:46 「2m 전진해 · 5m 전진해 · 90 도 돌기」). 받아쓰기가 숫자를 아라비아 숫자 (SenseVoice ·
# Whisper 「5미터」) 로도, 한글 (「이 미터 · 두 미터 · 구십 도」) 로도 적는다. 단위 앞 숫자를 읽고 그 덩어리를 뺀 나머지를 낱말표로 고른다.
_KO_DIGIT = {'영': 0, '공': 0, '일': 1, '한': 1, '하나': 1, '이': 2, '두': 2, '둘': 2, '삼': 3, '세': 3, '셋': 3, '사': 4, '네': 4,
             '넷': 4, '오': 5, '다섯': 5, '육': 6, '여섯': 6, '칠': 7, '일곱': 7, '팔': 8, '여덟': 8, '구': 9, '아홉': 9}
_KO_NUM = '(?:[일이삼사오육칠팔구]?백)?(?:[이삼사오육칠팔구]?십)?(?:영|공|하나|다섯|여섯|일곱|여덟|아홉|둘|셋|넷|[일이삼사오육칠팔구한두세네])?'
_NUM = r'(\d+(?:점\d+)?|' + _KO_NUM + r'(?:점[일이삼사오육칠팔구])?)'
# 미터: 「니터 · 메타」 는 SenseVoice 가 「2미터」 를 적은 꼴 (bench 12/05). 도: 숫자 바로 뒤 「도」 만 (「돌아」 의 돌 과 가름)
_METRE = re.compile(_NUM + r'(?:미터|니터|메터|메타|m(?![a-z]))', re.I)
_DEGREE = re.compile(_NUM + r'(?:도(?!라|아)|°)')


def _ko_number(word):
    if re.fullmatch(r'\d+(?:점\d+)?', word):
        return float(word.replace('점', '.'))
    whole, _, frac = word.partition('점')
    total, rest = 0, whole
    for unit, size in (('백', 100), ('십', 10)):
        if unit in rest:
            head, rest = rest.split(unit, 1)
            total += (_KO_DIGIT.get(head, 0) if head else 1) * size
    if rest:
        if rest not in _KO_DIGIT:
            return None
        total += _KO_DIGIT[rest]
    if frac:
        total += _KO_DIGIT.get(frac, 0) / 10
    return float(total) if whole or frac else None


def parse_amount(text):
    """들린 글 → (명령, 거리 m, 각도 도). 거리 · 각도가 없으면 None. 범위 밖 (거리 0.3 ~ 5 m · 각도 15 ~ 360 도) 이나
    명령과 맞지 않는 숫자 (「2미터 앉아」) 는 명령 없음 (움직이지 않는다)."""
    # 소수점은 지우기 전에 「점」 으로 (「0.5미터」 가 「05미터」 가 되지 않게)
    flat = re.sub(r'[\s\W_]+', '', re.sub(r'(?<=\d)[.,](?=\d)', '점', text or ''))
    if any(w in flat for w in STOP_WORDS):
        return 'stop', None, None
    distance = angle = None
    for pattern, kind in ((_METRE, 'm'), (_DEGREE, 'deg')):
        hit = pattern.search(flat)
        if hit is None or not hit.group(1):
            continue
        value = _ko_number(hit.group(1))
        if value is None:
            return None, None, None
        flat = flat[:hit.start()] + flat[hit.end():]
        if kind == 'm':
            distance = value
        else:
            angle = value
    command = PHRASES.get(flat)
    if command is None and (distance or angle):
        # 「앞으로 2미터 가」 → 「앞으로가」 · 「90도 돌아」 → 「돌아」 · 「2미터 가」 → 앞 (거리만 있고 방향이 없으면 앞)
        command = PHRASES.get(flat + '가') or ('forward' if distance and flat in ('가', '가요', '가줘', '가세요', '이동', '이동해') else None)
    if distance is None and angle is None:
        return command, None, None
    if distance is not None and (angle is not None or command not in ('forward', 'back', 'left', 'right')
                                 or not 0.3 <= distance <= C.VOICE_MAX_M):
        return None, None, None
    if angle is not None:
        if command == 'turn_around':  # 「90 도 돌아」: 방향 없는 돌기는 왼쪽 (반시계, 화면 회전 + 와 같은 쪽)
            command = 'turn_left'
        if command not in ('turn_left', 'turn_right') or not 15 <= angle <= 360:
            return None, None, None
    return command, distance, angle


# 「(물체 이름) 으로 가」 (팀장 12/05 22:10 · detect-2216): 이름은 detect.VOCAB 의 한국어 이름 (별칭 ALIASES) 일 때만.
# 「가방으로 가 · 의자 쪽으로 가줘 · 문까지 가 · 사람한테 가」. 그 밖 (「집으로 가」 = 복귀 등 낱말표 말) 은 낱말표가 먼저.
_GOTO = re.compile(r'^(.+?)(?:쪽으로|으로|로|까지|한테|에게|앞으로)(?:가|가줘|가요|가세요|가봐|가자|이동|이동해|이동해줘)$')


def parse_goto(text):
    """들린 글 → 탐지 이름 하나 또는 None. 낱말표 명령 (parse_amount) 이 없을 때만 부른다."""
    from .detect import enabled, name_of
    if not enabled():
        return None
    flat = re.sub(r'[\s\W_]+', '', text or '')
    hit = _GOTO.match(flat)
    return name_of(hit.group(1)) if hit else None


def result(transcript, command, stop_delivered=None, distance_m=None, angle_deg=None, target=None):
    drive = DRIVES.get(command)
    if drive and (distance_m or angle_deg):  # 화면 길 (앱 마이크): 같은 속도로 시간을 늘인다 (VoiceDrive 상한 5 s 안)
        speed = max(abs(v) for v in drive[0])
        need = (distance_m if distance_m else math.radians(angle_deg)) / speed
        drive = (drive[0], round(min(5.0, max(0.5, need)), 2))
    return C.VoiceResult(distance_m=distance_m, angle_deg=angle_deg, target=target if command == 'go_to' else None,
        transcript=transcript[:200], command=command,
        stop_delivered=stop_delivered if command == 'stop' else None,
        drive=C.VoiceDrive(axes=drive[0], duration_s=drive[1]) if drive else None,
        run_op=command if command in ('resume', 'return') else None,
        # 앉아 는 엎드려 (stand_down) 가 아니다 (LIST 06): 화면이 command sit 을 「앉기」 단추 (Sit 동작) 길로 보낸다.
        posture={'lie_down': 'stand_down', 'stand': 'stand_up'}.get(command),
        action=command if command in C.VOICE_ACTIONS else None)


class Unavailable(Exception):
    pass


class Transcriber:
    """한 번에 하나씩 (CPU), 기다리는 것은 둘까지. 모델은 처음 쓸 때 읽는다."""

    def __init__(self, model_dir=None, threads=None, waiting=2):
        self.model_dir = model_dir or os.environ.get('FH_VOICE_MODEL', MODEL_DIR)
        self.threads = int(threads or os.environ.get('FH_VOICE_THREADS', '4'))
        self.executor = ThreadPoolExecutor(1, thread_name_prefix='fh-voice')
        self.capacity, self.busy = 1 + waiting, 0
        self.model = None
        self.ready = None  # available(): None = not checked yet
        self.loading = threading.Lock()  # the probe thread and the worker may both load first
        self.probing, self.probed_at = False, None

    RETRY_S = 30.0

    def available(self):
        """STT can run here: av imports and the model actually initialized (Codex daee1e88 P2).

        Never waits and never raises (Codex ea0233dd P2): /auth/session only reads the last answer. Loading runs
        in its own thread outside any request or DB transaction; until it finishes the answer is False. A False
        answer is probed again after RETRY_S (model installed or repaired later), and a /voice worker load that
        succeeds sets it True at once."""
        if self.ready is not True and not self.probing and (
                self.probed_at is None or time.monotonic() - self.probed_at >= self.RETRY_S):
            self.probing = True
            threading.Thread(target=self._probe, name='fh-voice-probe', daemon=True).start()
        return self.ready is True

    def _probe(self):
        try:
            self._load()
            import av  # noqa: F401
        except Exception:  # any failure of optional STT (ImportError, OSError from a native library, ...)
            log.warning('voice STT not available', exc_info=True)
            self.ready = False
        else:
            self.ready = True
        finally:
            self.probed_at, self.probing = time.monotonic(), False

    def _load(self):
        with self.loading:
            model = self._load_once()
        self.ready = True  # a worker load that works also tells /auth/session (Codex ea0233dd P2)
        return model

    def _load_once(self):
        if self.model is None:
            try:
                from faster_whisper import WhisperModel
            except Exception as exc:  # ImportError, or OSError from a native dependency
                raise Unavailable('faster_whisper not installed') from exc
            # tokenizer.json 이 없으면 faster-whisper 가 HF 에서 내려받는다: 밖으로 나가지 않게 여기서 거절 (Codex P2).
            if not all(os.path.isfile(os.path.join(self.model_dir, f)) for f in ('model.bin', 'tokenizer.json')):
                raise Unavailable('model missing')
            try:
                self.model = WhisperModel(self.model_dir, device='cpu', compute_type='int8', cpu_threads=self.threads)
            except Exception as exc:  # broken or partial model files: no voice here, never a 500
                raise Unavailable('model failed to load') from exc
        return self.model

    @staticmethod
    def decode(audio):
        """16 kHz mono float32, stopping as soon as MAX_SECONDS is passed (Codex P2: a long compressed clip
        must not hold the only worker while a spoken STOP waits)."""
        try:
            import av
        except Exception as exc:
            raise Unavailable('av not installed') from exc
        import numpy as np
        limit, total, chunks = int(MAX_SECONDS * RATE), 0, []
        try:
            with av.open(io.BytesIO(audio), mode='r') as container:
                resampler = av.AudioResampler(format='s16', layout='mono', rate=RATE)
                def take(frames):
                    nonlocal total
                    for out in frames:
                        pcm = out.to_ndarray().reshape(-1)
                        total += len(pcm)
                        if total > limit:
                            raise OverflowError()
                        chunks.append(pcm)
                for frame in container.decode(audio=0):
                    take(resampler.resample(frame))
                take(resampler.resample(None))
        except OverflowError:
            raise ValueError('length') from None
        except Exception as exc:
            raise ValueError('decode') from exc
        if not total:
            raise ValueError('length')
        return np.concatenate(chunks).astype(np.float32) / 32768.0

    def _run(self, audio, prompt=PROMPT):
        model = self._load()
        samples = self.decode(audio)
        segments, _ = model.transcribe(samples, language='ko', beam_size=5, initial_prompt=prompt,
                                       condition_on_previous_text=False, vad_filter=False)
        # 말이 없는 조각에서 지어낸 글 (낱말표 단어 포함) 로 움직이지 않게 no_speech 가 높은 토막은 버린다.
        return ''.join(s.text for s in segments if s.no_speech_prob < 0.6).strip()

    async def __call__(self, audio, prompt=PROMPT):
        # A slot lives as long as the executor work, not the request (Codex P2): a caller that goes away
        # does not free room while its clip is still queued or being transcribed.
        if self.busy >= self.capacity:
            raise BlockingIOError()
        self.busy += 1
        work = asyncio.get_running_loop().run_in_executor(self.executor, self._run, *((audio,) if prompt is PROMPT else (audio, prompt)))
        work.add_done_callback(lambda _: setattr(self, 'busy', self.busy - 1))
        return await asyncio.shield(work)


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
