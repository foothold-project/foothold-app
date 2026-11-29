"""Go2 본체 마이크 · 스피커 (WebRTC LocalSTA, unitree_webrtc_connect 2.3.0). 민우 11/23 PoC (minwoo_voice) 의 길.

실기 미확인: 팀장 옆 시험 순서는 STATUS-A25.md. 알려진 제약 (라이브러리 코드 · 문서):
- Go2 펌웨어 1.1.15 이상은 기기 AES-128 키가 있어야 붙는다 (con_notify data2 == 3). 키는 팀장이 둔 파일
  (FOOTHOLD_GO2_AES_KEY_FILE, 없으면 KEY_FILE) 에서만 읽고, 값은 출력 · 기록하지 않는다 (GUIDE-go2-key.md).
- 로봇은 WebRTC 손님을 하나만 받는다: 순정 앱이 붙어 있으면 RobotBusyError, 우리가 붙어 있으면 순정 앱이 못 붙는다.
- 이 연결로는 소리만 다룬다 (소리 통로 켜기 · 끄기 요청). 동작 · 자세 요청은 보내지 않는다.
본체 길을 못 쓰면 (키 없음 · 순정 앱 연결 중 · 닿지 않음) Go2Voice 가 그 까닭을 알리고 (앱은 앱 마이크 · 앱 스피커 길,
A24 부르기) 잠시 뒤 다시 붙어 본다.
"""
import asyncio
import os
import queue
import time
import re
import sys
import threading
import types

from .go2_key import check_file
from .sound import RATE

SR = 48000
KEY_FILE = os.path.expanduser('~/foothold-robot/private/go2_aes.key')
# 까닭 → 다시 붙어 보기까지 (s). 순정 앱은 닫히면 바로 쓰고 싶으니 짧게.
RETRY_S = {'no_key': 60.0, 'busy': 20.0, 'key_rejected': 300.0, 'unreachable': 30.0, 'lost': 5.0, 'error': 60.0}
LOST_S = 3.0  # 소리 틀이 이만큼 안 오면 연결을 끊고 다시 붙음 (앱 소리 길로 알림)
STALL_S = 0.5  # 연결은 살아 있는데 소리 틀이 이만큼 안 오면 끊김 (틀은 20 ms 마다)


class Go2AudioError(ConnectionError):
    def __init__(self, code):
        super().__init__('Go2 audio: ' + code)
        self.code = code


def classify(error):
    """라이브러리 · 망 오류 → 까닭 (키 값 · 오류 원문은 넣지 않는다)."""
    name = type(error).__name__
    if name == 'RobotBusyError':
        return 'busy'
    if name in ('AesKeyRequiredError', 'AesKeyRejectedError') or isinstance(error, ValueError) and 'aes' in str(error).lower():
        return 'key_rejected'
    if name in ('LocalSignalingPortError', 'NoSdpAnswerError', 'TimeoutError') or isinstance(
            error, (asyncio.TimeoutError, OSError)):
        return 'unreachable'
    return 'error'


def read_key(path):
    ok, why = check_file(path)
    if not ok:
        raise Go2AudioError('no_key')  # 까닭 (missing · too_open · bad_format) 만, 값은 넣지 않는다
    with open(path, encoding='ascii') as f:
        return f.read().strip()


def _no_portaudio():
    """라이브러리 webrtc_audio 는 sounddevice 를 꼭 들여오지만 우리는 그 로컬 재생을 쓰지 않는다.
    Jetson 에 PortAudio 가 없으면 (11/29 확인) 빈 모듈로 대신한다."""
    try:
        import sounddevice  # noqa: F401
    except (ImportError, OSError):
        sys.modules['sounddevice'] = types.ModuleType('sounddevice')


def to16k(frame):
    """aiortc AudioFrame (보통 48 kHz s16, 1 · 2 채널) → 16 kHz mono s16 bytes."""
    import numpy as np
    a = frame.to_ndarray().astype(np.float32)
    channels = len(frame.layout.channels)
    if a.ndim == 2 and a.shape[0] == 1:  # packed (s16): 1 x (표본 x 채널)
        a = a.reshape(-1, channels).mean(axis=1)
    elif a.ndim == 2:  # planar: 채널 x 표본
        a = a.mean(axis=0)
    step = max(1, round(frame.sample_rate / RATE))
    a = a[:len(a) // step * step].reshape(-1, step).mean(axis=1)
    return np.clip(a, -32768, 32767).astype(np.int16).tobytes()


def to48k_stereo(pcm):
    import numpy as np
    a = np.frombuffer(pcm, dtype=np.int16)
    a = np.repeat(a, SR // RATE)
    return np.stack([a, a], axis=1).astype(np.int16).tobytes()


class Go2Audio:
    """한 번의 연결. chunks() 가 끝나거나 Go2AudioError(code) 를 내면 이 연결은 끝."""

    def __init__(self, ip, *, key_file=None, connect_timeout_s=20.0):
        self.ip, self.key_file, self.connect_timeout_s = ip, key_file, connect_timeout_s
        self.inbox = queue.Queue(maxsize=600)  # 0.1 s 남짓 조각 · 가득 차면 옛 것을 버린다
        self.loop = self.conn = self.track = None
        self.ready, self.done, self.finished = threading.Event(), threading.Event(), threading.Event()
        self.error = None
        self.mark_fn, self.last_marks, self.last_at = None, None, None  # Go2Voice 가 넣고 읽는다
        self.loss_fn = None  # Go2Voice 가 넣는다
        self.frame_at = None  # 마지막 소리 틀을 받은 시각
        self.stall_told = False  # 이번 멈춤을 알렸음 (감시 · on_frame 이 함께 씀)
        self.seq = 0
        threading.Thread(target=self._thread, name='fh-voice-go2', daemon=True).start()

    def _thread(self):
        self.loop = asyncio.new_event_loop()
        try:
            self.loop.run_until_complete(self._main())
        except Go2AudioError as error:
            self.error = error.code
        except BaseException as error:
            self.error = classify(error)
        finally:
            self.ready.set()
            self.done.set()
            self.inbox.put(None)
            self.finished.set()

    async def _main(self):
        _no_portaudio()
        from unitree_webrtc_connect.webrtc_driver import UnitreeWebRTCConnection, WebRTCConnectionMethod
        from unitree_webrtc_connect.webrtc_audio import QueuedAudioTrack
        kwargs = {'ip': self.ip}
        if self.key_file:
            kwargs['aes_128_key'] = read_key(self.key_file)
        self.conn = UnitreeWebRTCConnection(WebRTCConnectionMethod.LocalSTA, **kwargs)
        try:
            await asyncio.wait_for(self.conn.connect(), timeout=self.connect_timeout_s)
        except BaseException:
            try:  # 거절 (순정 앱) · 시간 넘김: 반쯤 연 연결을 닫는다
                await asyncio.wait_for(self.conn.disconnect(), timeout=5)
            except Exception:
                pass
            raise
        try:
            self.track = QueuedAudioTrack()  # 첫 9 s 조용한 소리로 로봇 쪽 앞부분 버림을 흡수
            self.conn.pc.addTrack(self.track)

            async def on_frame(frame):
                mark_fn = self.mark_fn
                try:
                    mark = mark_fn() if mark_fn is not None else None
                except Exception:
                    mark = ('unavailable',)
                now = time.monotonic()
                if self.frame_at is not None and now - self.frame_at > STALL_S and not self.stall_told:
                    self._stalled()  # 감시가 보기 전에 소리가 다시 옴: 여기서 알린다 (Codex 38 차 P1)
                self.frame_at, self.stall_told = now, False
                self.seq += 1  # 받은 순간의 조종권 · 정지 세대와 시각 · 순번을 붙인다 (Codex 16 · 21 차 P1)
                item = (self.seq, mark, time.monotonic(), to16k(frame))
                while True:
                    try:
                        self.inbox.put_nowait(item)
                        break
                    except queue.Full:  # 가득 차면 가장 오래된 것을 버린다 (새 「멈춰」 를 살림 · 꺼낸 쪽이 순번으로 끊김을 봄)
                        try:
                            self.inbox.get_nowait()
                        except queue.Empty:
                            pass
            self.conn.audio.add_track_callback(on_frame)
            self.conn.audio.switchAudioChannel(True)
            self.ready.set()
            while not self.done.is_set() and self.conn.isConnected:
                await asyncio.sleep(0.2)
                # 연결은 살아 있는데 소리가 멈춤: 바로 알리고 순번을 건너뛰어 이어지는 소리와 잇지 않게 (Codex 37 차 P1)
                if self.frame_at is not None and time.monotonic() - self.frame_at > STALL_S and not self.stall_told:
                    self._stalled()
                if self.frame_at is not None and time.monotonic() - self.frame_at > LOST_S:
                    break  # 오래 멈춤: 끊긴 것으로 (앱에 알리고 다시 붙음 · Codex 40 차 P2)
            if not self.done.is_set():
                self.error = 'lost'
                loss_fn = self.loss_fn
                if loss_fn is not None:  # 끊기 (최대 5 s) 전에 알린다: 받아쓰는 중인 움직임을 버리게 (Codex 32 차 P1)
                    try:
                        loss_fn()
                    except Exception:
                        pass
        finally:
            try:
                self.conn.audio.switchAudioChannel(False)
            finally:
                await asyncio.wait_for(self.conn.disconnect(), timeout=5)

    def _stalled(self):
        self.stall_told = True
        self.seq += 1  # 순번을 건너뛰어 꺼내는 쪽이 끊김 (b'') 을 보게
        loss_fn = self.loss_fn
        if loss_fn is not None:
            try:
                loss_fn()
            except Exception:
                pass

    def chunks(self):
        self.ready.wait(self.connect_timeout_s + 5)
        if self.error:
            raise Go2AudioError(self.error)
        if not self.ready.is_set():
            self.close()
            raise Go2AudioError('unreachable')
        last = None
        while True:
            item = self.inbox.get()
            if item is None:
                if self.error:
                    raise Go2AudioError(self.error)
                return
            seq, mark, self.last_at, chunk = item
            if last is not None and seq != last + 1:
                yield b''  # 사이 소리를 버렸음: 앞뒤를 한 말로 잇지 않게
            last = seq
            self.last_marks = frozenset({mark})
            yield chunk

    def play(self, pcm):
        if self.track is None or self.loop is None:
            return
        async def send():
            await self.track.enqueue_pcm(to48k_stereo(pcm))
        asyncio.run_coroutine_threadsafe(send(), self.loop).result(len(pcm) / (2 * RATE) + 12)

    def close(self, wait_s=6.0):
        """소리 통로를 끄고 연결을 끊는다 (순정 앱이 바로 붙을 수 있게 끊길 때까지 잠깐 기다림)."""
        self.done.set()
        self.finished.wait(wait_s)


class Go2Voice:
    """소리 길 (sound.Alsa 와 같은 꼴): 본체에 붙어 있으면 본체 마이크 · 스피커, 못 붙으면 그 까닭을 report(source, code)
    로 알리고 (source 'app': 앱 마이크 · 앱 스피커를 쓰라는 뜻) 잠시 뒤 다시 붙어 본다. 못 붙은 동안에는 듣지도 말하지도 않는다."""

    def __init__(self, ip, *, key_file=None, report=lambda source, code: None, connect=Go2Audio, retry_s=None):
        self.ip, self.key_file, self.report, self.connect = ip, key_file or KEY_FILE, report, connect
        self.retry_s = {**RETRY_S, **(retry_s or {})}
        self.audio = None
        self.state = None
        self.closed = threading.Event()
        self.connected_once = False
        self.mark_fn, self.last_marks, self.last_at = None, None, None  # Runner 가 mark_fn 을 넣고 last_* 를 읽는다
        self.loss_fn = None  # Runner 가 넣는다 (끊김을 아는 순간 부름)

    def _set(self, source, code):
        if (source, code) != self.state:
            self.state = (source, code)
            try:
                self.report(source, code)
            except Exception:  # 알리기가 안 돼도 소리 길은 이어 간다
                pass

    def chunks(self):
        while not self.closed.is_set():
            ok, _ = check_file(self.key_file)
            if not ok:
                code = 'no_key'
            else:
                audio = self.audio = self.connect(self.ip, key_file=self.key_file)
                audio.mark_fn = self.mark_fn
                audio.loss_fn = self.loss_fn
                code = 'lost'
                if self.connected_once:
                    yield b''  # 다시 붙음: 앞 연결에서 반쯤 들은 말을 잇지 않게 (Codex 27 차 P1)
                    self.connected_once = False
                try:
                    for chunk in audio.chunks():
                        self.connected_once = True  # 이 연결에서 소리를 냈음
                        self._set('go2', None)
                        self.last_marks, self.last_at = getattr(audio, 'last_marks', None), getattr(audio, 'last_at', None)
                        yield chunk
                        if self.closed.is_set():
                            return
                except Go2AudioError as error:
                    code = error.code
                finally:
                    self.audio = None
                    audio.close()
                if self.connected_once:
                    yield b''  # 끊긴 그 자리에서 알림: 받아쓰는 중인 움직임을 버리게 (다음 연결을 기다리지 않음 · Codex 31 차 P1)
                    self.connected_once = False
            if self.closed.is_set():
                return
            self._set('app', code)
            self.closed.wait(self.retry_s.get(code, 60.0))

    def play(self, pcm):
        audio = self.audio
        if audio is not None and self.state == ('go2', None):
            audio.play(pcm)

    def close(self):
        self.closed.set()
        audio = self.audio
        if audio is not None:
            audio.close()
