"""Go2 본체 마이크 · 스피커를 DDS 로 (키 없음 · WebRTC 아님). 11/29 실기에서 확인한 길:

- 스피커: rt/api/audiohub (Request_ · Response_). megaphone 4001 들어가기 → 4003 wav 조각 (base64 16384 자) → 4002 나오기.
  21:3x 팀장이 본체에서 「풋홀드 준비됐습니다」 를 들음. 이 모듈은 audiohub 의 4001 · 4003 · 4002 만 부른다 (몸 · 볼륨 요청 없음).
- 마이크: rt/audiosender (unitree_go AudioData_) 는 Opus 조각 (TOC 0xfc: 48 kHz · 20 ms · 스테레오, 초당 50 개).
  libopus (ctypes) 로 풀어 16 kHz mono 로. 받아쓰기 품질은 실기 미확인 (STATUS-A25.md).

sound.Alsa 와 같은 꼴 (chunks · play · close). 본체 소리를 못 쓰면 report('app', 까닭) 로 알린다 (앱 소리 길, A24).
"""
import base64
import ctypes
import ctypes.util
import json
import queue
import threading
import time
from array import array

from .sound import CHUNK, RATE, to_wav

HUB_SERVICE = 'audiohub'
MIC_TOPIC = 'rt/audiosender'
ENTER, EXIT, UPLOAD = 4001, 4002, 4003
ALLOWED = (ENTER, EXIT, UPLOAD)  # 소리만. 다른 api 는 부르지 않는다.
B64_BLOCK = 16384  # 순정 앱과 같은 조각 크기 (unitree_webrtc_connect webrtc_audiohub.py)
SILENCE_S = 3.0  # 이만큼 마이크 조각이 없으면 끊긴 것으로 (앱 소리 길로 알림)
GAP_S = 0.3  # 받은 조각 사이가 이만큼 비면 앞뒤를 한 말로 잇지 않음


class Opus:
    """libopus 풀기 (48 kHz). 조각 하나 → 16 kHz mono s16 bytes."""

    def __init__(self, channels=2, lib=None):
        self.lib = lib or ctypes.CDLL(ctypes.util.find_library('opus') or 'libopus.so.0')
        self.lib.opus_decoder_create.restype = ctypes.c_void_p
        self.lib.opus_decoder_create.argtypes = [ctypes.c_int32, ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
        self.lib.opus_decode.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int32,
                                         ctypes.POINTER(ctypes.c_int16), ctypes.c_int, ctypes.c_int]
        err = ctypes.c_int()
        self.channels = channels
        self.dec = self.lib.opus_decoder_create(48000, channels, ctypes.byref(err))
        if not self.dec or err.value:
            raise OSError('opus decoder create failed')
        self.buf = (ctypes.c_int16 * (5760 * channels))()

    def decode(self, packet):
        n = self.lib.opus_decode(self.dec, bytes(packet), len(packet), self.buf, 5760, 0)
        if n <= 0:
            return b''
        return down16k(array('h', bytes(self.buf)[:n * self.channels * 2]), self.channels)


def down16k(samples, channels):
    """48 kHz 끼워 넣은 s16 → 16 kHz mono (세 표본 평균 · 두 통로 평균)."""
    out = array('h')
    step = 3 * channels
    for i in range(0, len(samples) - step + 1, step):
        out.append(sum(samples[i:i + step]) // step)
    return out.tobytes()


class Hub:
    """audiohub megaphone 로 PCM (16 kHz mono) 을 한 번 낸다. 다 낼 때까지 막는다 (Runner 가 그 뒤 마이크를 잠깐 막음)."""

    def __init__(self, client, *, sleep=time.sleep, margin_s=0.3):
        self.client, self.sleep, self.margin_s = client, sleep, margin_s
        self.lock = threading.Lock()
        self.closed = False
        self.cancel = threading.Event()  # 닫을 때: 올리기 · 기다림을 끊고 EXIT 로 (Codex 33 차 P2)
        self.calls = []  # (api, code) 기록 (시험 · 진단)

    def _call(self, api, param):
        assert api in ALLOWED, api
        code, _ = self.client._Call(api, json.dumps(param, ensure_ascii=True))
        self.calls.append((api, code))
        return code

    def close(self, timeout=6.0):
        """내는 중인 대답이 EXIT 를 보낼 때까지 (기한 안에서) 기다리고, 그 뒤의 대답은 막는다."""
        self.cancel.set()
        got = self.lock.acquire(timeout=timeout)
        self.closed = True
        if got:
            self.lock.release()

    def play(self, pcm):
        wav = to_wav(pcm)
        b64 = base64.b64encode(wav).decode('ascii')
        blocks = [b64[i:i + B64_BLOCK] for i in range(0, len(b64), B64_BLOCK)]
        with self.lock:
            if self.closed:  # 닫은 뒤의 대답은 megaphone 에 들어가지 않는다 (Codex 32 차 P2)
                raise ConnectionError('audiohub closed')
            code = self._call(ENTER, {})
            if code != 0:
                raise ConnectionError(f'audiohub enter {code}')
            try:
                for i, block in enumerate(blocks, 1):
                    if self.cancel.is_set():
                        break
                    code = self._call(UPLOAD, {'current_block_size': len(block), 'block_content': block,
                                               'current_block_index': i, 'total_block_number': len(blocks)})
                    if code != 0:
                        raise ConnectionError(f'audiohub upload {code}')
                wait = len(pcm) / (2 * RATE) + self.margin_s
                if self.sleep is time.sleep:
                    self.cancel.wait(wait)
                else:
                    self.sleep(wait)
            except BaseException:
                try:
                    self._call(EXIT, {})
                except Exception:
                    pass  # 앞 오류를 그대로 올린다 (나오기 실패가 가리지 않게)
                raise
            code = self._call(EXIT, {})
            if code != 0:  # 본체가 megaphone 을 놓았다고 답하지 않음: 스피커 이상으로 알린다 (Codex 12 차 P2)
                raise ConnectionError(f'audiohub exit {code}')


def sdk_open(nic):
    """실기: unitree_sdk2py 로 audiohub 손님과 마이크 구독을 만든다 (DDS 공장은 한 프로세스에 한 번, 이미 있으면 그대로)."""
    from unitree_sdk2py.core.channel import ChannelFactoryInitialize, ChannelSubscriber
    from unitree_sdk2py.idl.unitree_go.msg.dds_ import AudioData_
    from unitree_sdk2py.rpc.client import Client
    ChannelFactoryInitialize(0, nic)
    client = Client(HUB_SERVICE, False)
    client.SetTimeout(5.0)
    for api in ALLOWED:
        client._RegistApi(api, 0)

    def subscribe(callback):
        sub = ChannelSubscriber(MIC_TOPIC, AudioData_)
        sub.Init(lambda msg: callback(msg.data), 0)
        return sub
    return client, subscribe


class Go2Dds:
    """본체 마이크 (rt/audiosender) · 본체 스피커 (audiohub). 키 · 순정 앱 연결과 상관없음."""

    # 11/29 실기: 늘 나는 소음 RMS ~360 · 1 m 말 RMS 540~770 (+6 dB). 바닥 + 12 dB 로는 못 잡음.
    segmenter_opts = {'margin_db': 4.5, 'warm_s': 1.0, 'relearn': True}

    def __init__(self, nic='enP8p1s0', *, report=lambda source, code: None, open_dds=None, decoder=Opus,
                 now=time.monotonic, silence_s=SILENCE_S):
        self.report, self.now, self.silence_s = report, now, silence_s
        self.state = None
        self.closed = threading.Event()
        self.q = queue.Queue(maxsize=500)  # 10 s
        self.hub = None
        self.speaker_ok = True
        self.mic_ok = None  # None 아직 모름 · True 조각이 옴 · False 끊김
        self.dropped = False
        self.seq = 0
        self.mark_fn = None  # Runner 가 Actor.mark 를 넣는다
        self.loss_fn = None  # Runner 가 넣는다: 조각이 silence_s 동안 없으면 부름 (꺼내는 쪽과 상관없이 · Codex 33 차 P1)
        self.packet_at, self.packet_at_seen = now(), False
        self.last_marks = frozenset()
        self.last_at = None  # 마지막 조각의 소리를 받은 시각 (Runner 가 메아리를 받은 시각으로 가림)
        try:
            client, subscribe = (open_dds or sdk_open)(nic)
            self.decoder = decoder()
            self.hub = Hub(client)
            self.sub = subscribe(self._on_packet)
            threading.Thread(target=self._watch, name='fh-voice-dds-watch', daemon=True).start()
        except Exception:  # SDK · libopus 없음 · DDS 안 됨: 앱 소리 길
            self.sub = None
            self._set('app', 'unreachable')

    def _refresh(self):
        """마이크 · 스피커를 따로 보고 앱에 보일 소리 길을 정한다 (Codex 13 차 P3)."""
        if not self.speaker_ok:
            self._set('app', 'speaker_error')
        elif self.mic_ok is False:
            self._set('app', 'lost')
        elif self.mic_ok:
            self._set('go2', None)

    def _set(self, source, code):
        if (source, code) != self.state:
            self.state = (source, code)
            try:
                self.report(source, code)
            except Exception:
                pass

    def _watch(self):
        told = False
        # 짧은 사이 (GAP_S) 로 본다: 다음 조각을 기다리지 않고 받아쓰는 중인 움직임을 버리게 (Codex 36 차 P1).
        # 앱에 보일 끊김 (silence_s) 은 chunks() 가 알린다.
        while not self.closed.wait(0.1):
            silent = self.now() - self.packet_at > (GAP_S if self.packet_at_seen else self.silence_s)
            if silent and not told and self.loss_fn is not None:
                try:
                    self.loss_fn()
                except Exception:
                    pass
            told = silent

    def _on_packet(self, packet):
        self.seq += 1  # 순번은 풀기 전에: 풀지 못한 조각도 빈자리로 남아 꺼낸 쪽이 끊김을 본다 (Codex 23 차 P2)
        try:
            pcm = self.decoder.decode(packet)
        except Exception:
            return
        if pcm:
            # 감시 · 사이 판정은 풀린 소리로 본다: 조각만 오고 풀리지 않으면 끊김 (Codex 35 차 P1)
            now = self.now()
            if now - self.packet_at > GAP_S and self.packet_at_seen and self.loss_fn is not None:
                try:  # 받는 순간 끊김을 알린다 (꺼내는 쪽이 받아쓰기로 막혀 있어도 · Codex 34 차 P1)
                    self.loss_fn()
                except Exception:
                    pass
            self.packet_at, self.packet_at_seen = now, True
            mark_fn = self.mark_fn
            try:
                mark = mark_fn() if mark_fn is not None else None
            except Exception:
                mark = ('unavailable',)
            self._put((self.seq, self.now(), mark, pcm))  # 받은 시각도 (큐가 밀려도 끊김을 받은 시각으로 본다 · Codex 11 차 P2)  # 받은 순간의 조종권 · 정지 세대를 붙인다 (Codex 5 ~ 10 차 P1: 큐에 쌓인 옛 소리)

    def _put(self, item):
        """가득 차면 가장 오래된 소리를 버리고 새것을 넣는다 (새 정지 말을 살림). 버렸으면 끊김 (b'') 을 알린다 (Codex 7 차 P1)."""
        while True:
            try:
                self.q.put_nowait(item)
                return
            except queue.Full:
                try:
                    self.q.get_nowait()
                except queue.Empty:
                    continue
                self.dropped = True

    def chunks(self):
        """0.1 s 조각. 조각마다 그 소리를 받은 순간의 세대 모음을 self.last_marks 에 둔다 (Runner 가 읽음)."""
        if self.sub is None:
            return
        buf, marks, last, arrived, last_seq, told = b'', set(), self.now(), None, None, False
        while not self.closed.is_set():
            if self.dropped:
                self.dropped, buf, marks, told = False, b'', set(), True
                yield b''  # 소리를 버렸음: 앞뒤를 한 말로 잇지 않게
            try:
                seq, at, mark, pcm = self.q.get(timeout=0.2)
            except queue.Empty:
                if self.now() - last > self.silence_s and self.mic_ok is not False:
                    self.mic_ok = False
                    self._refresh()
                    buf, marks, arrived = b'', set(), None  # 끊김은 여기서 알렸음 (받은 시각으로 또 알리지 않게)
                    yield b''  # 끊김 알림 (Runner 가 듣던 말을 버림)
                continue
            gap = last_seq is not None and seq != last_seq + 1
            last_seq = seq
            if gap and not told:
                self.dropped = False
                buf, marks = b'', set()
                yield b''  # 사이 순번이 빠짐 (큐가 넘침 · 위 알림보다 먼저 꺼냄): 앞뒤를 한 말로 잇지 않게
            elif arrived is not None and at - arrived > GAP_S:  # 조각은 20 ms 마다: 0.3 s 비면 끊김 (Codex 32 차 P2)
                buf, marks = b'', set()
                yield b''  # 받은 시각 사이가 끊김: 앞뒤를 한 말로 잇지 않게
            arrived, told = at, False
            buf += pcm
            marks.add(mark)
            last = self.now()
            self.mic_ok = True
            self._refresh()
            while len(buf) >= CHUNK * 2:
                self.last_marks, self.last_at = frozenset(marks), at
                yield buf[:CHUNK * 2]
                buf = buf[CHUNK * 2:]
                marks = {mark} if buf else set()

    def play(self, pcm):
        """대답 소리. 마이크 소리는 비우지 않는다 (Codex 6 차 P2).
        스피커가 받지 않으면 앱 소리 길로 알리고, 다음에 낼 수 있을 때까지 「본체」 로 되돌리지 않는다."""
        if self.hub is None:
            return
        try:
            self.hub.play(pcm)
        except Exception:
            self.speaker_ok = False
            self._refresh()
            raise
        self.speaker_ok = True
        self._refresh()

    def close(self, timeout=6.0):
        self.closed.set()
        hub = self.hub
        if hub is not None:  # 내는 중인 대답이 EXIT 를 보낼 때까지 기다리고 새 대답은 막음 (Codex 31 · 32 차 P2)
            if hasattr(hub, 'close'):
                hub.close(timeout)
            elif hub.lock.acquire(timeout=timeout):
                hub.lock.release()
        sub = self.sub
        if sub is not None and hasattr(sub, 'Close'):
            try:
                sub.Close()
            except Exception:
                pass
