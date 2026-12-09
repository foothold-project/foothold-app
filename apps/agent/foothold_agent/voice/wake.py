"""깨우기 말 「헤이 <이름>」 (A24 · 11/29). 소리 조각 끊기 · 이름 맞추기 · 깨움 → 명령 한 마디 흐름.

소리는 로봇 밖으로 나가지 않는다: 깨우기 말 판정은 이 로봇 안의 받아쓰기 (local) 로만 하고,
깨운 뒤 한 마디만 서버 음성 길로 보낸다 (runner.py).
"""
from difflib import SequenceMatcher
import logging
import math
import os
import re
from array import array

log = logging.getLogger('foothold.voice')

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
# 로봇 자기 말의 메아리는 Flow.robot_said 로 받은 「지금 낸 말」 과 글이 똑같을 때만 버린다 (Flow.own_echo · Codex 12/07 10:06:
# 사람 STOP 은 놓치거나 늦으면 안 되고 헛 STOP 은 덜 위험).
ECHO_TAIL_S = 1.5   # 낸 말 길이 뒤로 이만큼까지 메아리로 본다 (줄 기다림 · 잔향)
ECHO_SIM = 0.6  # 정지 낱말이 든 안내음의 메아리 비슷함 문턱 (echo_score)
ECHO_EXTRA_S = 0.3  # 들린 말이 낸 말 (voiced_s) 보다 이보다 길면 사람 말이 붙은 것: 메아리 아님
STOP_FULL_MAX_S = 1.2  # 정지만 듣는 동안 Whisper 는 이보다 짧은 말에만 (긴 말은 Runner._roll_stop 이 말 도중에 본다)
# 정지만 듣는 동안 시작 위치를 바꾼 빠른 글 (SenseVoice.again, 2 번 더 계산) 은 r3 처럼 늘 한다 (STOP 을 놓치지 않는 쪽이 먼저,
# Codex VERIFY-2101-R3 막음: 긴 말 3.02 · 4.0 s 에서 그것에만 보이는 「멈춰」). 다만 마이크 줄이 STOP_AGAIN_BACKLOG_S 넘게
# 밀렸고 말이 STOP_AGAIN_MAX_S 보다 길면 빠른 글 한 번만 (Go2 X 12/07 21:0x: 긴 말 하나에 정지 판정 14 ~ 27 s · backlog 10 s ·
# 마이크 버림, owner-test-2101/CAUSE.md 2 절). 밀림은 Runner 가 io.backlog_s 로 알려 준다 (Flow.backlog). 조정 12/07 22:48 결정.
STOP_AGAIN_MAX_S = 3.0
STOP_AGAIN_BACKLOG_S = 1.0


# Whisper (runner.Local) 에 미리 주는 글 (initial_prompt) 의 낱말. 말이 거의 없는 조각에서 Whisper 가 이것을 되읽는다
# (Go2 X 12/07 16:51:13 「전진, 정지, 전진, 앞으로 가.」 헛 정지 · voice-1654/REPORT.md 7 절).
PROMPT_WORDS = ('멈춰', '정지', '전진', '앞으로가', '뒤로가')


def prompt_echo(text):
    """서로 다른 prompt 낱말이 셋 이상이면 True (prompt 되읽기). 사람의 「멈춰」 · 「정지 멈춰」 는 둘 이하."""
    f = flat(text)
    return sum(w in f for w in PROMPT_WORDS) >= 3


def stop_anywhere(text):
    """정지 낱말 (STOP_ANY) 이 말 어디에든 있으면 True."""
    return any(w in flat(text) for w in STOP_ANY)


def stop_said(text, names, threshold=0.75):
    """정지 말이 들어 있으면 True: 말 전체가 정지 말 · 말 어디에든 정지 낱말 (stop_anywhere) · 「헤이 <이름> + 정지 말」
    (명령이 도는 동안 마이크가 이것만 본다 · Codex 4 차 P1 · 팀장 12/07 08:56 정지 우선)."""
    if stop_phrase(text) or stop_anywhere(text):
        return True
    hit = match(text, names, threshold)
    # 이름을 부른 뒤에는 보통 정지 규칙 (정지 낱말이 들어 있으면): 「헤이 풋홀드 제발 멈춰」 (Codex 8 차 P1)
    return hit is not None and any(w in flat(hit[1]) for w in STOP_WORDS)


# 깨움 판정 (「헤이 <이름>」 뒤 아무것도 없음) 에만 쓰는 별칭. 정지 이름 · 한 호흡 명령 · 서버 이름에는 넣지 않는다
# (Codex 3ede 막음 3: 「이 포톨트 그만」 이 기준 ignore → stop). 포톨트: SenseVoice 가 적은 진짜 깨움 「이 포톨트」 (12/07 재현).
WAKE_ALIASES = {'풋홀드': ('포톨트',)}
# 뗄 수 있는 다시 묻는 말 메아리의 최소 길이 (글자) · 비슷함 (strip_echo)
ECHO_MIN_CHARS = 3
ECHO_PREFIX_SIM = 0.8


def strip_echo(text, said):
    """들린 글 앞에서 로봇이 낸 말 (said) 의 일부 메아리를 떼고 남은 글. 메아리뿐이면 None, 메아리가 없으면 글 그대로.
    「다시 말씀해 주세요.」 처럼 낸 말의 뒤 조각만 들려도 뗀다 (Codex 3ede 막음 2: 재안내가 자기 메아리로 다시 재안내 4 번)."""
    f, s = flat(text), jamo(flat(said))
    if not f or not s:
        return text
    for cut in range(len(f), ECHO_MIN_CHARS - 1, -1):
        if f[cut - 1] not in flat(said):  # 뗄 조각의 끝 글자는 낸 말에 있어야 (뒤 명령 첫 글자 「엎」 을 같이 떼지 않게)
            continue
        part = jamo(f[:cut])
        m = SequenceMatcher(None, part, s, autojunk=False)
        if sum(x.size for x in m.get_matching_blocks()) / len(part) >= ECHO_PREFIX_SIM and m.find_longest_match(
                0, len(part), 0, len(s)).size >= len(part) * 0.5:
            rest = f[cut:]
            return rest if len(rest) >= 2 else None
    return text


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
FAST_ONLY_WAKE = 0.50   # Whisper 가 없을 때 빠른 글 깨움 점수 이 이상이면 깨움 (mai 12/09 23:49 지시 값 · 헛깨움 시험 test_voice_fast_only_2349)
# SenseVoice 가 「헤이 풋홀드」 를 잘못 쓰는 글 (소리 비슷함 표 · 팀장 12/06 16:32 「1 초 안」 · Codex 12/08 15:25 회색 길 걷어냄).
# 이 글로 시작하면 Whisper 없이 바로 깨운다 (뒤에 두 글자 넘게 이어지면 한 호흡 명령). 표에 없는 못 알아들은 말만 예전처럼 Whisper.
# 근거: 「헤이 풋홀드」 녹음을 SenseVoice 가 받아쓴 글 (demo-fix-1405 REPORT 「9」 시험 묶음, 깨움 비슷함 0.56 ~ 0.61).
# 12/08 실기 깨움 (0.53 · 0.57 · 0.44) 의 실제 글은 기록이 글자 수만 남겨 (#3 · #4) 표에 넣지 못했다 (미확인).
# 헛깨움 말 (이 포토 · 에이 플러스 · 테이프 좀 줘 · 헤이 톨게이트 · 엎드려) 은 이 글로 시작하지 않는다 (시험).
WAKE_CANDIDATE = 0.3      # 이 깨움 점수 이상인 빠른 글은 글 자체를 기록 (_note_candidate)
CANDIDATE_TEXT_MAX = 40   # 그 글의 상한 (자)
CANDIDATE_FLAT_MAX = 12   # 짧은 말만 (띄어쓰기 · 문장부호 뺀 글자 수). 「헤이 풋홀드」 꼴 · 일상 문장은 남기지 않는다
# 18:07 · 본체 잡음 (5.13 dB SNR) 을 섞은 A24 깨움 녹음 20 회 × 위상: SenseVoice 글은 데이프폴 122 · 데이퍼폴 10 · 데이프폴링 4 ·
# 데이프플 2 · 에이프폴 2 (demo-fix-1405 WAKE-LATENCY.md 「18:07 고침」). 18:37 Codex 검증 (CODEX-VERIFY.md 18:25): 이 글로 시작만
# 해도 받으면 「데이프 폴더 · 데이퍼 폴더 · 에이프 폴더 · 데이프 플랜」 이 깨웠고, 잡음 섞인 「데이프 플랜」 은 SenseVoice 가 「데이프플」
# 로 그대로 적었다. 그래서 데이프플은 빼고, 나머지 셋은 글 전체가 그 글일 때만 (뒤 글자 0 · 문장부호 · 띄어쓰기만 무시) 받는다.
SOUND_ALIKE = ('에이프플', '이포톨트', '데이프톨린', '데이포톨트')
SOUND_ALIKE_EXACT = ('데이프폴', '데이퍼폴', '에이프폴')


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

    def tail(self, seconds):
        """지금 듣는 말의 끝 seconds 초 (말 도중 정지 낱말 확인용 · Runner._roll_stop). 말이 아니면 None."""
        if not self.speaking:
            return None
        return b''.join(f.tobytes() for f in self.frames[-int(seconds * RATE / FRAME):])

    def drop_heard(self, keep_s):
        """말 도중 이미 본 앞부분을 버리고 끝 keep_s 초만 남긴다 (말은 계속). 메아리로 버린 조각 뒤에 겹친 사람 말이
        그 메아리 글에 묻히지 않고 따로 받아써지게 (Runner._roll_stop · Codex VERIFY-2101-R2 막음 1)."""
        if self.speaking:
            self.frames = self.frames[-max(1, int(keep_s * RATE / FRAME)):]
            self.peek, self.peeked = None, True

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


def echo_score(heard, said, partial=False):
    """들린 글이 낸 말과 얼마나 같은가 (자모). 말 끝 판정은 두 글의 비율 (SequenceMatcher.ratio),
    말 도중 조각 (partial) 은 들린 글 자모 가운데 낸 말 안에 차례대로 든 몫."""
    a, b = jamo(flat(heard)), jamo(flat(said))
    if not a or not b:
        return 0.0
    m = SequenceMatcher(None, a, b, autojunk=False)
    return sum(x.size for x in m.get_matching_blocks()) / len(a) if partial else m.ratio()


def voiced_s(pcm):
    """소리 (s16le) 를 마이크와 같은 Segmenter 로 자른 말 길이 합 (앞뒤 조용함 뺌). 메아리 길이 비교용 (Flow.robot_said)."""
    seg = Segmenter()
    return sum(len(u) for u in seg.feed(pcm + b'\0\0' * int(RATE * 0.6))) / 2 / RATE


class Flow:
    """깨움 → 명령 한 마디. step(말) 은 할 일 하나를 돌려준다.

    ('ignore', None): 깨우기 말 아님 (소리는 버린다) · ('wake', None): 대답하고 다음 한 마디를 기다림 ·
    ('command', 말): 이 말을 서버로 · ('stop', 말): 이름 없는 정지 말 (바로 정지) · ('timeout', None): 기다리다 아무 말 없음.
    """

    def __init__(self, local, names, *, now, listen_s=6.0, threshold=0.75):
        self.local, self.names, self.now = local, list(names), now
        self.backlog = None   # 마이크 줄에 쌓인 소리 (초) 를 돌려주는 함수 (Runner 가 io.backlog_s 로 채움). 없으면 밀림 없음
        self.wake_names = self.names + [a for n in self.names for a in WAKE_ALIASES.get(n, ()) if a not in self.names]
        self.retry_said = None  # 다시 묻는 말 (Runner._reopen): 다시 연 창 안에서 그 메아리를 앞에서 뗀다
        self.listen_s, self.threshold = listen_s, threshold
        self.until = None
        self.last = None  # 마지막 판정 (기록용, 글은 깨운 경우에만)
        self.said = []  # 로봇이 낸 말 (글, 길이 s, 메아리로 볼 끝 시각)
        self.utterance = None  # 지금 판정하는 말 (메아리 길이 비교용)
        # 깨움 판정에 쓴 글 (빠른 글들, Whisper 글 또는 None). Runner._trace 가 한 줄로 남기고 비운다
        # (12/07 16:49 실기: 깨움 다섯 번이 모두 Whisper 로 3 초, 빠른 글이 없어 별칭을 못 더함 · REPORT voice-1654)
        self.heard_log = None
        # 받아쓴 글 자체는 기본으로 기록하지 않는다 (Codex f3a3 막음: 일상 말 앞부분 · 빠른 깨움의 첫 글이 남음).
        # 깨움 오인식을 모을 때만 FOOTHOLD_VOICE_LOG_WAKE_TEXT=1, 그때도 깨움 비슷한 부분만 (_log_text)
        self.log_wake_text = os.environ.get('FOOTHOLD_VOICE_LOG_WAKE_TEXT') == '1'

    def robot_said(self, text, seconds, queued=False):
        """로봇이 말 하나를 냄 (Runner._cue). 그 길이 + ECHO_TAIL_S 동안 같은 글은 메아리.
        queued: 스피커 줄에 넣기만 함. 내기 시작할 때 (robot_playing) 까지 창을 닫지 않고, 끝 시각은 그때부터 잰다
        (Codex 12/07 b02e: 앞 소리 때문에 1.5 s 넘게 밀린 해제 안내음 메아리가 큐 입장 기준 창 뒤에 들어와 다시 잠김).
        돌려준 항목을 robot_playing · robot_dropped 에 넘긴다."""
        now = self.now()
        entry = [flat(text), seconds, math.inf if queued else now + seconds + ECHO_TAIL_S]
        self.said = [s for s in self.said if s[2] > now] + [entry]
        return entry

    def robot_playing(self, entry):
        """줄에 있던 말을 스피커가 꺼내 내기 시작함: 지금부터 길이 + ECHO_TAIL_S."""
        entry[2] = self.now() + entry[1] + ECHO_TAIL_S

    def robot_dropped(self, entry):
        """내지 못하고 버려진 말 (줄 비우기 · 닫힘): 열어 둔 창을 닫는다."""
        if entry[2] == math.inf:
            entry[2] = self.now()

    def own_echo(self, heard, utterance=None, partial=False):
        """들린 글이 로봇이 지금 낸 말과 똑같으면 True (partial: 말 도중 조각이면 그 말 안에 든 글이면 True).
        들린 말이 낸 말보다 ECHO_EXTRA_S 넘게 길면 사람 말이 붙은 것이라 메아리가 아니다."""
        f, now = flat(heard), self.now()
        if not f:
            return False
        length = None if utterance is None else len(utterance) / 2 / RATE
        for text, seconds, until in self.said:
            if until <= now or (length is not None and not partial and length > seconds + ECHO_EXTRA_S):
                continue
            if f == text or (partial and f in text):
                return True
            # 정지 낱말이 든 안내음 (「정지 잠금을 해제했습니다」) 만: 재생 구간 + 꼬리 안에서 글이 비슷하면 메아리 (조정 12/07 11:16).
            # 꼬리가 지난 뒤 · 안내음보다 긴 말의 정지 낱말은 언제나 정지 (위 길이 · 시각 조건).
            if any(w in text for w in STOP_ANY) and echo_score(f, text, partial) >= ECHO_SIM:
                return True
        return False

    def stop_in(self, heard, utterance=None):
        return stop_said(heard, self.names, self.threshold) and not self.own_echo(heard, utterance)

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

    def _quick(self, utterance):
        """빠른 받아쓰기만 (Dual.quick). 빠른 것이 꺼져도 Whisper 로 넘기지 않는다 (정지 판정이 Whisper 줄을 기다리지 않게 ·
        Codex 12/08 15:15 막음 2). quick 이 없는 local (Whisper 하나) 은 예전처럼 그것."""
        quick = getattr(self.local, 'quick', None)
        if quick is None and not self.trusted():
            return ''   # Whisper 하나 (빠른 받아쓰기 없음): 마이크 실에서 부르지 않는다 (Runner 가 따로 실에서 · Codex 15:47 막음 2)
        return self.local(utterance) if quick is None else quick(utterance)

    def trusted(self):
        """빠른 받아쓰기 (SenseVoice) 가 살아 있나. 아니면 받아쓰기는 모두 Whisper 라 Runner 가 따로 실에서 부른다."""
        return bool(getattr(self.local, 'trusted', False))

    def whisper(self):
        """정확한 받아쓰기 함수 (Dual.full, 없으면 Whisper 하나인 local). 빠른 받아쓰기만 있으면 None."""
        full = getattr(self.local, 'full', None)
        if full is None and not self.trusted():
            full = self.local
        return full

    def _texts(self, utterance, first=None):
        """빠른 글, 그다음 (필요할 때만 계산하는) 다시 받아쓴 글들."""
        yield (first or self.hear)(utterance)
        yield from self._again(utterance)

    def _full(self, utterance):
        full = getattr(self.local, 'full', None)
        return None if full is None else full(utterance)

    def _behind(self, utterance):
        """긴 말이고 마이크 줄이 STOP_AGAIN_BACKLOG_S 넘게 밀렸나 (그때만 시작 위치를 바꾼 받아쓰기를 건너뜀)."""
        if len(utterance) / 2 / RATE <= STOP_AGAIN_MAX_S or self.backlog is None:
            return False
        try:
            return float(self.backlog()) > STOP_AGAIN_BACKLOG_S
        except Exception:
            return False

    def stop_heard(self, utterance, full=True):
        """정지만 듣는 동안: (정지인가, 글). 빠른 글, 그다음 시작 위치만 바꾼 빠른 글. 정확한 받아쓰기 (Whisper) 는 기다리지 않는다
        (Codex 12/07 10:06: 긴 말의 Whisper 되묻기가 11 s 걸려 뒤 「멈춰」 가 23 s 늦게 잠김). full 이면 짧은 말만 Whisper 로 한 번 더.
        full=False 는 빠른 글만 (Runner 는 이것으로 바로 판정하고 Whisper 는 따로 늦게 · stop_full · Codex 12/08 15:15 막음 2)."""
        heard = None
        first = self.hear if full else self._quick
        texts = (first(utterance),) if self._behind(utterance) else self._texts(utterance, first)
        for heard in texts:
            if self.stop_in(heard, utterance):
                return True, heard
        if full and len(utterance) / 2 / RATE <= STOP_FULL_MAX_S:  # 짧은 말만 정확한 받아쓰기로 한 번 더 (빠른 글이 「멈춰」 를 「먼저」 로)
            said, again = self.stop_full(utterance)
            if said:
                return True, again
        return False, heard

    def stop_full(self, utterance):
        """정확한 받아쓰기 (Whisper) 로만 정지를 본다: (정지인가, 글). Whisper 가 prompt 를 되읽은 글은 정지로 보지 않는다."""
        full = self.whisper()
        again = None if full is None else full(utterance)
        return again is not None and not prompt_echo(again) and self.stop_in(again, utterance), again

    def _decide(self, heard):
        kind, self.last = self._classify(heard, self.utterance)
        return kind

    def _classify(self, heard, utterance):
        """(판정, last). 상태를 바꾸지 않는다 (confirm 이 다른 실에서 부름)."""
        if self.stop_in(heard, utterance):  # 정지 말이 먼저 (헤이 <이름> 멈춰 도 서버 없이 · Codex 5 차 P2)
            return 'stop', {'heard': heard, 'score': None}
        hit = match(heard, self.names, self.threshold, greeting=True)  # 깨움은 「헤이 <이름>」 이 들릴 때만
        if hit is None:  # 깨움 별칭 (WAKE_ALIASES) 은 이름 뒤 아무것도 없을 때만: 한 호흡 명령 · 정지로 넓히지 않는다
            alias = match(heard, self.wake_names, self.threshold, greeting=True)
            hit = alias if alias is not None and len(alias[1]) < 2 else None
        if hit is None:
            return 'ignore', None
        last = {'heard': heard, 'score': hit[0]}
        if len(hit[1]) >= 2:  # 「헤이 풋홀드 앞으로」 한숨에: 같은 말을 명령으로
            return 'command', last
        return 'wake', last

    def _log_text(self, text):
        """기록에 남길 것: 기본은 글 없이 '#<글자 수>:<깨움 비슷함 점수>' (이름이 없으면 '#<글자 수>').
        log_wake_text 일 때만 「헤이 <이름>」 으로 읽힌 부분, 또는 깨움과 비슷하면 (near_wake ≥ WHISPER_WAKE_NEAR) 가장 비슷한 앞부분."""
        f = flat(text)
        if not self.names:  # 이름 없이 안내만 켜는 설치 모드 (FOOTHOLD_SETUP_VOICE=1): 비슷함 계산을 건너뜀 (Codex f3a3 IndexError)
            return f'#{len(f)}'
        near = near_wake(f, self.names[0])
        if self.log_wake_text:
            hit = match(text, self.wake_names, self.threshold, greeting=True)
            if hit is not None:
                return f[:len(f) - len(hit[1])]
            if near >= WHISPER_WAKE_NEAR:
                whole = jamo('헤이' + flat(self.names[0]))
                best = max(range(1, min(len(f), len(self.names[0]) + 5) + 1),
                           key=lambda cut: SequenceMatcher(None, whole, jamo(f[:cut])).ratio())
                return f[:best]
        return f'#{len(f)}:{near:.2f}'

    def step(self, utterance, peek=False, defer=False, heard=None):
        """peek=True: 말 도중 미리 본 조각 (Segmenter.take_peek). 깨움 (「헤이 <이름>」 뒤 아무것도 없음) 일 때만 'wake',
        아니면 ('pending', None) 이고 상태를 바꾸지 않는다 (말이 끝나면 보통 판정).
        peek · defer (마이크 실) 는 빠른 받아쓰기만 부른다 (Dual 이 그 자리에서 Whisper 로 넘어가지 않게). 빠른 것이 판독 도중
        실패해 꺼지면 상태를 바꾸지 않고 ('whisper', None): Runner 가 그 말 전체를 따로 실에서 판정한다 (Codex 15:53 막음 1).
        heard: 이미 받아쓴 글 (Runner 의 Whisper 실이 잠금 밖에서 받은 것). 받아쓰기를 다시 부르지 않는다 (Codex 15:53 막음 2)."""
        self.utterance, self.heard_log = utterance, None
        mic = (peek or defer) and getattr(self.local, 'quick', None) is not None   # Dual: 마이크 실은 빠른 것만
        first = self._quick if mic else self.hear
        if peek:
            if self.until is not None:
                return 'pending', None
            # 빠른 글이 깨움이 아니면 시작 위치만 바꿔 한 번 더 (조각 경계에서 이름을 놓치지 않게 · 12/07 「1 초 안」)
            tried = []
            for heard in self._texts(utterance, first):
                tried.append(heard)
                hit = match(heard, self.wake_names, self.threshold, greeting=True)
                if hit is not None and len(hit[1]) < 1 and not stop_said(heard, self.names, self.threshold):
                    break
            else:
                return 'pending', None
            self.heard_log, self.retry_said = ([self._log_text(t) for t in tried], None), None
            self.last = {'heard': heard, 'score': hit[0]}
            self.until = self.now() + self.listen_s
            return 'wake', None
        if self.until is not None and self.now() < self.until:
            until = self.until
            heard = first(utterance) if heard is None else heard  # 깨운 뒤에도 정지 말은 서버를 기다리지 않고 바로 (Codex P1)
            if mic and not self.trusted():
                return 'whisper', None   # 빠른 받아쓰기가 판독 도중 꺼짐: 창은 그대로 두고 Whisper 실로
            self.until = None
            rest = acked = strip_ack(heard)
            if rest is not None and self.retry_said:
                rest = strip_echo(rest, self.retry_said)  # 다시 연 창: 다시 묻는 말의 메아리도 뗀다
            if rest is None:  # 「네, 말씀하세요」 메아리만: 창은 그대로 (대답 동안에도 듣는다 · 팀장 12/07 03:34)
                self.until = until
                self.last = {'heard': heard, 'score': None}
                return 'echo', None
            # ack: 앞의 대답 메아리를 떼어 냄 (Runner.handle 이 서버 다시 받아쓰기 때 그 길이만큼 소리 앞을 자른다)
            self.last = {'heard': rest, 'score': None, 'ack': acked != heard}
            if self.own_echo(rest, utterance):  # 로봇이 방금 낸 말과 글이 똑같음: 서버로 보내지 않는다 (Codex 12/07 09:16)
                self.until = until
                return 'echo', None
            self.retry_said = None
            if self.stop_in(rest, utterance):  # 「헤이 <이름> 멈춰」 도 (Codex 6 차 P2)
                return 'stop', utterance
            return 'command', utterance
        given = heard is not None
        fast = [first(utterance) if heard is None else heard]
        if mic and not self.trusted():
            return 'whisper', None   # 빠른 받아쓰기가 판독 도중 꺼짐: 상태를 바꾸지 않고 Whisper 실로
        self.until = self.retry_said = None
        kind = self._decide(fast[0])
        for heard in self._again(utterance) if kind == 'ignore' and not given else ():
            fast.append(heard)
            kind = self._decide(heard)  # 빠른 글을 시작 위치만 바꿔 다시 (Whisper 보다 먼저 · 팀장 12/07 「기본은 빠른 것」)
            if kind != 'ignore':
                break
        again = None
        self._note_candidate(fast)
        if kind == 'ignore' and any('풋홀드' in flat(n) for n in self.names):   # 표는 이름 「풋홀드」 의 것
            kind = self._alike(fast)   # 소리 비슷함 표: Whisper 없이 바로
        if (kind == 'ignore' and getattr(self.local, 'fast_only', False) and self.names
                and max(near_wake(t, self.names[0]) for t in fast) >= FAST_ONLY_WAKE):
            # Whisper 없이 SenseVoice 만 (팀장 12/09 23:49): 회색 구간을 Whisper 로 넘기면 버려지므로 빠른 글 점수로 깨운다 (깨움만)
            best = max(fast, key=lambda t: near_wake(t, self.names[0]))
            self.last, kind = {'heard': best, 'score': near_wake(best, self.names[0])}, 'wake'
        if kind == 'ignore' and defer and getattr(self.local, 'full', None) is not None:
            # Whisper 판정은 Runner 가 따로 실에서 (finish · apply). 그동안 마이크 실은 빠른 글 정지를 바로 듣는다 (Codex 15:40 막음 1)
            self.heard_log = ([self._log_text(t) for t in fast], None)
            return 'defer', (utterance, fast)
        if kind == 'ignore' and not given:
            again = self._full(utterance)  # 그래도 판정이 안 섬: 정확한 받아쓰기 (예전 길) 로 한 번 더
            if again is not None:
                kind = self._decide(again)
                # 이름으로 깨움 · 명령은 빠른 글도 그 소리에 가까울 때만 (Whisper 헛들음 · 잘못 깨움은 치명적, 팀장 12/07). 정지는 그대로.
                if kind in ('wake', 'command') and max(near_wake(t, self.names[0]) for t in fast) < WHISPER_WAKE_NEAR:
                    self.last, kind = None, 'ignore'
        # 기록은 깨움 비슷한 글의 그 부분만 (깨움 오인 수집). 명령 · 정지 · 일상 말은 글 없이 길이만 (Codex 3ede 막음 4 · a2d9 막음)
        self.heard_log = ([self._log_text(t) for t in fast], None if again is None else self._log_text(again))
        if kind == 'stop':
            return 'stop', utterance
        if kind == 'command':
            return 'command', utterance
        if kind == 'ignore':
            return 'ignore', None
        self.until = self.now() + self.listen_s
        return 'wake', None

    def finish(self, pending):
        """step 이 미룬 (defer) 말을 Whisper 로 판정: (판정, last, Whisper 글). 상태를 바꾸지 않는다 (Runner 의 Whisper 실에서 부름)."""
        utterance, fast = pending
        again = self._full(utterance)
        kind, last = ('ignore', None) if again is None else self._classify(again, utterance)
        # 이름으로 깨움 · 명령은 빠른 글도 그 소리에 가까울 때만 (Whisper 헛들음 · 팀장 12/07). 정지는 그대로.
        if kind in ('wake', 'command') and max(near_wake(t, self.names[0]) for t in fast) < WHISPER_WAKE_NEAR:
            kind, last = 'ignore', None
        return kind, last, again

    def apply(self, pending, kind, last, again):
        """finish 결과를 Flow 에 쓴다 (Runner 잠금 안): step 의 Whisper 길 끝과 같다. ('stop' | 'command' | 'ignore' | 'wake', 말)."""
        utterance, fast = pending
        self.utterance, self.last = utterance, last
        self.heard_log = ([self._log_text(t) for t in fast], None if again is None else self._log_text(again))
        if kind in ('stop', 'command'):
            return kind, utterance
        if kind == 'ignore':
            return 'ignore', None
        self.until = self.now() + self.listen_s
        return 'wake', None

    def _note_candidate(self, texts):
        """깨움 후보 (빠른 글 깨움 점수 WAKE_CANDIDATE 이상) 면 SenseVoice 가 쓴 글 자체를 한 줄 남긴다 (소리 비슷함 표를 실기에서
        채우려고 · 12/08 15:38 지시). 깨움 비슷한 짧은 말 (CANDIDATE_FLAT_MAX) 만 · 가장 비슷한 글 하나 · CANDIDATE_TEXT_MAX 자까지."""
        if not self.names:
            return
        best = max(((near_wake(t, self.names[0]), t) for t in texts if t and len(flat(t)) <= CANDIDATE_FLAT_MAX), default=None)
        if best is not None and best[0] >= WAKE_CANDIDATE:
            text = ' '.join(best[1].split())[:CANDIDATE_TEXT_MAX]
            log.warning('voice wake candidate text=%s score=%.2f', text, best[0])

    def _alike(self, texts):
        """빠른 글이 소리 비슷함 표 (SOUND_ALIKE) 의 글로 시작하고 뒤가 한 글자 아래면 깨움. 아니면 'ignore' (Whisper 로)."""
        for heard in texts:
            f = flat(heard)
            for alike in SOUND_ALIKE + SOUND_ALIKE_EXACT:
                if f.startswith(alike):
                    rest = f[len(alike):]
                    if len(rest) < (1 if alike in SOUND_ALIKE_EXACT else 2):
                        self.last = {'heard': heard, 'score': None, 'alike': alike}   # 깨움만 (한 호흡 명령은 넓히지 않음 · 별칭과 같은 규칙, test_voice_1654)
                        return 'wake'
        return 'ignore'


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
