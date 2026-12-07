"""깨우기 말 「헤이 <이름>」 (A24 · 11/29). 소리 조각 끊기 · 이름 맞추기 · 깨움 → 명령 한 마디 흐름.

소리는 로봇 밖으로 나가지 않는다: 깨우기 말 판정은 이 로봇 안의 받아쓰기 (local) 로만 하고,
깨운 뒤 한 마디만 서버 음성 길로 보낸다 (runner.py).
"""
from difflib import SequenceMatcher
import math
import re
from array import array

RATE = 16000
FRAME = 480  # 30 ms

_L = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
_V = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'
_T = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'
# 받아쓰기가 「헤이」 를 영어로 적거나 ㅎ 을 흘리는 경우 (에이) 를 같은 소리로 본다.
HEY = ('헤이', '에이', '해이', 'hey', 'hay', 'hi', '하이')
# 정지 말은 이름 없이도 받는다 (정지 우선 · mai 11/29 20:19). 서버 voice.STOP_WORDS 와 같음.
STOP_WORDS = ('멈춰', '멈춤', '멈추', '정지', '스톱', '스탑', '그만')
# 이름 없이 받는 정지는 「정지 말만」 일 때 (그만큼 · 정지선 같은 보통 말에 섞인 낱말은 아님 · Codex P1).
# 「그만 따라와」 (따라가기 끝 · 팀장 12/06 04:32) 도 이름 없이 받는 정지 말 (Codex 05:40 막음 1).
_STOP_PHRASE = re.compile(r'(?:(?:그만\s?따라(?:와|와요|오세요|오지마)|멈춰|멈춤|멈추|정지|스톱|스탑|그만)(?:해|해요|하세요|해라|요|라|세요)?(?:주세요|줘|줘요)?){1,3}')


def stop_phrase(text):
    """들린 글 전체가 정지 말 (한두 번 되풀이까지) 이면 True. 앱 · 로봇 마이크 둘 다 이 함수로."""
    return bool(_STOP_PHRASE.fullmatch(flat(text)))


# 말 어디에든 이 낱말이 있으면 다른 명령보다 정지가 이긴다 (팀장 12/07 08:56: STOP 은 음성 · 앱 두 길뿐, 놓치면 안 됨).
# 긴 말 끝 「… 지금 바로 멈춰 주세요」 를 정지만 듣는 동안 놓쳤다 (wake_long_stop-1 · wake_over_cap_stop-1, 1de8 · 521d 모두).
STOP_ANY = ('멈춰', '멈춤', '멈추', '정지', '스톱', '스탑', 'stop')
# 로봇이 스스로 하는 말 가운데 정지 낱말이 든 것 (voice-replies/make.py · runner CUES). 이 메아리로는 정지하지 않는다
# (풀기 뒤 「정지 잠금을 해제했습니다」 메아리가 다시 잠그지 않게). 「멈춰」 처럼 말 전체가 정지 말이면 메아리여도 정지 (예전 그대로).
ROBOT_STOP_SAYS = ('정지했습니다', '정지하였습니다', '동작을 멈추었습니다', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.',
                   '정지 잠금 중입니다. 앱에서 정지를 풀어 주세요.', '정지 잠금을 해제했습니다.', '사람을 놓쳐서 멈췄습니다.',
                   '정지 잠금 모드가 활성화되어 있습니다.')


def robot_echo(text):
    """정지 낱말이 든 로봇 자기 말 (ROBOT_STOP_SAYS) 의 메아리면 True: 들린 정지 낱말이 모두 그 로봇 말에 있고,
    들린 글 자모의 70 % 이상이 차례대로 들어 있음. 사람 「멈춰」 가 겹치면 그 낱말이 로봇 말에 없어 메아리가 아니다."""
    f = flat(text)
    words = [w for w in STOP_ANY if w in f]
    if not words:
        return False
    heard = jamo(f)
    for say in ROBOT_STOP_SAYS:
        if not all(w in flat(say) for w in words):
            continue
        blocks = SequenceMatcher(None, heard, jamo(flat(say)), autojunk=False).get_matching_blocks()
        if sum(b.size for b in blocks) >= 0.7 * len(heard):
            return True
    return False


def stop_anywhere(text):
    """정지 낱말 (STOP_ANY) 이 말 어디에든 있고, 로봇 자기 말 (ROBOT_STOP_SAYS) 의 메아리가 아니면 True."""
    return any(w in flat(text) for w in STOP_ANY) and not robot_echo(text)


def stop_said(text, names, threshold=0.75):
    """정지 말이 들어 있으면 True: 말 전체가 정지 말 · 말 어디에든 정지 낱말 (stop_anywhere) · 「헤이 <이름> + 정지 말」
    (명령이 도는 동안 마이크가 이것만 본다 · Codex 4 차 P1 · 팀장 12/07 08:56 정지 우선)."""
    if stop_phrase(text) or stop_anywhere(text):
        return True
    hit = match(text, names, threshold)
    # 이름을 부른 뒤에는 보통 정지 규칙 (정지 낱말이 들어 있으면): 「헤이 풋홀드 제발 멈춰」 (Codex 8 차 P1)
    return hit is not None and any(w in flat(hit[1]) for w in STOP_WORDS)


def flat(text):
    return re.sub(r'[\s\W_]+', '', (text or '').lower())


def jamo(text):
    out = []
    for c in text:
        s = ord(c) - 0xAC00
        if 0 <= s < 11172:
            out += [_L[s // 588], _V[s % 588 // 28], _T[s % 28].strip()]
        else:
            out.append(c)
    return ''.join(out)


def match(text, names, threshold=0.75, greeting=False):
    """들린 글이 「헤이 <이름>」 으로 시작하면 (점수, 남은 글) · 아니면 None.

    이름은 자모로 풀어 비슷함 (difflib) 을 본다. 받아쓰기가 「풋홀드」 를 「폿폴드」 로 적어도 맞게.
    앞에 붙은 「헤이」 는 없어도 되지만 그때는 이름만으로 더 높은 점수를 요구한다 (아무 말이나 깨우지 않게).
    greeting=True (깨움 판정): 「헤이」 (또는 그 비슷한 소리) 가 실제로 들려야 한다. 받아쓰기 안내 글에 「헤이 <이름>」 이 있어
    짧은 다른 말 (「돌아」 0.4 s) 을 이름 그대로 「풋홀드.」 로 적는 일이 있었다 (12/03 드라이런 4 번 중 1 번 헛깨움).
    """
    f = flat(text)
    if not f:
        return None
    best = None
    for name in names:
        n = jamo(flat(name))
        if not n:
            continue
        for hey in ('',) + HEY:
            if hey and not f.startswith(hey):
                continue
            if greeting and not hey:
                continue
            rest = f[len(hey):]
            # 이름 길이 근처의 앞부분을 잘라 견준다 (한 글자 덜 · 더 들린 경우까지).
            for cut in range(1, min(len(rest), len(name) + 3) + 1):
                score = SequenceMatcher(None, n, jamo(rest[:cut])).ratio()
                need = threshold if hey else max(threshold, 0.9)
                if score >= need and (best is None or score > best[0]):
                    best = (round(score, 3), rest[cut:])
        # 「헤이」 까지 한 덩어리로 견준다: 받아쓰기가 첫 소리를 바꿔 적는 경우 (비이 풋홀드 · 해이풋홀드).
        # 단, 이름 쪽 자모가 threshold 만큼 실제로 맞아야 한다: 짧은 이름 (X) 은 「헤이」 만으로도 전체 점수가 높게 나옴 (Codex P1).
        greet = len(jamo('헤이'))
        whole = jamo('헤이' + flat(name))
        for cut in range(1, min(len(f), len(name) + 5) + 1):
            matcher = SequenceMatcher(None, whole, jamo(f[:cut]))
            score = matcher.ratio()
            blocks = matcher.get_matching_blocks()
            named = sum(max(0, min(a + size, len(whole)) - max(a, greet)) for a, _, size in blocks)
            # 깨움 판정에서는 「헤이」 자모 넷 중 둘은 맞아야 (해이 · 비이 · 에이 는 됨, 이름만은 안 됨)
            hey_heard = sum(max(0, min(a + size, greet) - a) for a, _, size in blocks if a < greet)
            if greeting and hey_heard < 2:
                continue
            if score >= threshold + 0.03 and named >= threshold * len(n) and (best is None or score > best[0]):
                best = (round(score, 3), f[cut:])
    return best


# Whisper 되묻기 (빠른 글로 판정이 안 선 말) 가 「헤이 <이름>」 을 들었다고 할 때, 빠른 글 (기본 · 위상 바꾼 둘) 가운데 하나는
# 이만큼 「헤이 <이름>」 에 가까워야 받는다. Whisper 는 안내 글 (헤이 <이름>) 을 흐린 소리에 그대로 적는 일이 있다
# (false-ack-1-dds: SenseVoice 「내 투표」 → Whisper 「헤이 풋홀드.」 위상 40 가지 모두 헛깨움). 12/07 재현: 깨움 말 없는
# 녹음 10 개 × 위상 40 의 빠른 글은 최대 0.42, SenseVoice 가 틀리게 적은 진짜 깨움 (에이프플 · 이 포톨트) 은 0.56 이상.
WHISPER_WAKE_NEAR = 0.5


def near_wake(text, name):
    """글 앞부분이 「헤이 <이름>」 과 자모로 얼마나 비슷한가 (0 ~ 1)."""
    f, whole = flat(text), jamo('헤이' + flat(name))
    return max((SequenceMatcher(None, whole, jamo(f[:cut])).ratio() for cut in range(1, min(len(f), len(name) + 5) + 1)),
               default=0.0)


def level_db(samples):
    if not samples:
        return -120.0
    rms = math.sqrt(sum(x * x for x in samples) / len(samples))
    return 20 * math.log10(max(rms, 1.0) / 32768)


class Segmenter:
    """16 kHz mono s16 소리를 말 한 마디씩 자른다 (소리 크기 기준, 모델 없음).

    min_s 는 소리 난 시간 (딸깍 · 문 소리는 말이 아님). 바닥 소음보다 margin_db 크면 말, quiet_s 동안 조용하면 끝. 너무 긴 말은 max_s 에서 끊는다.
    """

    def __init__(self, *, margin_db=12.0, floor_db=-50.0, quiet_s=0.45, min_s=0.15, max_s=6.0, pre_s=0.2,
                 warm_s=0.0, relearn=False, peek_s=None):
        """warm_s: 처음 이만큼은 듣지 않고 바닥 소음만 배운다 (늘 나는 소음이 큰 본체 마이크).
        relearn: max_s 까지 끊김 없이 「말」 이면 그것은 소음으로 보고 바닥을 그 크기로 올린다.
        peek_s: 말 도중 이만큼 조용하면 그때까지의 말을 한 번 미리 보여 준다 (take_peek · 빠른 깨움 판정, 팀장 12/07 03:34
        「1 초 안에 대답」). 말 끊김 (quiet_s) 은 그대로: 미리 본 말이 깨움이 아니면 끝까지 듣는다."""
        self.margin_db, self.min_floor = margin_db, floor_db
        self.warm = int(warm_s * RATE / FRAME)
        self.warm_db = []
        self.relearn = relearn
        self.dbs = []
        self.noise = floor_db
        self.quiet_frames = int(quiet_s * RATE / FRAME)
        self.min_frames, self.max_frames = int(min_s * RATE / FRAME), int(max_s * RATE / FRAME)
        self.pre = int(pre_s * RATE / FRAME)
        self.peek_frames = int(peek_s * RATE / FRAME) if peek_s else None
        self.peek, self.peeked = None, False
        self.buf = array('h')
        self.frames = []  # 지금 말 (프레임 목록)
        self.recent = []  # 말 앞 여유
        self.loud = self.silent = 0
        self.speaking = False

    def reset(self):
        self.buf = array('h')
        self.frames, self.recent = [], []
        self.loud = self.silent = self.voiced = 0
        self.speaking = False
        self.peek, self.peeked = None, False

    def take_peek(self):
        """말 도중 미리 본 조각 (없으면 None). 한 말에 한 번."""
        peek, self.peek = self.peek, None
        return peek

    def feed(self, pcm):
        """bytes (s16le) → 끝난 말 (bytes) 목록."""
        self.buf.frombytes(pcm)
        out = []
        while len(self.buf) >= FRAME:
            frame, self.buf = self.buf[:FRAME], self.buf[FRAME:]
            db = level_db(frame)
            if self.warm:
                self.warm -= 1
                self.warm_db.append(db)
                if not self.warm:
                    self.noise = sorted(self.warm_db)[len(self.warm_db) // 2]
                continue
            loud = db > max(self.noise, self.min_floor) + self.margin_db
            if not self.speaking:
                if not loud:  # 조용할 때만 바닥 소음을 천천히 따라간다
                    self.noise = 0.95 * self.noise + 0.05 * db
                self.recent = (self.recent + [frame])[-(self.pre + 2):]
                self.loud = self.loud + 1 if loud else 0
                if self.loud >= 2:
                    self.speaking, self.frames, self.silent, self.voiced = True, list(self.recent), 0, 2
                    self.dbs = []
                    self.peek, self.peeked = None, False
                continue
            self.frames.append(frame)
            if self.relearn:
                self.dbs.append(db)
            self.silent = 0 if loud else self.silent + 1
            self.voiced += loud
            if (self.peek_frames and not self.peeked and self.silent == self.peek_frames
                    and self.voiced >= self.min_frames and self.silent < self.quiet_frames):
                self.peeked = True
                self.peek = b''.join(f.tobytes() for f in self.frames[:len(self.frames) - self.silent + 2])
            if self.relearn and len(self.frames) >= self.max_frames and self.silent < self.quiet_frames:
                self.noise = sorted(self.dbs)[len(self.dbs) // 2]  # 6 s 내내 「말」: 소음이었다
                self.speaking, self.frames, self.recent, self.loud, self.dbs = False, [], [], 0, []
                continue
            if self.silent >= self.quiet_frames or len(self.frames) >= self.max_frames:
                self.dbs = []
                body = self.frames[:len(self.frames) - self.silent + 2] if self.silent else self.frames
                if self.voiced >= self.min_frames:  # 소리 난 시간만 센다 (앞 여유 · 끝 쉼 빼고)
                    out.append(b''.join(f.tobytes() for f in body))
                self.speaking, self.frames, self.recent, self.loud = False, [], [], 0
                self.peek = None
        return out


class Flow:
    """깨움 → 명령 한 마디. step(말) 은 할 일 하나를 돌려준다.

    ('ignore', None): 깨우기 말 아님 (소리는 버린다) · ('wake', None): 대답하고 다음 한 마디를 기다림 ·
    ('command', 말): 이 말을 서버로 · ('stop', 말): 이름 없는 정지 말 (바로 정지) · ('timeout', None): 기다리다 아무 말 없음.
    """

    def __init__(self, local, names, *, now, listen_s=6.0, threshold=0.75):
        self.local, self.names, self.now = local, list(names), now
        self.listen_s, self.threshold = listen_s, threshold
        self.until = None
        self.last = None  # 마지막 판정 (기록용, 글은 깨운 경우에만)

    def expired(self):
        if self.until is not None and self.now() >= self.until:
            self.until = None
            return True
        return False

    def hear(self, utterance):
        """빠른 받아쓰기 글. local 에 정확한 받아쓰기 (full) 가 따로 있으면 그것은 판정이 안 설 때만 (step · stop_heard)."""
        return self.local(utterance)

    def _again(self, utterance):
        """빠른 받아쓰기를 시작 위치만 바꿔 다시 (SenseVoice.again · Dual.again). 없으면 빈 목록."""
        again = getattr(self.local, 'again', None)
        return [] if again is None else again(utterance)

    def _texts(self, utterance):
        """빠른 글, 그다음 (필요할 때만 계산하는) 다시 받아쓴 글들."""
        yield self.hear(utterance)
        yield from self._again(utterance)

    def _full(self, utterance):
        full = getattr(self.local, 'full', None)
        return None if full is None else full(utterance)

    def stop_heard(self, utterance):
        """정지만 듣는 동안: (정지인가, 글). 빠른 글이 정지가 아니면 정확한 받아쓰기로 한 번 더 (정지 놓침을 늘리지 않게)."""
        heard = self.hear(utterance)
        if stop_said(heard, self.names, self.threshold):
            return True, heard
        again = self._full(utterance)
        if again is None:
            return False, heard
        return stop_said(again, self.names, self.threshold), again

    def _decide(self, heard):
        if stop_said(heard, self.names, self.threshold):  # 정지 말이 먼저 (헤이 <이름> 멈춰 도 서버 없이 · Codex 5 차 P2)
            self.last = {'heard': heard, 'score': None}
            return 'stop'
        hit = match(heard, self.names, self.threshold, greeting=True)  # 깨움은 「헤이 <이름>」 이 들릴 때만
        self.last = None if hit is None else {'heard': heard, 'score': hit[0]}
        if hit is None:
            return 'ignore'
        if len(hit[1]) >= 2:  # 「헤이 풋홀드 앞으로」 한숨에: 같은 말을 명령으로
            return 'command'
        return 'wake'

    def step(self, utterance, peek=False):
        """peek=True: 말 도중 미리 본 조각 (Segmenter.take_peek). 깨움 (「헤이 <이름>」 뒤 아무것도 없음) 일 때만 'wake',
        아니면 ('pending', None) 이고 상태를 바꾸지 않는다 (말이 끝나면 보통 판정)."""
        if peek:
            if self.until is not None:
                return 'pending', None
            # 빠른 글이 깨움이 아니면 시작 위치만 바꿔 한 번 더 (조각 경계에서 이름을 놓치지 않게 · 12/07 「1 초 안」)
            for heard in self._texts(utterance):
                hit = match(heard, self.names, self.threshold, greeting=True)
                if hit is not None and len(hit[1]) < 1 and not stop_said(heard, self.names, self.threshold):
                    break
            else:
                return 'pending', None
            self.last = {'heard': heard, 'score': hit[0]}
            self.until = self.now() + self.listen_s
            return 'wake', None
        if self.until is not None and self.now() < self.until:
            until, self.until = self.until, None
            heard = self.hear(utterance)  # 깨운 뒤에도 정지 말은 서버를 기다리지 않고 바로 (Codex P1)
            rest = strip_ack(heard)
            if rest is None:  # 「네, 말씀하세요」 메아리만: 창은 그대로 (대답 동안에도 듣는다 · 팀장 12/07 03:34)
                self.until = until
                self.last = {'heard': heard, 'score': None}
                return 'echo', None
            self.last = {'heard': rest, 'score': None}
            if not stop_phrase(rest) and robot_echo(rest):
                # 로봇 자기 안내음 (「정지 잠금을 해제했습니다」 · 「정지하였습니다」) 메아리: 서버로 보내지 않는다. 서버가 「정지」 를
                # 읽어 STOP 을 걸었다 (Codex 12/07 09:16). 창은 그대로, 사람이 겹쳐 말한 「멈춰」 는 메아리가 아니라 아래에서 정지.
                # 빠른 글이 사람 말을 묻었을 수 있어 정확한 받아쓰기로 한 번 더 (메아리 아닌 정지 낱말이면 정지).
                again = self._full(utterance)
                again = None if again is None else strip_ack(again)  # 대답 메아리는 떼고 본다
                if again is not None and stop_said(again, self.names, self.threshold):
                    self.last = {'heard': again, 'score': None}
                    return 'stop', utterance
                self.until = until
                return 'echo', None
            if stop_said(rest, self.names, self.threshold):  # 「헤이 <이름> 멈춰」 도 (Codex 6 차 P2)
                return 'stop', utterance
            return 'command', utterance
        self.until = None
        fast = [self.hear(utterance)]
        kind = self._decide(fast[0])
        for heard in self._again(utterance) if kind == 'ignore' else ():
            fast.append(heard)
            kind = self._decide(heard)  # 빠른 글을 시작 위치만 바꿔 다시 (Whisper 보다 먼저 · 팀장 12/07 「기본은 빠른 것」)
            if kind != 'ignore':
                break
        if kind == 'ignore':
            again = self._full(utterance)  # 그래도 판정이 안 섬: 정확한 받아쓰기 (예전 길) 로 한 번 더
            if again is not None:
                kind = self._decide(again)
                # 이름으로 깨움 · 명령은 빠른 글도 그 소리에 가까울 때만 (Whisper 헛들음 · 잘못 깨움은 치명적, 팀장 12/07). 정지는 그대로.
                if kind in ('wake', 'command') and max(near_wake(t, self.names[0]) for t in fast) < WHISPER_WAKE_NEAR:
                    self.last, kind = None, 'ignore'
        if kind == 'stop':
            return 'stop', utterance
        if kind == 'command':
            return 'command', utterance
        if kind == 'ignore':
            return 'ignore', None
        self.until = self.now() + self.listen_s
        return 'wake', None


# 깨움 대답 「네, 말씀하세요.」 (voice-replies/wake.wav). 대답 동안 · 직후에 끝난 말에서 이 메아리를 떼어 낸다.
ACK_WORDS = jamo('네말씀하세요')


def strip_ack(text):
    """대답 메아리를 앞에서 떼고 남은 글. 메아리뿐이면 None. 메아리가 없으면 글 그대로."""
    f = flat(text)
    best = None
    for cut in range(2, min(len(f), 9) + 1):
        score = SequenceMatcher(None, ACK_WORDS, jamo(f[:cut])).ratio()
        if score >= 0.7 and (best is None or score >= best[0]):
            best = (score, cut)
    if best is None:
        return text
    rest = f[best[1]:]
    return rest if len(rest) >= 2 else None
