"""A25 본체 소리 DDS 길 (키 없음): 가짜 audiohub 손님 · 가짜 마이크 구독. libopus 가 있으면 진짜 Opus 조각도 풀어 본다.
실기: 스피커는 11/29 팀장이 들음 (megaphone 4001 · 4003 · 4002). 마이크 받아쓰기 품질은 미확인."""
import base64
import ctypes
import ctypes.util
import io
import json
import math
import threading
import wave
from array import array

import pytest

from foothold_agent.voice import go2_dds, runner, sound
from foothold_agent.voice.go2_dds import ALLOWED, B64_BLOCK, Go2Dds, Hub, down16k


class FakeClient:
    def __init__(self, codes=None):
        self.sent, self.codes = [], dict(codes or {})

    def _Call(self, api, parameter):
        self.sent.append((api, json.loads(parameter)))
        return self.codes.get(api, 0), ''


def pcm_of(seconds, freq=440, amp=8000):
    n = int(seconds * sound.RATE)
    return array('h', [int(amp * math.sin(2 * math.pi * freq * i / sound.RATE)) for i in range(n)]).tobytes()


def test_hub_plays_through_megaphone_only_and_waits_for_the_sound():
    client, slept = FakeClient(), []
    pcm = pcm_of(1.5)
    Hub(client, sleep=slept.append, margin_s=0.3).play(pcm)
    apis = [a for a, _ in client.sent]
    assert apis[0] == 4001 and apis[-1] == 4002 and set(apis[1:-1]) == {4003} and set(apis) <= set(ALLOWED)
    blocks = [p for a, p in client.sent if a == 4003]
    assert [b['current_block_index'] for b in blocks] == list(range(1, len(blocks) + 1))
    assert all(b['total_block_number'] == len(blocks) and len(b['block_content']) <= B64_BLOCK for b in blocks)
    wav = base64.b64decode(''.join(b['block_content'] for b in blocks))
    with wave.open(io.BytesIO(wav)) as w:  # 올린 것을 이어 붙이면 그 wav (16 kHz mono)
        assert (w.getframerate(), w.getnchannels()) == (16000, 1) and w.readframes(w.getnframes()) == pcm
    assert slept == [pytest.approx(1.8)]


def test_hub_default_waits_past_measured_playback_delay():
    # 12/03 06:53 실측: 올리기 끝 → 소리 시작이 최대 435 ms. 기본 여유가 그보다 짧으면 끝이 4002 에 잘린다.
    client, slept = FakeClient(), []
    Hub(client, sleep=slept.append).play(pcm_of(1.0))
    assert slept[0] - 1.0 >= 0.435 + 0.3


def test_hub_upload_failure_still_exits_megaphone():
    # 올리기 3104 는 다시 하지 않는다 (본체가 받았을 수 있음 · Codex 12/04 00:57 반려 2 · 01:19 반려). EXIT 는 늘
    client, slept = FakeClient({4003: 3104}), []
    with pytest.raises(ConnectionError):
        Hub(client, sleep=slept.append).play(pcm_of(0.5))
    assert [a for a, _ in client.sent] == [4001, 4003, 4002]
    assert slept == []


class LostReply(FakeClient):
    """lose 번째 올리기 블록에서 한 번 3104. applied: 본체에는 들어가고 응답만 잃음. 본체가 받은 완성 WAV 수를 센다."""
    def __init__(self, lose=1, applied=True):
        super().__init__()
        self.lose, self.apply_lost, self.got, self.complete = lose, applied, [], 0

    def _Call(self, api, parameter):
        p = json.loads(parameter)
        self.sent.append((api, p))
        if api == 4001:
            self.got = []
        if api != 4003:
            return 0, ''
        lost = self.lose is not None and p['current_block_index'] == self.lose
        if not lost or self.apply_lost:
            self.got.append(p['current_block_index'])
            if self.got == list(range(1, p['total_block_number'] + 1)):
                self.complete += 1
        if lost:
            self.lose = None
            return 3104, ''
        return 0, ''


def test_hub_upload_applied_but_reply_lost_is_not_uploaded_again():
    # Codex 12/04 00:57 · 01:19 재현: 마지막 블록이 본체에 들어가고 응답만 3104. 마이크가 조용하든 (RMS 1999) 아니든
    # 다시 올리지 않는다: 완성 WAV 한 번, ENTER 한 번
    client = LostReply(lose=1)
    with pytest.raises(ConnectionError):
        Hub(client, sleep=lambda s: None).play(pcm_of(0.2))
    assert client.complete == 1 and [a for a, _ in client.sent].count(4001) == 1


class FlakyClient(FakeClient):
    """처음 n 번의 ENTER 를 3104 로 거절."""
    def __init__(self, n):
        super().__init__()
        self.left = n

    def _Call(self, api, parameter):
        self.sent.append((api, json.loads(parameter)))
        if api == 4001 and self.left:
            self.left -= 1
            return 3104, ''
        return 0, ''


def test_hub_3104_then_ok_plays_once(caplog):
    client = FlakyClient(1)
    with caplog.at_level('WARNING', logger='foothold.voice'):
        Hub(client, sleep=lambda s: None).play(pcm_of(0.5))
    assert [a for a, _ in client.sent] == [4001, 4001, 4003, 4003, 4002]   # 거절된 ENTER 뒤에는 EXIT 없음 (옛 규칙) · 0.5 s 는 조각 둘
    assert 'voice play busy code=3104 tries=1' in caplog.text and 'voice play ok tries=2' in caplog.text


def test_hub_3104_retry_stops_on_interrupt():
    # urgent 말 · 앱 STOP (interrupt) 이 오면 다시 하지 않고 곧 실패: 다음 소리 차례를 깨지 않는다
    client = FlakyClient(5)
    hub = Hub(client)
    hub.cut.wait = lambda timeout=None: True   # 쉬는 동안 interrupt 가 옴
    with pytest.raises(ConnectionError):
        hub.play(pcm_of(0.5))
    assert [a for a, _ in client.sent] == [4001]


def test_hub_enter_refused_sends_nothing_more():
    client = FakeClient({4001: 3203})
    with pytest.raises(ConnectionError):
        Hub(client, sleep=lambda s: None).play(pcm_of(0.5))
    assert [a for a, _ in client.sent] == [4001]


def test_down16k_mixes_stereo_and_takes_every_third():
    stereo48 = array('h', [v for i in range(9) for v in (i * 30, i * 30 + 6)])
    assert array('h', down16k(stereo48, 2)).tolist() == [33, 123, 213]


class FakeDecoder:
    def decode(self, packet):
        return bytes(packet) * 2  # 시험: 조각 그대로 (두 배 길이)


def make(report=None, **kw):
    box = {}

    def open_dds(nic):
        box['nic'] = nic

        def subscribe(cb):
            box['cb'] = cb
            return object()
        return FakeClient(), subscribe
    seen = []
    dds = Go2Dds('enP8p1s0', report=report or (lambda s, c: seen.append((s, c))), open_dds=open_dds,
                 decoder=FakeDecoder, **kw)
    return dds, box, seen


def test_mic_packets_become_100ms_chunks_and_report_body_source():
    dds, box, seen = make()
    for _ in range(4):
        box['cb'](b'\1\0' * 1000)  # 2000 B → 4000 B pcm 씩
    out = []
    for chunk in dds.chunks():
        out.append(chunk)
        if len(out) == 5:
            dds.close()
            break
    assert box['nic'] == 'enP8p1s0' and all(len(c) == sound.CHUNK * 2 for c in out)
    assert seen == [('go2', None)]


def test_mic_silence_reports_lost_then_back():
    t = [0.0]
    dds, box, seen = make(now=lambda: t[0], silence_s=1.0)
    box['cb'](b'\0' * 1600)
    gen = dds.chunks()
    next(gen)
    t[0] = 5.0

    def later():
        while ('app', 'lost') not in seen:
            pass
        box['cb'](b'\0' * 1600)
    threading.Thread(target=later, daemon=True).start()
    assert next(gen) == b''  # 끊김 알림
    next(gen)
    dds.close()
    assert seen == [('go2', None), ('app', 'lost'), ('go2', None)]


def test_speaker_ready_only_after_the_body_sound_service_has_run_a_while():
    """켜짐 인사는 본체 소리 서비스가 다 뜬 뒤에 (12/03 12:12 찬 부팅에 안 들림). 마이크 조각이 SPEAKER_SETTLE_S 넘게 와야."""
    from foothold_agent.voice.go2_dds import SPEAKER_SETTLE_S
    t = [100.0]
    dds, box, _ = make(now=lambda: t[0])
    assert not dds.speaker_ready()           # 마이크 조각이 아직 없음 (소리 서비스 아직)

    def flow(seconds, step=0.5):             # 조각이 끊김 없이 옴
        for _ in range(round(seconds / step)):
            t[0] = round(t[0] + step, 6)
            box['cb'](b'\0' * 1600)
    box['cb'](b'\0' * 1600)
    flow(SPEAKER_SETTLE_S - 0.5)
    assert not dds.speaker_ready()
    flow(0.5)
    assert dds.speaker_ready()
    t[0] += 1.5                              # 조각이 끊김: 지금 흐르지 않으면 아님
    assert not dds.speaker_ready()
    def broken(nic):
        raise OSError('no sdk')
    nohub = Go2Dds(open_dds=broken, decoder=FakeDecoder)
    assert not nohub.speaker_ready()           # 스피커 손님이 없으면 끝내 아님


def test_speaker_ready_restarts_after_a_mic_gap_even_without_an_empty_queue():
    """Codex 12:39 반려 2: 0 s 에 조각 하나, 소비 루프가 비기 전 11 s 에 새 조각 -> 그 자리에서 준비로 보면 안 된다."""
    from foothold_agent.voice.go2_dds import SPEAKER_SETTLE_S
    t = [0.0]
    dds, box, _ = make(now=lambda: t[0])
    box['cb'](b'\0' * 1600)
    t[0] = 11.0
    box['cb'](b'\0' * 1600)
    assert not dds.speaker_ready()           # 공백 뒤 다시 센다
    while t[0] < 11.0 + SPEAKER_SETTLE_S:
        t[0] = round(t[0] + 0.5, 6)
        box['cb'](b'\0' * 1600)
    assert dds.speaker_ready()


def test_no_sdk_falls_back_to_app_sound():
    seen = []

    def broken(nic):
        raise ImportError('unitree_sdk2py')
    dds = Go2Dds(report=lambda s, c: seen.append((s, c)), open_dds=broken, decoder=FakeDecoder)
    assert list(dds.chunks()) == [] and seen == [('app', 'unreachable')]
    dds.play(pcm_of(0.1))  # 스피커 없음: 조용히 아무것도 안 함


def test_speaker_ticks_continue_after_mic_silence_without_pcm():
    t = [0.0]
    dds, _, seen = make(now=lambda: t[0], silence_s=1.0)
    gen = dds.chunks()
    try:
        assert next(gen) is sound.CUE_TICK
        t[0] = 2.0
        assert next(gen) == b'' and seen == [('app', 'lost')]
        assert next(gen) is sound.CUE_TICK
    finally:
        dds.close()


def test_play_keeps_mic_audio_and_runner_flushes_only_its_own_reply():
    # Codex 6 차 P2: 명령 스레드의 대답 뒤에는 쌓인 마이크 소리 (정지 말일 수 있음) 를 비우지 않는다.
    dds, box, _ = make()
    dds.hub.sleep = lambda s: box['cb'](b'\0' * 3200)  # 대답 동안 마이크로 들어온 것
    dds.play(pcm_of(0.2))
    assert not dds.q.empty()
    dds.flush()
    assert dds.q.empty() and dds.backlog_s() == 0


def test_speaker_failure_reports_app_and_mic_does_not_restore_it():
    dds, box, seen = make()
    box['cb'](b'\0' * 1600)
    gen = dds.chunks()
    next(gen)
    dds.hub.client.codes[4001] = 3203
    with pytest.raises(ConnectionError):
        dds.play(pcm_of(0.2))
    for _ in range(3):
        box['cb'](b'\0' * 3200)
    next(gen)
    assert seen == [('go2', None), ('app', 'speaker_error')]
    dds.hub.client.codes[4001] = 0
    dds.play(pcm_of(0.2))
    dds.close()
    assert seen[-1] == ('go2', None)


def test_mic_gap_yields_a_break_marker():
    t = [0.0]
    dds, box, seen = make(now=lambda: t[0], silence_s=1.0)
    box['cb'](b'\0' * 1600)
    gen = dds.chunks()
    next(gen)
    t[0] = 5.0
    assert next(gen) == b'' and seen[-1] == ('app', 'lost')
    dds.close()


def test_make_io_default_is_body_dds_and_webrtc_is_opt_in(monkeypatch):
    made = []
    monkeypatch.setattr(go2_dds, 'sdk_open', lambda nic: (_ for _ in ()).throw(ImportError('x')))
    io_ = runner.make_io({}, report=lambda s, c: made.append((s, c)))
    assert isinstance(io_, Go2Dds)
    with pytest.raises(ValueError):
        runner.make_io({'FOOTHOLD_VOICE_IO': 'nope'})


@pytest.mark.skipif(not ctypes.util.find_library('opus'), reason='libopus 없음')
def test_real_opus_packet_decodes_to_16k_mono():
    lib = ctypes.CDLL(ctypes.util.find_library('opus'))
    lib.opus_encoder_create.restype = ctypes.c_void_p
    lib.opus_encoder_create.argtypes = [ctypes.c_int32, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
    lib.opus_encode.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int16), ctypes.c_int, ctypes.c_char_p, ctypes.c_int32]
    err = ctypes.c_int()
    enc = lib.opus_encoder_create(48000, 2, 2049, ctypes.byref(err))  # OPUS_APPLICATION_AUDIO
    frame = (ctypes.c_int16 * 1920)(*[int(8000 * math.sin(2 * math.pi * 440 * (i // 2) / 48000)) for i in range(1920)])
    out = ctypes.create_string_buffer(400)
    dec = go2_dds.Opus()
    pcm = b''
    for _ in range(5):  # 첫 조각은 앞 지연이 있어 몇 개 이어서
        n = lib.opus_encode(enc, frame, 960, out, 400)
        assert n > 0
        pcm = dec.decode(out.raw[:n])
    a = array('h', pcm)
    assert len(a) == 320 and max(abs(x) for x in a) > 2000  # 20 ms · 16 kHz · 소리 있음


def noisy_speech(seed=1):
    """11/29 본체 마이크 녹음과 같은 크기 비율: 늘 나는 소음 RMS ~360, 말 RMS ~700 (+6 dB) 두 번."""
    import random
    rnd = random.Random(seed)
    out = array('h')
    plan = [(3.0, False), (1.4, True), (1.5, False), (1.4, True), (3.0, False)]
    for sec, speech in plan:
        for i in range(int(sec * sound.RATE)):
            v = rnd.gauss(0, 360)
            if speech:
                v += 850 * math.sin(2 * math.pi * 220 * i / sound.RATE) * (0.6 + 0.4 * math.sin(2 * math.pi * 4 * i / sound.RATE))
            out.append(max(-32768, min(32767, int(v))))
    return out.tobytes()


def segments(opts, pcm):
    from foothold_agent.voice.wake import Segmenter
    seg, out = Segmenter(**opts), []
    for i in range(0, len(pcm), sound.CHUNK * 2):
        out += seg.feed(pcm[i:i + sound.CHUNK * 2])
    return out


def test_default_segmenter_misses_quiet_body_mic_speech():
    assert segments({}, noisy_speech()) == []  # 11/29 실기와 같음 (바닥 + 12 dB 기준)


def test_body_mic_segmenter_finds_both_utterances():
    utts = segments(Go2Dds.segmenter_opts, noisy_speech())
    assert len(utts) == 2 and all(1.2 <= len(u) / (2 * sound.RATE) <= 2.4 for u in utts)


def test_normalize_boosts_quiet_speech_but_caps_gain():
    quiet_pcm = pcm_of(0.5, amp=1000)
    a = array('h', sound.normalize(quiet_pcm))
    assert 15000 < max(abs(x) for x in a) <= 16500
    silent = array('h', sound.normalize(pcm_of(0.5, amp=20)))
    assert max(abs(x) for x in silent) <= 20 * 20 + 1  # 거의 무음은 20 배까지만
    loud = pcm_of(0.5, amp=20000)
    assert sound.normalize(loud) == loud  # 이미 큰 소리는 그대로


def test_full_queue_keeps_fresh_audio_and_marks_the_gap():
    # Codex 7 차 P1: 가득 차면 오래된 소리를 버리고 새 소리 (정지 말일 수 있음) 를 살린다. 버린 자리는 MIC_DROP 으로
    # (소리 길 끊김 b'' 와 달리 깨운 창은 닫지 않음 · wake-1203).
    dds, box, _ = make()
    dds.q = __import__('queue').Queue(maxsize=3)
    for i in range(5):
        box['cb'](bytes([i + 1]) * 1600)
    gen = dds.chunks()
    assert next(gen) is sound.MIC_DROP
    got = next(gen)
    dds.close()
    assert got[:1] == bytes([3])  # 1 · 2 는 버리고 3 부터


def test_boundary_marker_comes_after_queued_audio():
    dds, box, _ = make()
    box['cb'](b'\1' * 1600)
    dds.boundary()
    box['cb'](b'\2' * 1600)
    gen = dds.chunks()
    first, second, third = next(gen), next(gen), next(gen)
    dds.close()
    assert first[:1] == b'\1' and second is None and third[:1] == b'\2'


def test_pin_binds_only_the_calling_thread():
    import os
    from foothold_agent.voice.runner import pin
    if not hasattr(os, 'sched_getaffinity'):
        pytest.skip('리눅스만')
    before, box = os.sched_getaffinity(0), {}
    one = sorted(before)[0]

    def work():
        pin(str(one), '5')
        tid = threading.get_native_id()
        box['aff'], box['nice'] = os.sched_getaffinity(tid), os.getpriority(os.PRIO_PROCESS, tid)
    t = threading.Thread(target=work)
    t.start()
    t.join()
    assert box['aff'] == {one} and box['nice'] >= 5 and os.sched_getaffinity(0) == before


class CutOnFirstUpload(FlakyClient):
    """ENTER 한 번 3104 · 두 번째 시도의 첫 블록 RPC 도중 interrupt (Codex 18:27 재현)."""
    def __init__(self, hub_box):
        super().__init__(1)
        self.hub_box = hub_box

    def _Call(self, api, parameter):
        code = super()._Call(api, parameter)
        if api == 4003 and self.left == 0:
            self.hub_box[0].interrupt()
        return code


def test_hub_interrupt_during_retry_upload_sends_no_more_blocks(caplog):
    # 옛 판: 그 RPC 가 돌아온 뒤에도 4003 을 마저 보내고 「voice play ok tries=2」. 새 판: 다음 블록 없이 EXIT, 실패
    box = [None]
    client = CutOnFirstUpload(box)
    hub = box[0] = Hub(client, sleep=lambda s: None)
    pcm = pcm_of(3.0)  # 블록 여럿
    assert len(base64.b64encode(sound.to_wav(pcm))) > 2 * B64_BLOCK
    with caplog.at_level('WARNING', logger='foothold.voice'), pytest.raises(ConnectionError):
        hub.play(pcm)
    assert [a for a, _ in client.sent] == [4001, 4001, 4003, 4002]
    assert 'voice play ok' not in caplog.text and 'voice play cut tries=2' in caplog.text


def test_hub_cut_during_the_sound_is_not_ok():
    # 소리 기다림이 interrupt 로 끊기면 다 낸 것이 아니다 (EXIT 는 보냄)
    client = FakeClient()
    hub = Hub(client)
    hub.cut.wait = lambda timeout=None: True
    with pytest.raises(ConnectionError):
        hub.play(pcm_of(0.5))
    assert [a for a, _ in client.sent][-1] == 4002


def test_speaker_keeps_a_stop_in_front_of_an_urgent_line():
    # 줄에 선 사람 STOP 말을 뒤에 온 urgent 말 (일어섬) 이 버리지 않고, 내는 중인 STOP 을 끊지 않는다
    started, release, order, cuts = threading.Event(), threading.Event(), [], []
    def play(pcm):
        order.append(pcm)
        if pcm == b'first':
            started.set()
            release.wait(2)
    done = {}
    sp = runner.Speaker(play, lambda w, ok: None, interrupt=lambda: cuts.append(1))
    sp.put(b'first', False, None)
    assert started.wait(2)
    sp.put(b'stop', False, lambda ok: done.setdefault('stop', ok), urgent=True, keep=True)
    cuts.clear()
    sp.put(b'stand', False, lambda ok: done.setdefault('stand', ok), urgent=True)
    release.set()
    for _ in range(200):
        if 'stand' in done:
            break
        threading.Event().wait(0.01)
    assert order == [b'first', b'stop', b'stand'] and done == {'stop': True, 'stand': True}
    # 내는 중인 소리가 STOP 이면 urgent 말이 끊지 않는다
    started2, release2 = threading.Event(), threading.Event()
    def play2(pcm):
        started2.set()
        release2.wait(2)
    cuts2 = []
    sp2 = runner.Speaker(play2, lambda w, ok: None, interrupt=lambda: cuts2.append(1))
    sp2.put(b'stop', False, None, urgent=True, keep=True)
    assert started2.wait(2)
    cuts2.clear()
    sp2.put(b'stand', False, None, urgent=True)
    release2.set()
    assert cuts2 == []


def test_idle_speaker_never_cuts_the_new_stop_itself():
    # Codex 19:06 P1: 쉬던 실이 새 STOP 을 집은 뒤 put 의 늦은 interrupt 가 그 STOP 을 끊음. 쉴 때는 끊을 앞 소리가 없다
    cuts, played, done = [], [], {}
    sp = runner.Speaker(lambda pcm: played.append(pcm), lambda w, ok: None, interrupt=lambda: cuts.append(1))
    sp.put(b'stop', False, lambda ok: done.setdefault('stop', ok), urgent=True, keep=True)
    for _ in range(200):
        if 'stop' in done:
            break
        threading.Event().wait(0.01)
    assert cuts == [] and done == {'stop': True}
    # 앞 소리 (STOP 아님) 를 내는 중이면 그것만 한 번 끊는다
    started, release = threading.Event(), threading.Event()
    def play(pcm):
        if pcm == b'chat':
            started.set(); release.wait(2)
    sp2 = runner.Speaker(play, lambda w, ok: None, interrupt=lambda: (cuts.append(2), release.set()))
    sp2.put(b'chat', False, None)
    assert started.wait(2)
    sp2.put(b'stop', False, None, urgent=True, keep=True)
    assert cuts == [2]


def test_backlog_counts_the_audio_in_the_queue_not_chunks():
    # 12/03 Go2 X: 가득 찬 줄 (Opus 20 ms × 500) 을 「backlog_s=50.0」 으로 적었다. 실제 소리 길이는 10 s.
    dds, _, _ = make()
    for _ in range(499):
        dds._put(b'\0' * 640)   # 320 표본 = 20 ms
    dds._put(None)              # 경계 표시는 소리가 아님 (줄은 이제 가득: 500)
    assert dds.q.full() and dds.backlog_s() == pytest.approx(9.98)
    dds.flush()
    assert dds.backlog_s() == 0


def test_hub_enter_uses_a_short_timeout_then_restores_the_call_timeout():
    # 12/04 00:27 실기: ENTER 가 RPC 한도 (5 s) 를 다 기다려 3104 로 「네」 가 약 10 s 늦음. ENTER 만 짧게, 올리기는 원래 한도
    seen = []

    class TimedClient(FakeClient):
        timeout = go2_dds.CALL_TIMEOUT_S

        def SetTimeout(self, value):
            self.timeout = value

        def _Call(self, api, parameter):
            seen.append((api, self.timeout))
            return super()._Call(api, parameter)
    client = TimedClient()
    Hub(client, sleep=lambda s: None, enter_timeout_s=1.5).play(pcm_of(0.2))
    names = {api: t for api, t in seen}
    enter = [t for api, t in seen if api == go2_dds.ENTER]
    assert enter == [1.5] and client.timeout == go2_dds.CALL_TIMEOUT_S
    assert all(t == go2_dds.CALL_TIMEOUT_S for api, t in seen if api != go2_dds.ENTER), names


WAKE_WAV = __import__('pathlib').Path(__file__).resolve().parents[1] / 'voice-replies'


def wake_pcm():
    pcm = sound.Replies(str(WAKE_WAV)).pcm('wake', chime=False)
    assert pcm is not None and len(base64.b64encode(sound.to_wav(pcm))) > 4 * B64_BLOCK   # 실제 묶음 wake.wav 는 5 블록
    return pcm


@pytest.mark.parametrize('block', [1, 3, 5])
@pytest.mark.parametrize('applied', [False, True])
def test_first_wake_with_upload_3104_never_plays_twice_and_answers_in_the_app(block, applied):
    # Codex 12/04 01:06 · 01:19 재현: 실제 wake.wav 를 Speaker → Go2Dds → Hub 로, UPLOAD 1 · 3 · 5 번째 블록에서 3104
    # (못 받음 · 받고 응답만 잃음). 마이크 판정 없이: 다시 올리지 않고 (완성 WAV 0 또는 1, 두 번은 없음), 명령 창 6 s 를 열고,
    # 본체 재생이 확실하지 않으니 앱에 voice.reply wake 한 번
    r, dds, client, frames = wake_rig(LostReply(lose=block, applied=applied))
    assert play_wake(r, dds, wake_pcm()) is False
    assert [a for a, _ in client.sent].count(4001) == 1
    assert client.complete == (1 if applied and block == 5 else 0)
    assert r.flow.until == 50.0 + r.flow.listen_s
    assert frames == [{'t': 'voice.reply', 'cue': 'wake'}]


@pytest.mark.parametrize('loud', [0, 1999, 2000, 12385])
def test_first_wake_ignores_robot_mic_loudness(loud):
    # Codex 01:19 반례: 마이크 RMS 1999 면 두 번, 바깥 소리 RMS 2000 이면 대답이 빠졌다. 마이크 소리와 상관없이 같은 결과
    r, dds, client, frames = wake_rig(LostReply(lose=5, applied=True), loud=loud)
    assert play_wake(r, dds, wake_pcm()) is False
    assert client.complete == 1 and frames == [{'t': 'voice.reply', 'cue': 'wake'}]
    r, dds, client, frames = wake_rig(LostReply(lose=1, applied=False), loud=loud)
    assert play_wake(r, dds, wake_pcm()) is False
    assert client.complete == 0 and frames == [{'t': 'voice.reply', 'cue': 'wake'}]


def test_first_wake_enter_3104_is_resent_once_with_a_short_timeout():
    # 올리기 전 (ENTER) 3104 만 한 번 다시, RPC 한도 2 s. 되면 본체가 냈으니 앱 대답 없음. 두 번째도 3104 면 앱으로
    class Enter(FakeClient):
        def __init__(self, n):
            super().__init__()
            self.left, self.timeout, self.uploads = n, go2_dds.CALL_TIMEOUT_S, []

        def SetTimeout(self, value):
            self.timeout = value

        def _Call(self, api, parameter):
            self.sent.append((api, json.loads(parameter)))
            if api == 4001 and self.left:
                self.left -= 1
                return 3104, ''
            if api == 4003:
                self.uploads.append(self.timeout)
            return 0, ''
    r, dds, client, frames = wake_rig(Enter(1))
    assert play_wake(r, dds, wake_pcm()) is True
    assert [a for a, _ in client.sent].count(4001) == 2 and set(client.uploads) == {go2_dds.RESEND_TIMEOUT_S}
    assert client.timeout == go2_dds.CALL_TIMEOUT_S and frames == [] and r.flow.until == 50.0 + r.flow.listen_s
    r, dds, client, frames = wake_rig(Enter(2))
    assert play_wake(r, dds, wake_pcm()) is False
    assert [a for a, _ in client.sent] == [4001, 4001] and frames == [{'t': 'voice.reply', 'cue': 'wake'}]
    assert r.flow.until == 50.0 + r.flow.listen_s


def test_stopped_wake_does_not_open_the_window_or_answer_in_the_app():
    # 「네」 도중 정지가 창을 닫았으면 (until=None) 늦은 실패 콜백도 창을 열지 않고 앱에 대답하지 않는다
    r, dds, client, frames = wake_rig(LostReply(lose=1, applied=False))
    r.flow.until = None
    assert play_wake(r, dds, wake_pcm()) is False
    assert r.flow.until is None and frames == []


def test_session_actor_reply_sends_the_voice_reply_frame():
    from types import SimpleNamespace
    from foothold_agent.voice.actor import SessionActor
    sent = []
    actor = object.__new__(SessionActor)
    actor.client = SimpleNamespace(_emit=lambda effects: sent.extend(effects.messages))
    events = []
    actor._event = lambda code, **data: events.append((code, data['outcome'], data['reason']))
    actor.reply('wake')
    assert sent == [{'t': 'voice.reply', 'cue': 'wake'}]
    # 운영 · 옛 서버 (본체 모드에서 voice.reply 를 버림) 에서도 화면 사건 글로 (Codex 02:00 반려 4)
    assert events == [('VOICE_COMMAND', 'app_reply', '네, 말씀하세요. (본체 스피커가 받지 않아 앱으로)')]


def wake_rig(client, loud=0):
    import asyncio
    from foothold_agent.voice.wake import Flow
    box = {}

    def open_dds(nic):
        def subscribe(cb):
            box['cb'] = cb
            return object()
        return client, subscribe
    dds = Go2Dds(open_dds=open_dds, decoder=lambda: type('D', (), {'decode': lambda self, p: bytes(p)})())
    dds.hub.sleep = lambda s: None
    if loud:   # 본체 마이크에 그 크기 (RMS) 의 소리가 계속 옴: 결과가 바뀌면 안 된다
        call = client._Call

        def noisy(api, parameter):
            box['cb'](array('h', [loud] * 320).tobytes())
            return call(api, parameter)
        client._Call = noisy
    frames = []
    loop = asyncio.new_event_loop()
    threading.Thread(target=loop.run_forever, daemon=True).start()
    r = object.__new__(runner.Runner)
    r.flow, r.now, r.lock, r.loop, r.app_replies = Flow(lambda u: '', ['풋홀드'], now=lambda: 50.0), lambda: 50.0, threading.RLock(), loop, []
    r.actor = type('A', (), {'reply': lambda self, cue: frames.append({'t': 'voice.reply', 'cue': cue})})()
    r.flow.until = float('inf')
    r._loop_for_test = loop
    return r, dds, client, frames


def play_wake(r, dds, pcm):
    result, done = [], threading.Event()

    def wake_done(ok):
        r._wake_done(ok)
        result.append(ok)
        done.set()
    speaker = runner.Speaker(dds.play, lambda worker, ok: None)
    speaker.put(pcm, False, wake_done)
    assert done.wait(10)
    speaker.close()
    flushed = threading.Event()
    r._loop_for_test.call_soon_threadsafe(flushed.set)
    assert flushed.wait(2)
    r._loop_for_test.call_soon_threadsafe(r._loop_for_test.stop)
    dds.close()
    return result[0]
