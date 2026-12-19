"""소리 길 (갈아 끼움): 녹음 파일 · ALSA (arecord/aplay, USB · PC 마이크) · Go2 본체 (go2_webrtc.py).

모든 입력은 16 kHz mono s16le 조각 (bytes), 모든 출력은 같은 형식의 PCM 을 받는다.
"""
import io
import math
from array import array
import subprocess
import time
import wave

CUE_TICK = object()  # speaker check when the microphone has no PCM to deliver
MIC_DROP = object()  # io 가 쌓인 마이크 소리를 버렸음 (줄 넘침): 듣던 말만 버리고 깨운 창은 그대로 (b'' 는 소리 길 끊김)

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


def trim_lead(pcm, level=500, keep_s=0.02):
    """앞 조용함을 떼고 keep_s 만 남긴다 (깨움 대답 wav 는 앞 0.25 s 가 조용함 · 팀장 12/07 「1 초 안」). 목소리는 그대로."""
    a = array('h', pcm)
    first = next((i for i, x in enumerate(a) if abs(x) > level), None)
    if first is None:
        return pcm
    return a[max(0, first - int(keep_s * RATE)):].tobytes()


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

    def pcm(self, *names, chime=True):
        """chime=False: 파일이 하나도 없으면 None (알림 말은 삑 소리로 대신하지 않는다 · 부르는 쪽이 기록만)."""
        import re
        for name in names if self.folder else ():
            if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', name):
                continue
            try:
                return read_wav(f'{self.folder}/{name}.wav')
            except (OSError, ValueError, EOFError):
                pass
        return tones(*CHIMES.get(names[-1], CHIMES['done'])) if chime else None


def file_chunks(path, realtime=False):
    pcm = read_wav(path)
    for i in range(0, len(pcm), CHUNK * 2):
        if realtime:
            time.sleep(CHUNK / RATE)
        yield pcm[i:i + CHUNK * 2]


class Alsa:
    """arecord · aplay (Jetson USB 마이크 · 스피커, PC 마이크 시험). device 는 ALSA 이름 (예: plughw:2,0) 또는 default."""

    def __init__(self, capture='default', playback='default'):
        self.capture, self.playback = capture, playback
        self.proc = None

    def chunks(self):
        self.proc = subprocess.Popen(['arecord', '-q', '-D', self.capture, '-f', 'S16_LE', '-r', str(RATE),
                                      '-c', '1', '-t', 'raw'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        while True:
            b = self.proc.stdout.read(CHUNK * 2)
            if not b:
                return
            yield b

    def play(self, pcm):
        subprocess.run(['aplay', '-q', '-D', self.playback], input=to_wav(pcm), timeout=15,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def close(self):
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
