"""Go2 본체 마이크 · 스피커 (WebRTC LocalSTA, unitree_webrtc_connect 2.3.0). 민우 11/23 PoC (minwoo_voice) 의 길.

실기 미확인 (11/29 18:0x): 팀장 옆 시험 순서는 STATUS-A24.md. 알려진 제약 (라이브러리 코드 · 문서):
- Go2 펌웨어 1.1.15 이상은 기기 AES-128 키가 있어야 붙는다 (con_notify data2 == 3). 키는 팀장이 둔 파일
  (FOOTHOLD_GO2_AES_KEY_FILE) 에서만 읽고, 값은 출력 · 기록하지 않는다.
- 로봇은 WebRTC 손님을 하나만 받는다: 순정 앱이 붙어 있으면 RobotBusyError, 우리가 붙어 있으면 순정 앱이 못 붙는다.
- 이 연결로는 소리만 다룬다 (소리 통로 켜기 · 끄기 요청). 동작 · 자세 요청은 보내지 않는다.
"""
import asyncio
import queue
import re
import threading

from .sound import RATE

SR = 48000


def read_key(path):
    with open(path, encoding='ascii') as f:
        key = f.read().strip()
    if not re.fullmatch(r'[0-9a-fA-F]{32}', key):
        raise ValueError('Go2 AES key file must hold 32 hex characters')  # 값은 넣지 않는다
    return key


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
    def __init__(self, ip, *, key_file=None, connect_timeout_s=20.0):
        self.ip, self.key_file, self.connect_timeout_s = ip, key_file, connect_timeout_s
        self.inbox = queue.Queue(maxsize=600)  # 0.1 s 남짓 조각 · 가득 차면 옛 것을 버린다
        self.loop = self.conn = self.track = None
        self.ready, self.done = threading.Event(), threading.Event()
        self.error = None
        threading.Thread(target=self._thread, name='fh-voice-go2', daemon=True).start()

    def _thread(self):
        self.loop = asyncio.new_event_loop()
        try:
            self.loop.run_until_complete(self._main())
        except BaseException as error:
            self.error = type(error).__name__
        finally:
            self.ready.set()
            self.done.set()
            self.inbox.put(None)

    async def _main(self):
        from unitree_webrtc_connect.webrtc_driver import UnitreeWebRTCConnection, WebRTCConnectionMethod
        from unitree_webrtc_connect.webrtc_audio import QueuedAudioTrack
        kwargs = {'ip': self.ip}
        if self.key_file:
            kwargs['aes_128_key'] = read_key(self.key_file)
        self.conn = UnitreeWebRTCConnection(WebRTCConnectionMethod.LocalSTA, **kwargs)
        await asyncio.wait_for(self.conn.connect(), timeout=self.connect_timeout_s)
        try:
            self.track = QueuedAudioTrack()  # 첫 9 s 조용한 소리로 로봇 쪽 앞부분 버림을 흡수
            self.conn.pc.addTrack(self.track)

            async def on_frame(frame):
                try:
                    self.inbox.put_nowait(to16k(frame))
                except queue.Full:
                    pass
            self.conn.audio.add_track_callback(on_frame)
            self.conn.audio.switchAudioChannel(True)
            self.ready.set()
            while not self.done.is_set() and self.conn.isConnected:
                await asyncio.sleep(0.2)
        finally:
            try:
                self.conn.audio.switchAudioChannel(False)
            finally:
                await asyncio.wait_for(self.conn.disconnect(), timeout=5)

    def chunks(self):
        self.ready.wait(self.connect_timeout_s + 5)
        if self.error:
            raise ConnectionError('Go2 audio: ' + self.error)
        while True:
            chunk = self.inbox.get()
            if chunk is None:
                if self.error:
                    raise ConnectionError('Go2 audio: ' + self.error)
                return
            yield chunk

    def play(self, pcm):
        if self.track is None or self.loop is None:
            return
        async def send():
            await self.track.enqueue_pcm(to48k_stereo(pcm))
        asyncio.run_coroutine_threadsafe(send(), self.loop).result(len(pcm) / (2 * RATE) + 12)

    def close(self):
        self.done.set()
