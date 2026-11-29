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
_STOP_PHRASE = re.compile(r'(?:(?:멈춰|멈춤|멈추|정지|스톱|스탑|그만)(?:해|해요|하세요|해라|하라|요|라|세요)?(?:주세요|줘|줘요)?){1,3}')


def stop_phrase(text):
    """들린 글 전체가 정지 말 (한두 번 되풀이까지) 이면 True. 앱 · 로봇 마이크 둘 다 이 함수로."""
    return bool(_STOP_PHRASE.fullmatch(flat(text)))


def stop_said(text, names, threshold=0.75):
    """정지 말만 이거나 「헤이 <이름> + 정지 말」 이면 True (명령이 도는 동안 마이크가 이것만 본다 · Codex 4 차 P1)."""
    if stop_phrase(text):
        return True
    # 따로 끊어 말한 정지 문장 (「정지. 봇 앞으로 가」): 이름에 붙여 읽지 않는다 (Codex 34 차 P1)
    if any(stop_phrase(part) for part in re.split(r'[.!?,。\n]+', text or '') if part.strip()):
        return True
    # 이름을 부른 뒤에는 보통 정지 규칙 (정지 낱말이 들어 있으면): 「헤이 풋홀드 제발 멈춰」 (Codex 8 차 P1)
    return stop_after_a_name(text, names, threshold)


def stop_after_a_name(text, names, threshold=0.75):
    """이름 하나하나로 맞춰 보아 어느 하나라도 남은 글에 정지 낱말이 있으면 True.
    별명이 겹칠 때 (풋홀드 · 풋홀드 정지) 긴 별명이 정지 낱말을 먹지 않게 (Codex 28 차 P1)."""
    for name in names:
        hit = match(text, [name], threshold)
        if hit is not None and any(w in flat(hit[1]) for w in STOP_WORDS):
            return True
    return False


def stop_in_follow_up(text, names, threshold=0.75):
    """깨운 뒤 따로 한 말: 이름 (있으면) 을 뺀 나머지에 정지 낱말이 들어 있으면 True (「앞으로 말고 멈춰」 · Codex 21 차 P1).
    이름 안의 정지 낱말 (정지봇) 은 보지 않는다."""
    if stop_said(text, names, threshold):
        return True
    if stop_after_a_name(text, names, threshold):
        return True
    hit = match(text, names, threshold)
    if hit is not None:  # 이름 안의 정지 낱말 (정지봇) 은 보지 않는다
        return False
    return any(w in flat(text) for w in STOP_WORDS)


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


def _better(score, left, best):
    """점수가 높은 쪽, 같으면 더 길게 맞춘 쪽 (남은 글이 짧은 쪽). 이름 순서와 상관없이 서버 · 로봇이 같은 이름을 고르게 (Codex 20 차 P2)."""
    return best is None or score > best[0] or (score == best[0] and left < len(best[1]))


def match(text, names, threshold=0.75, *, greeted=False):
    """들린 글이 「헤이 <이름>」 으로 시작하면 (점수, 남은 글) · 아니면 None.

    이름은 자모로 풀어 비슷함 (difflib) 을 본다. 받아쓰기가 「풋홀드」 를 「폿폴드」 로 적어도 맞게.
    앞에 붙은 「헤이」 는 없어도 되지만 그때는 이름만으로 더 높은 점수를 요구한다 (아무 말이나 깨우지 않게).
    greeted=True 면 인사 없는 이름만의 꼴은 보지 않는다 (서버가 깨운 뒤 말에서 다시 부른 경우만 이름을 빼게).
    """
    f = flat(text)
    if not f:
        return None
    best = None
    lead_stop = bool(_STOP_PHRASE.match(f))  # 인사 없이 정지 말로 시작: 비슷한 별명 (정지해용) 으로 빼지 않음 (Codex 27 차 P1)
    for name in names:
        n = jamo(flat(name))
        if not n:
            continue
        # 정지 말 그 자체인 별명 (「정지」) 은 「헤이」 로 분명히 부를 때만 이름으로 본다: 맨 「정지 …」 는 정지가 먼저 (Codex 24 · 26 차)
        stopname = stop_phrase(name) or (lead_stop and not f.startswith(flat(name)))  # 정지봇 앞으로 가 는 그대로
        for hey in HEY if greeted or stopname else ('',) + HEY:  # greeted: 「헤이」 (또는 바뀌어 적힌 인사) 가 붙은 꼴만
            if hey and not f.startswith(hey):
                continue
            rest = f[len(hey):]
            # 이름 길이 근처의 앞부분을 잘라 견준다 (한 글자 덜 · 더 들린 경우까지).
            for cut in range(1, min(len(rest), len(name) + 3) + 1):
                score = SequenceMatcher(None, n, jamo(rest[:cut])).ratio()
                need = threshold if hey else max(threshold, 0.9)
                if score >= need and _better(score, len(rest) - cut, best):
                    best = (score, rest[cut:])
        # 「헤이」 까지 한 덩어리로 견준다: 받아쓰기가 첫 소리를 바꿔 적는 경우 (비이 풋홀드 · 해이풋홀드).
        # 단, 이름 쪽 자모가 threshold 만큼 실제로 맞아야 한다: 짧은 이름 (X) 은 「헤이」 만으로도 전체 점수가 높게 나옴 (Codex P1).
        greet = len(jamo('헤이'))
        whole = jamo('헤이' + flat(name))
        if lead_stop and not f.startswith(flat(name)) and not any(f.startswith(x) for x in HEY):
            continue  # 정지 말로 시작: 흐린 인사 + 별명으로 정지 말을 먹지 않는다 (Codex 33 차 P1)
        for cut in range(1, min(len(f), len(name) + 5) + 1):
            matcher = SequenceMatcher(None, whole, jamo(f[:cut]))
            score = matcher.ratio()
            blocks = matcher.get_matching_blocks()
            named = sum(max(0, min(a + size, len(whole)) - max(a, greet)) for a, _, size in blocks)
            hello = sum(max(0, min(a + size, greet) - a) for a, _, size in blocks)  # 인사 쪽 자모가 실제로 맞은 수
            if (greeted or stopname) and hello * 2 < greet:  # 인사 없는 별명만 (「왼쪽으로 돌아」) 은 다시 부른 말이 아님
                continue
            if score >= threshold + 0.03 and named >= threshold * len(n) and _better(score, len(f) - cut, best):
                best = (score, f[cut:])
    return None if best is None else (round(best[0], 3), best[1])  # 고른 뒤에만 반올림 (같은 점수 비교가 순서에 안 흔들리게 · Codex 23 차 P2)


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
                 warm_s=0.0, relearn=False):
        """warm_s: 처음 이만큼은 듣지 않고 바닥 소음만 배운다 (늘 나는 소음이 큰 본체 마이크).
        relearn: max_s 까지 끊김 없이 「말」 이면 그것은 소음으로 보고 바닥을 그 크기로 올린다."""
        self.margin_db, self.min_floor = margin_db, floor_db
        self.warm = int(warm_s * RATE / FRAME)
        self.warm_db = []
        self.relearn = relearn
        self.dbs = []
        self.noise = floor_db
        self.quiet_frames = int(quiet_s * RATE / FRAME)
        self.min_frames, self.max_frames = int(min_s * RATE / FRAME), int(max_s * RATE / FRAME)
        self.pre = int(pre_s * RATE / FRAME)
        self.buf = array('h')
        self.frames = []  # 지금 말 (프레임 목록)
        self.recent = []  # 말 앞 여유
        self.loud = self.silent = self.low = 0
        self.speaking = False
        self.capped = []

    def reset(self):
        self.buf = array('h')
        self.frames, self.recent = [], []
        self.loud = self.silent = self.voiced = 0
        self.speaking = False

    def feed(self, pcm):
        """bytes (s16le) → 끝난 말 (bytes) 목록."""
        self.buf.frombytes(pcm)
        out = []
        self.capped = []  # out 과 같은 순서: True 면 6 s 내내 「말」 이라 소음으로 본 덩이 (정지 말만 본다)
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
                if not loud:  # 조용할 때만 바닥 소음을 따라간다: 오를 때는 천천히 · 내릴 때는 0.3 s 이어질 때 (Codex 30 · 39 차)
                    self.low = self.low + 1 if db < self.noise - 3 else 0
                    if self.low >= 10:
                        self.noise, self.low = db, 0
                    elif db >= self.noise:
                        self.noise = 0.95 * self.noise + 0.05 * db
                self.recent = (self.recent + [frame])[-(self.pre + 2):]
                self.loud = self.loud + 1 if loud else 0
                if self.loud >= 2:
                    self.speaking, self.frames, self.silent, self.voiced = True, list(self.recent), 0, 2
                    self.dbs = []
                continue
            self.frames.append(frame)
            if self.relearn:
                self.dbs.append(db)
            self.silent = 0 if loud else self.silent + 1
            self.voiced += loud
            if self.relearn and len(self.frames) >= self.max_frames and self.silent < self.quiet_frames:
                self.noise = sorted(self.dbs)[len(self.dbs) // 2]  # 6 s 내내 「말」: 소음이었다
                out.append(b''.join(f.tobytes() for f in self.frames))  # 그래도 그 안의 「멈춰」 는 본다 (Codex 13 차 P1)
                self.capped.append(True)
                self.speaking, self.frames, self.recent, self.loud, self.dbs = False, [], [], 0, []
                continue
            if self.silent >= self.quiet_frames or len(self.frames) >= self.max_frames:
                self.dbs = []
                body = self.frames[:len(self.frames) - self.silent + 2] if self.silent else self.frames
                if self.voiced >= self.min_frames:  # 소리 난 시간만 센다 (앞 여유 · 끝 쉼 빼고)
                    out.append(b''.join(f.tobytes() for f in body))
                    self.capped.append(False)
                self.speaking, self.frames, self.recent, self.loud = False, [], [], 0
        return out


class Flow:
    """깨움 → 명령 한 마디. step(말) 은 할 일 하나를 돌려준다.

    ('ignore', None): 깨우기 말 아님 (소리는 버린다) · ('wake', None): 대답하고 다음 한 마디를 기다림 ·
    ('command', 말): 이 말을 서버로 · ('stop', 말): 이름 없는 정지 말 (바로 정지) · ('timeout', None): 기다리다 아무 말 없음.
    """

    def __init__(self, local, names, *, now, listen_s=6.0, threshold=0.75):
        self.local, self.names, self.now = local, list(names), now
        self.listen_s, self.threshold = listen_s, threshold
        self.session = 0
        self.until = None
        self.last = None  # 마지막 판정 (기록용, 글은 깨운 경우에만)

    def expired(self):
        if self.until is not None and self.now() >= self.until:
            self.until = None
            return True
        return False

    def step(self, utterance):
        if self.until is not None and self.now() < self.until:
            self.until = None
            heard = self.local(utterance)  # 깨운 뒤에도 정지 말은 서버를 기다리지 않고 바로 (Codex P1)
            self.last = {'heard': heard, 'score': None}
            if stop_in_follow_up(heard, self.names, self.threshold):  # 「헤이 <이름> 멈춰」 · 「앞으로 말고 멈춰」 도 (Codex 6 차 P2 · 22 차 P1)
                return 'stop', utterance
            return 'command', utterance
        self.until = None
        heard = self.local(utterance)
        if stop_said(heard, self.names, self.threshold):  # 정지 말이 먼저 (헤이 <이름> 멈춰 도 서버 없이 · Codex 5 차 P2)
            self.last = {'heard': heard, 'score': None}
            return 'stop', utterance
        hit = match(heard, self.names, self.threshold)
        self.last = None if hit is None else {'heard': heard, 'score': hit[0]}
        if hit is None:
            return 'ignore', None
        if len(hit[1]) >= 2:  # 「헤이 풋홀드 앞으로」 한숨에: 같은 말을 명령으로
            return 'command', utterance
        self.until = self.now() + self.listen_s
        self.session += 1  # 깨운 창마다 번호 (대답 스레드가 닫힌 창을 다시 열지 않게)
        return 'wake', None
