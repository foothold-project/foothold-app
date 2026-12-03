"""Go2 본체 마이크 · 스피커를 DDS 로 (키 없음 · WebRTC 아님). 11/29 실기에서 확인한 길:

- 스피커: rt/api/audiohub (Request_ · Response_). megaphone 4001 들어가기 → 4003 wav 조각 (base64 16384 자) → 4002 나오기.
  21:3x 팀장이 본체에서 「풋홀드 준비됐습니다」 를 들음. 이 모듈은 audiohub 의 4001 · 4003 · 4002 만 부른다 (몸 · 볼륨 요청 없음).
- 마이크: rt/audiosender (unitree_go AudioData_) 는 Opus 조각 (TOC 0xfc: 48 kHz · 20 ms · 스테레오, 초당 50 개).
  libopus (ctypes) 로 풀어 16 kHz mono 로. 받아쓰기 품질은 실기 미확인 (STATUS-A25.md).

sound.Alsa 와 같은 꼴 (chunks · play · close). 본체 소리를 못 쓰면 report('app', 까닭) 로 알린다 (앱 소리 길, A24).
"""
import base64
import logging
import ctypes
import ctypes.util
import json
import os
import queue
import threading
import time
from array import array

from .sound import CHUNK, CUE_TICK, MIC_DROP, RATE, to_wav

HUB_SERVICE = 'audiohub'
MIC_TOPIC = 'rt/audiosender'
ENTER, EXIT, UPLOAD = 4001, 4002, 4003
log = logging.getLogger('foothold.voice')
ALLOWED = (ENTER, EXIT, UPLOAD)  # 소리만. 다른 api 는 부르지 않는다.
B64_BLOCK = 16384  # 순정 앱과 같은 조각 크기 (unitree_webrtc_connect webrtc_audiohub.py)
# 3104 = unitree_sdk2py RPC_ERR_CLIENT_API_TIMEOUT (손님 쪽 시간 초과, 본체 audiohub 가 바쁨 · 아직 안 뜸). 다시 해 볼 쉼: 0.5 · 1.0 s
# (세 번까지 · 쉼 합 1.5 s). 한 번 시도가 SetTimeout 5 s 까지 걸릴 수 있어 최악 약 16.5 s 동안 스피커 줄이 막힌다 (urgent 가 끊음).
BUSY_CODE = 3104
CUT_CODE = -1  # interrupt() 로 끊김 (본체 코드 아님)
RETRY_WAITS = (0.5, 1.0)
CALL_TIMEOUT_S = 5.0   # sdk_open 의 audiohub 손님 한도
ENTER_TIMEOUT_S = 1.5  # ENTER 만 짧게 (0 이면 원래 한도). 실측 ENTER 시간은 아직 없음 (FOOTHOLD_VOICE_HUB_ENTER_TIMEOUT_S)
SILENCE_S = 3.0  # 이만큼 마이크 조각이 없으면 끊긴 것으로
# 켜짐 인사 전 기다림: 본체 소리 서비스 (마이크 조각이 오기 시작함) 가 이만큼 살아 있은 뒤에 낸다. 찬 부팅 직후 audiohub 는
# upload 3104 로 실패하거나 (12/03 앞 부팅 기록) 받고도 소리를 내지 않을 수 있다 (12/03 12:12 켜짐: 실패 줄 없이 안 들림, 미확인).
SPEAKER_SETTLE_S = 10.0
# 올리기 3104 뒤 「본체가 이미 그 소리를 내는가」 를 본체 마이크로 본다 (Codex 12/04 01:06 반려: 응답만 잃은 올리기).
# 본체 스피커는 마이크 바로 옆이라 사람 말 (1 m RMS 540~770) 보다 훨씬 크다고 본 값. 실측 아님 (FOOTHOLD_VOICE_PLAYING_RMS).
PLAYING_RMS = float(os.environ.get('FOOTHOLD_VOICE_PLAYING_RMS', 2000))
PLAY_CHECK_S = 0.5  # 마지막 블록 뒤 소리가 나기까지 실측 최대 435 ms (Hub.MARGIN_S 주석)
RESEND_TIMEOUT_S = 2.0  # 한 번 다시 보낼 때의 RPC 한도 (짧게: 첫 부름 대답이 늦지 않게)
MIC_GAP_S = 1.0  # 마이크 조각 (Opus 20 ms) 사이가 이보다 길면 끊긴 것으로 보고 SPEAKER_SETTLE_S 를 처음부터 다시 센다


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

    # 다 올린 뒤 실제 소리가 나기까지 늦음: 12/03 06:53 본체 마이크 실측 71 ~ 435 ms (28 개). 0.3 s 였을 때는 늦음이
    # 그보다 긴 소리의 끝이 나오기 (4002) 에 잘렸다 (팀장 06:44 「끝이 잘린 소리」). 최대 실측 + 여유로 0.8 s.
    MARGIN_S = 0.8

    def __init__(self, client, *, sleep=None, margin_s=MARGIN_S, enter_timeout_s=None, playing=None, now=time.monotonic):
        self.client, self.sleep, self.margin_s = client, sleep, margin_s
        self.playing, self.now = playing, now  # playing(t0): t0 뒤 본체 마이크에 본체 소리가 들렸나 (없으면 모름 = 안 들림)
        self.call_timeout_s = CALL_TIMEOUT_S
        self.uploaded, self.upload_at = False, None
        self.enter_timeout_s = float(os.environ.get('FOOTHOLD_VOICE_HUB_ENTER_TIMEOUT_S', ENTER_TIMEOUT_S)) \
            if enter_timeout_s is None else enter_timeout_s
        self.lock = threading.Lock()
        self.cut = threading.Event()  # interrupt(): 지금 소리의 끝 기다림을 끊고 다음 소리를 곧바로 올린다
        self.calls = []  # (api, code) 기록 (시험 · 진단)

    def _call(self, api, param):
        assert api in ALLOWED, api
        code, _ = self.client._Call(api, json.dumps(param, ensure_ascii=True))
        self.calls.append((api, code))
        return code

    def play(self, pcm):
        """소리 하나. audiohub 가 RPC 시간 초과 (3104) 로 거절하면 RETRY_WAITS 만큼 쉬었다 다시 (조정 12/03 18:28: 18:06 · 18:11
        기록에 upload 3104 세 번 · 말이 사라짐). 그 사이 interrupt() (urgent 말 · 앱 STOP) 가 오면 다시 하지 않고 곧 실패로 돌려 다음 소리
        차례를 깨지 않는다. 다른 코드는 다시 하지 않음. 결과는 한 줄씩 기록 (성공 · 실패 · 다시 한 수)."""
        wav = to_wav(pcm)
        b64 = base64.b64encode(wav).decode('ascii')
        blocks = [b64[i:i + B64_BLOCK] for i in range(0, len(b64), B64_BLOCK)]
        with self.lock:
            self.cut.clear()
            for tries, pause in enumerate((*RETRY_WAITS, None), 1):
                code = self._once(blocks, pcm)
                if code == 0:
                    log.warning('voice play ok tries=%d', tries)
                    return
                if code == CUT_CODE:  # 끊긴 소리는 다 낸 것이 아니다 (Codex 18:27: 끊긴 STOP 을 ok 로 남김)
                    log.warning('voice play cut tries=%d', tries)
                    raise ConnectionError('audiohub cut')
                # 올리기를 한 블록이라도 보낸 뒤의 3104 는 본체가 이미 받았을 수 있다 (응답만 잃음): 그대로 다시 올리면 같은 소리가
                # 두 번 날 수 있다 (Codex 12/04 00:57 반려 2). 본체 마이크로 그 소리가 났는지 보고, 안 났을 때만 한 번 짧게 다시 (01:06 반려).
                if code == BUSY_CODE and self.uploaded and not self.cut.is_set():
                    self._after_upload_busy(blocks, pcm, tries)
                    return
                if code != BUSY_CODE or pause is None or self.cut.is_set():
                    log.warning('voice play failed code=%s tries=%d', code, tries)
                    raise ConnectionError(f'audiohub {code}')
                log.warning('voice play busy code=%s tries=%d, again in %.1fs', code, tries, pause)
                if self.sleep is None:
                    if self.cut.wait(pause):
                        log.warning('voice play failed code=%s tries=%d (interrupted)', code, tries)
                        raise ConnectionError(f'audiohub {code}')
                else:
                    self.sleep(pause)

    def _after_upload_busy(self, blocks, pcm, tries):
        """올리기 3104 뒤: 본체가 그 소리를 내고 있거나 냈으면 낸 것으로 (다시 안 보냄). 아니면 RESEND_TIMEOUT_S 한도로 한 번만
        다시 보낸다. 그것도 안 되면 실패 (Runner 가 앱 말주머니 · 앱 스피커로 대답)."""
        if self._heard_self():
            log.warning('voice play upload busy tries=%d, heard on robot mic: not resent', tries)
            return
        log.warning('voice play upload busy tries=%d, not heard: resend once', tries)
        set_timeout = getattr(self.client, 'SetTimeout', None)
        if set_timeout is not None:
            self.call_timeout_s = RESEND_TIMEOUT_S
            set_timeout(RESEND_TIMEOUT_S)
        try:
            code = self._once(blocks, pcm)
        finally:
            if set_timeout is not None:
                self.call_timeout_s = CALL_TIMEOUT_S
                set_timeout(CALL_TIMEOUT_S)
        if code == 0:
            log.warning('voice play ok tries=%d (resent)', tries + 1)
            return
        if code == BUSY_CODE and self.uploaded and self._heard_self():
            log.warning('voice play upload busy tries=%d, heard on robot mic', tries + 1)
            return
        log.warning('voice play failed code=%s tries=%d (resent)', code, tries + 1)
        raise ConnectionError(f'audiohub {code}')

    def _heard_self(self):
        """올리기를 시작한 뒤 본체 마이크에 본체 소리가 들렸나. 막 끝난 올리기면 PLAY_CHECK_S 만큼 기다려 본다."""
        if self.playing is None:
            return False
        if self.playing(self.upload_at):
            return True
        if self.sleep is None:
            self.cut.wait(PLAY_CHECK_S)
        else:
            self.sleep(PLAY_CHECK_S)
        return bool(self.playing(self.upload_at))

    def _once(self, blocks, pcm):
        """ENTER · 올리기 · 소리 길이만큼 기다림 · EXIT 한 번. 0 이면 낸 것, 아니면 거절 코드 (EXIT 는 늘, ENTER 거절만 빼고).
        interrupt() 가 오면 새 ENTER · 다음 블록을 보내지 않고, 기다림이 끊기면 CUT_CODE (낸 것으로 치지 않음)."""
        self.uploaded, self.upload_at = False, None
        if self.cut.is_set():
            return CUT_CODE
        code = self._enter()
        if code != 0:
            return code
        try:
            for i, block in enumerate(blocks, 1):
                if self.cut.is_set():
                    return CUT_CODE
                if not self.uploaded:
                    self.upload_at = self.now()
                self.uploaded = True
                code = self._call(UPLOAD, {'current_block_size': len(block), 'block_content': block,
                                           'current_block_index': i, 'total_block_number': len(blocks)})
                if code != 0:
                    return code
            wait = len(pcm) / (2 * RATE) + self.margin_s
            if self.sleep is None:
                if self.cut.wait(wait):
                    return CUT_CODE
            else:
                self.sleep(wait)
                if self.cut.is_set():
                    return CUT_CODE
            return 0
        finally:
            self._call(EXIT, {})

    def _enter(self):
        """ENTER 만 짧은 한도 (ENTER_TIMEOUT_S): 12/04 00:27 실기에서 3104 (RPC 시간 초과) 로 「네」 가 약 10 s 늦었다.
        한도가 지나면 3104 로 돌아와 RETRY_WAITS 뒤 곧 다시 한다. 올리기 · EXIT 는 원래 한도 (CALL_TIMEOUT_S)."""
        set_timeout = getattr(self.client, 'SetTimeout', None)
        if set_timeout is None or not self.enter_timeout_s:
            return self._call(ENTER, {})
        set_timeout(self.enter_timeout_s)
        try:
            return self._call(ENTER, {})
        finally:
            set_timeout(self.call_timeout_s)

    def interrupt(self):
        """동작 말 (팀장 12/03 「늦어지면 안 됨」 · Codex 14:33 반려 1): 앞 소리가 끝나기를 기다리지 않는다. 지금 내는 소리의
        기다림을 끊어 곧 EXIT 하고, 다음 play (동작 말) 가 바로 ENTER · 올리기를 한다. 본체가 앞 소리를 그 순간 끊는지는 실기 미확인."""
        self.cut.set()


def sdk_open(nic):
    """실기: unitree_sdk2py 로 audiohub 손님과 마이크 구독을 만든다 (DDS 공장은 한 프로세스에 한 번, 이미 있으면 그대로)."""
    from unitree_sdk2py.core.channel import ChannelFactoryInitialize, ChannelSubscriber
    from unitree_sdk2py.idl.unitree_go.msg.dds_ import AudioData_
    from unitree_sdk2py.rpc.client import Client
    ChannelFactoryInitialize(0, nic)
    client = Client(HUB_SERVICE, False)
    client.SetTimeout(CALL_TIMEOUT_S)
    for api in ALLOWED:
        client._RegistApi(api, 0)

    def subscribe(callback):
        sub = ChannelSubscriber(MIC_TOPIC, AudioData_)
        sub.Init(lambda msg: callback(msg.data), 0)
        return sub
    return client, subscribe


class Go2Dds:
    """본체 마이크 (rt/audiosender) · 본체 스피커 (audiohub). 키 · 순정 앱 연결과 상관없음."""

    heard_since = None  # 마이크 조각이 끊김 없이 오기 시작한 때 (본체 소리 서비스가 살아 있다는 표시)
    heard_at = None  # 마지막 마이크 조각을 받은 때
    # 11/29 실기: 늘 나는 소음 RMS ~360 · 1 m 말 RMS 540~770 (+6 dB). 바닥 + 12 dB 로는 못 잡음.
    segmenter_opts = {'margin_db': 4.5, 'warm_s': 1.0, 'relearn': True}

    def __init__(self, nic='enP8p1s0', *, report=lambda source, code: None, open_dds=None, decoder=Opus,
                 now=time.monotonic, silence_s=SILENCE_S):
        self.report, self.now, self.silence_s = report, now, silence_s
        self.state = None
        self.closed = threading.Event()
        self.q = queue.Queue(maxsize=500)  # 10 s
        self.hub = None
        self.loud_at = None  # 마지막으로 본체 마이크에 PLAYING_RMS 넘는 소리가 온 때 (본체 스피커 소리로 본다)
        self.speaker_ok = True
        self.dropped = self._requeue_boundary = False
        try:
            client, subscribe = (open_dds or sdk_open)(nic)
            self.hub = Hub(client, playing=self._loud_since, now=self.now)
            self.decoder = decoder()
            self.sub = subscribe(self._on_packet)
        except Exception:  # SDK · libopus 없음 · DDS 안 됨: 앱 소리 길
            self.sub = None
            self._set('app', 'unreachable')

    def _set(self, source, code):
        if (source, code) != self.state:
            self.state = (source, code)
            try:
                self.report(source, code)
            except Exception:
                pass

    def _on_packet(self, packet):
        try:
            pcm = self.decoder.decode(packet)
        except Exception:
            return
        if pcm:
            t = self.now()
            # 조각 사이가 MIC_GAP_S 넘게 비면 처음부터 다시 센다 (Codex 12:39 반려 2: 큐가 비는 길을 거치지 않은 공백도)
            if self.heard_since is None or self.heard_at is None or t - self.heard_at > MIC_GAP_S:
                self.heard_since = t
            self.heard_at = t
            samples = array('h', pcm[:len(pcm) // 2 * 2])
            if samples and (sum(x * x for x in samples) / len(samples)) ** 0.5 >= PLAYING_RMS:
                self.loud_at = t
            self._put(pcm)

    def _loud_since(self, t0):
        at = self.loud_at
        return at is not None and t0 is not None and at >= t0

    def _put(self, item):
        """가득 차면 가장 오래된 소리를 버리고 새것을 넣는다 (새 정지 말을 살림). 버렸으면 끊김 (b'') 을 알린다 (Codex 7 차 P1)."""
        while True:
            try:
                self.q.put_nowait(item)
                return
            except queue.Full:
                try:
                    old = self.q.get_nowait()
                except queue.Empty:
                    continue
                if old is None:  # 경계 표시는 버리지 않고 앞으로 (아래에서 다시 넣음)
                    self._requeue_boundary = True
                self.dropped = True

    def boundary(self):
        """Runner: 조종권 · 정지 세대가 바뀜. 지금까지 쌓인 소리 뒤에 경계 (None) 를 넣는다."""
        self._put(None)

    def chunks(self):
        if self.hub is None:
            return
        buf, last = b'', self.now()
        while not self.closed.is_set():
            if self.dropped or self._requeue_boundary:
                self.dropped, buf = False, b''
                yield MIC_DROP  # 소리를 버렸음: 앞뒤를 한 말로 잇지 않게 (깨운 창은 닫지 않음 · wake-1203)
                if self._requeue_boundary:
                    self._requeue_boundary = False
                    yield None
            try:
                item = self.q.get(timeout=0.2)
                if item is None:
                    yield None
                    continue
                buf += item
            except queue.Empty:
                if self.sub is not None and self.now() - last > self.silence_s and self.state != ('app', 'lost'):
                    self.heard_since = None  # 소리 서비스가 다시 살아날 때부터 다시 센다
                    self._set('app', 'lost')
                    buf = b''
                    yield b''  # 끊김 알림 (Runner 가 듣던 말을 버림)
                else:
                    yield CUE_TICK
                continue
            last = self.now()
            if self.speaker_ok:
                self._set('go2', None)
            while len(buf) >= CHUNK * 2:
                yield buf[:CHUNK * 2]
                buf = buf[CHUNK * 2:]

    def speaker_ready(self, settle_s=SPEAKER_SETTLE_S):
        """켜짐 인사를 내도 되나: 스피커 손님이 있고 마이크 조각이 settle_s 넘게 오고 있음 (본체 소리 서비스가 다 뜸)."""
        since, at, t = self.heard_since, self.heard_at, self.now()
        return (self.hub is not None and since is not None and at is not None and t - at <= MIC_GAP_S
                and t - since >= settle_s)

    def play(self, pcm):
        """대답 소리. 마이크 소리는 비우지 않는다 (Runner 가 마이크 스레드 대답일 때만 flush · Codex 6 차 P2).
        스피커가 받지 않으면 앱 소리 길로 알리고, 다음에 낼 수 있을 때까지 「본체」 로 되돌리지 않는다."""
        if self.hub is None:
            return
        try:
            self.hub.play(pcm)
        except Exception:
            self.speaker_ok = False
            self._set('app', 'speaker_error')
            raise
        if not self.speaker_ok:
            self.speaker_ok = True
            self._set('go2', None)

    def interrupt(self):
        if self.hub is not None:
            self.hub.interrupt()

    def backlog_s(self):
        # 줄의 조각은 Opus 한 묶음 (20 ms · 320 표본) 이라 CHUNK (0.1 s) 로 세면 5 배로 부풀었다 (12/03 Go2 X 「backlog_s=50.0」 = 줄 가득 500 개 = 10 s).
        with self.q.mutex:
            return sum(len(item) for item in self.q.queue if item) / 2 / RATE

    def flush(self):
        """쌓인 마이크 소리를 버린다 (Runner: 조종권 · 정지 세대가 바뀌면)."""
        while True:
            try:
                if self.q.get_nowait() is None:
                    self._requeue_boundary = True  # 경계는 지우지 않는다
            except queue.Empty:
                break

    def close(self):
        self.closed.set()
        sub = self.sub
        if sub is not None and hasattr(sub, 'Close'):
            try:
                sub.Close()
            except Exception:
                pass
