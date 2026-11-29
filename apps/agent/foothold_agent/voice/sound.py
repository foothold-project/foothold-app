"""소리 길 (갈아 끼움): 녹음 파일 · ALSA (arecord/aplay, USB · PC 마이크) · Go2 본체 (go2_webrtc.py).

모든 입력은 16 kHz mono s16le 조각 (bytes), 모든 출력은 같은 형식의 PCM 을 받는다.
"""
import io
import math
from array import array
import subprocess
import threading
import time
import wave

RATE = 16000
CHUNK = 1600  # 0.1 s


def to_wav(pcm, rate=RATE):
    out = io.BytesIO()
    with wave.open(out, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return out.getvalue()


def normalize(pcm, peak=16000, max_gain=20.0):
    """작은 말을 받아쓰기 전에 키운다 (본체 마이크는 +6 dB 뿐 · 11/29). 이미 큰 소리는 그대로, 거의 무음은 max_gain 까지만."""
    a = array('h', pcm)
    top = max((abs(x) for x in a), default=0)
    if not top or top >= peak:
        return pcm
    g = min(max_gain, peak / top)
    return array('h', [max(-32768, min(32767, int(x * g))) for x in a]).tobytes()


def read_wav(path):
    """16 kHz mono s16 wav → PCM bytes (시험 · 대답 소리 파일)."""
    with wave.open(path, 'rb') as w:
        if (w.getnchannels(), w.getsampwidth(), w.getframerate()) != (1, 2, RATE):
            raise ValueError('wav must be 16 kHz mono s16')
        return w.readframes(w.getnframes())


def tones(*parts, gain=0.35):
    """(주파수 Hz, 길이 s) 이어 붙인 짧은 소리. 0 Hz 는 쉼."""
    out = array('h')
    for hz, sec in parts:
        n = int(RATE * sec)
        fade = max(1, int(RATE * 0.01))
        for i in range(n):
            env = min(1.0, i / fade, (n - i) / fade)
            out.append(int(32767 * gain * env * math.sin(2 * math.pi * hz * i / RATE)) if hz else 0)
    return out.tobytes()


# 말 대신 쓰는 짧은 소리 (대답 소리 파일이 없을 때). 깨움 = 올라가는 두 음.
CHIMES = {
    'wake': ((880, 0.09), (0, 0.03), (1320, 0.12)),
    'done': ((1320, 0.12),),
    'stopped': ((660, 0.25),),
    'unknown': ((990, 0.1), (0, 0.03), (660, 0.14)),
    'refused': ((440, 0.12), (0, 0.06), (440, 0.12)),
    'error': ((330, 0.3),),
}


class Replies:
    """대답: 소리 파일 폴더 (<이름>.wav, 16 kHz mono, 미리 TTS 로 만든 말) 에서 names 차례로 처음 있는 것,
    하나도 없으면 마지막 이름의 CHIMES. 이름에는 글자 · 숫자 · _ · - 만 (폴더 밖을 가리키지 않게)."""

    def __init__(self, folder=None):
        self.folder = folder

    def pcm(self, *names):
        import re
        for name in names if self.folder else ():
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', name):
                continue
            try:
                return read_wav(f'{self.folder}/{name}.wav')
            except (OSError, ValueError, EOFError):
                pass
        return tones(*CHIMES.get(names[-1], CHIMES['done']))


def file_chunks(path, realtime=False):
    pcm = read_wav(path)
    for i in range(0, len(pcm), CHUNK * 2):
        if realtime:
            time.sleep(CHUNK / RATE)
        yield pcm[i:i + CHUNK * 2]


class Alsa:
    """arecord · aplay (Jetson USB 마이크 · 스피커, PC 마이크 시험). device 는 ALSA 이름 (예: plughw:2,0) 또는 default.
    읽기는 따로 스레드에서: 받아쓰기가 밀려도 조각마다 받은 순간의 세대 (mark_fn) · 시각을 붙인다 (Codex 20 차 P1)."""

    def __init__(self, capture='default', playback='default'):
        self.capture, self.playback = capture, playback
        self.play_lock = threading.Lock()
        self.loss_fn = None  # Runner 가 넣는다 (arecord 가 끝나거나 멈추면 부름)
        self.read_at = None  # 마지막으로 읽은 시각
        self.proc = None
        self.mark_fn, self.last_marks, self.last_at = None, None, None

    def _read(self, q):
        import queue
        import time
        seq = 0
        while True:
            b = self.proc.stdout.read(CHUNK * 2)
            self.read_at = time.monotonic()
            if not b:
                loss_fn = getattr(self, 'loss_fn', None)
                if loss_fn is not None:  # 받는 순간 알린다: 받아쓰는 중인 움직임을 버리게 (Codex 34 차 P1)
                    try:
                        loss_fn()
                    except Exception:
                        pass
                item = None  # 끝 표시도 자리가 없으면 옛 조각을 버리고 넣는다 (막혀 기다리지 않게 · Codex 23 차 P3)
            else:
                mark_fn = self.mark_fn
                try:
                    mark = mark_fn() if mark_fn is not None else None
                except Exception:
                    mark = ('unavailable',)
                seq += 1
                item = (seq, mark, time.monotonic(), b)  # 순번: 꺼낸 쪽이 빠진 자리에서 끊김을 본다 (Codex 21 차 P2)
            while True:
                try:
                    q.put_nowait(item)
                    break
                except queue.Full:  # 가득 차면 가장 오래된 것을 버린다 (새 정지 말을 살림)
                    try:
                        q.get_nowait()
                    except queue.Empty:
                        pass
            if item is None:
                return

    STALL_S = 0.5  # 0.1 s 조각이 이만큼 안 읽히면 멈춘 것

    def _watch(self, stop):
        """arecord 가 살아 있는데 소리를 안 냄 (읽기가 막힘): EOF 를 기다리지 않고 알린다 (Codex 40 차 P2)."""
        told = False
        while not stop.wait(0.1):
            stalled = self.read_at is not None and time.monotonic() - self.read_at > self.STALL_S
            if stalled and not told and self.loss_fn is not None:
                try:
                    self.loss_fn()
                except Exception:
                    pass
            told = stalled

    def chunks(self):
        import queue
        import threading
        self.read_at = time.monotonic()
        self.watch_stop = threading.Event()
        threading.Thread(target=self._watch, args=(self.watch_stop,), name='fh-voice-alsa-watch', daemon=True).start()
        self.proc = subprocess.Popen(['arecord', '-q', '-D', self.capture, '-f', 'S16_LE', '-r', str(RATE),
                                      '-c', '1', '-t', 'raw'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        q = queue.Queue(maxsize=100)  # 10 s
        threading.Thread(target=self._read, args=(q,), name='fh-voice-alsa', daemon=True).start()
        last = None
        while True:
            item = q.get()
            if item is None:
                return
            seq, mark, self.last_at, b = item
            if last is not None and seq != last + 1:
                yield b''  # 사이 소리를 버렸음: 남은 두 조각 사이에서 끊는다
            last = seq
            self.last_marks = frozenset({mark})
            yield b

    def play(self, pcm):
        # 하나씩 낸다 (대답 스레드의 정지 대답과 명령 대답이 겹치면 배타 장치가 바쁨) · 실패는 올린다 (Codex 24 차 P2)
        with self.play_lock:
            r = subprocess.run(['aplay', '-q', '-D', self.playback], input=to_wav(pcm), timeout=15,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if r.returncode:
            raise OSError(f'aplay {r.returncode}')

    def close(self):
        stop = getattr(self, 'watch_stop', None)
        if stop is not None:
            stop.set()
        if self.proc is not None:
            self.proc.terminate()


class Spool:
    """시뮬 · 시험 마이크: 폴더에 넣은 녹음 (*.wav) 을 이름 차례로 실제 시간으로 듣고 *.heard 로 바꾼다. 없으면 조용함.
    낸 소리 (대답) 는 같은 폴더의 replies.log 에 한 줄씩 (시각 · 길이) 남긴다."""

    def __init__(self, folder):
        import os
        self.folder = folder
        os.makedirs(folder, exist_ok=True)
        self.closed = False

    def chunks(self):
        import glob
        import os
        while not self.closed:
            waiting = sorted(glob.glob(os.path.join(self.folder, '*.wav')))
            if not waiting:
                time.sleep(CHUNK / RATE)
                yield b'\0\0' * CHUNK
                continue
            path = waiting[0]
            try:
                pcm = read_wav(path)
            except (OSError, ValueError, EOFError):
                pcm = b''
            os.replace(path, path[:-4] + '.heard')
            for i in range(0, len(pcm), CHUNK * 2):
                time.sleep(CHUNK / RATE)
                yield pcm[i:i + CHUNK * 2]

    def play(self, pcm):
        import os
        with open(os.path.join(self.folder, 'replies.log'), 'a') as f:
            f.write(f'{time.strftime("%H:%M:%S")} {len(pcm) / (2 * RATE):.2f}s\n')
        time.sleep(len(pcm) / (2 * RATE))

    def close(self):
        self.closed = True


class Recorded:
    """시험 · 시뮬: 녹음 파일들을 차례로 듣고, 낸 소리는 이름만 남긴다."""
    eof_is_loss = False  # 녹음이 끝난 것은 마이크를 잃은 것이 아님 (끝난 뒤에도 명령을 마저 함)

    def __init__(self, paths, realtime=False, gap_s=1.0):
        self.paths, self.realtime, self.gap = list(paths), realtime, gap_s
        self.played = []

    def chunks(self):
        for path in self.paths:
            yield from file_chunks(path, self.realtime)
            yield b'\0\0' * int(RATE * self.gap)

    def play(self, pcm):
        self.played.append(len(pcm))

    def close(self):
        pass
