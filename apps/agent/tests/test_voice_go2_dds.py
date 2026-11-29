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


def test_hub_upload_failure_still_exits_megaphone():
    client = FakeClient({4003: 3104})
    with pytest.raises(ConnectionError):
        Hub(client, sleep=lambda s: None).play(pcm_of(0.5))
    assert [a for a, _ in client.sent] == [4001, 4003, 4002]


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


def test_no_sdk_falls_back_to_app_sound():
    seen = []

    def broken(nic):
        raise ImportError('unitree_sdk2py')
    dds = Go2Dds(report=lambda s, c: seen.append((s, c)), open_dds=broken, decoder=FakeDecoder)
    assert list(dds.chunks()) == [] and seen == [('app', 'unreachable')]
    dds.play(pcm_of(0.1))  # 스피커 없음: 조용히 아무것도 안 함


def test_play_keeps_mic_audio():
    # Codex 6 차 P2: 대답 뒤에도 쌓인 마이크 소리 (정지 말일 수 있음) 를 비우지 않는다.
    dds, box, _ = make()
    dds.hub.sleep = lambda s: box['cb'](b'\0' * 3200)  # 대답 동안 마이크로 들어온 것
    dds.play(pcm_of(0.2))
    assert not dds.q.empty()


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
    io_ = runner.make_io({'FOOTHOLD_VOICE_IO': 'go2'}, report=lambda s, c: made.append((s, c)))  # 적어 둔 go2 는 DDS (설정 없으면 WebRTC 로 물러남 · Codex 34 차 P2)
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
    # Codex 7 차 P1: 가득 차면 오래된 소리를 버리고 새 소리 (정지 말일 수 있음) 를 살린다. 버린 자리는 b'' 로.
    dds, box, _ = make()
    dds.q = __import__('queue').Queue(maxsize=3)
    for i in range(5):
        box['cb'](bytes([i + 1]) * 1600)
    gen = dds.chunks()
    assert next(gen) == b''
    got = next(gen)
    dds.close()
    assert got[:1] == bytes([3])  # 1 · 2 는 버리고 3 부터


def test_each_chunk_carries_the_marks_it_was_captured_under():
    # Codex 5 ~ 10 차 P1: 큐에 쌓인 소리는 받은 순간의 세대를 지닌다 (나중에 바뀐 세대로 움직이지 않게).
    dds, box, _ = make()
    gen_box = {'m': 'a'}
    dds.mark_fn = lambda: gen_box['m']
    box['cb'](b'\1' * 800)
    box['cb'](b'\1' * 800)
    box['cb'](b'\2' * 800)
    gen_box['m'] = 'b'
    box['cb'](b'\2' * 800)
    box['cb'](b'\3' * 1600)
    gen = dds.chunks()
    got = []
    for _ in range(3):
        c = next(gen)
        got.append((c[:1], dds.last_marks))
    dds.close()
    assert got == [(b'\1', {'a'}), (b'\2', {'a', 'b'}), (b'\3', {'b'})]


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


def test_gap_is_seen_from_arrival_times_even_when_queued():
    # Codex 11 차 P2: 받아쓰기로 소비가 밀려 끊김 앞뒤가 모두 큐에 있어도, 받은 시각 사이가 끊김이면 b'' 를 준다.
    t = [0.0]
    dds, box, _ = make(now=lambda: t[0])
    box['cb'](b'\1' * 1600)
    t[0] = 10.0  # 마이크가 끊겼다 이어짐
    box['cb'](b'\2' * 1600)
    gen = dds.chunks()
    out = [next(gen), next(gen), next(gen)]
    dds.close()
    assert out[0][:1] == b'\1' and out[1] == b'' and out[2][:1] == b'\2'


def test_hub_exit_refused_is_a_speaker_error():
    # Codex 12 차 P2: 올리기는 됐어도 나오기 (4002) 를 본체가 받지 않으면 스피커 이상으로 알린다.
    client = FakeClient({4002: 3104})
    with pytest.raises(ConnectionError):
        Hub(client, sleep=lambda s: None).play(pcm_of(0.2))
    dds, box, seen = make()
    dds.hub.client.codes[4002] = 3104
    dds.hub.sleep = lambda s: None
    with pytest.raises(ConnectionError):
        dds.play(pcm_of(0.2))
    assert seen[-1] == ('app', 'speaker_error')


def test_speaker_recovery_does_not_hide_a_lost_mic():
    # Codex 13 차 P3: 마이크 · 스피커를 따로 본다. 스피커가 나아도 마이크가 끊겼으면 lost, 마이크가 와도 스피커가 탈이면 speaker_error.
    t = [0.0]
    dds, box, seen = make(now=lambda: t[0], silence_s=1.0)
    dds.hub.sleep = lambda s: None
    box['cb'](b'\0' * 1600)
    gen = dds.chunks()
    next(gen)
    dds.hub.client.codes[4001] = 3203
    with pytest.raises(ConnectionError):
        dds.play(pcm_of(0.1))
    box['cb'](b'\0' * 1600)
    next(gen)  # 마이크가 와도
    assert seen[-1] == ('app', 'speaker_error')
    t[0] = 5.0
    assert next(gen) == b''  # 마이크 끊김
    dds.hub.client.codes[4001] = 0
    dds.play(pcm_of(0.1))  # 스피커가 나아도
    dds.close()
    assert seen[-1] == ('app', 'lost')


def test_runner_close_unblocks_a_silent_dds_reader():
    # Codex 18 차 P2: 마이크가 끊겨 조각이 오지 않아도 Runner.close() 로 읽는 스레드가 끝나고 정리된다.
    t = [0.0]
    dds, box, _ = make(now=lambda: t[0], silence_s=1.0)
    box['cb'](b'\0' * 1600)
    gen = dds.chunks()
    next(gen)
    t[0] = 5.0
    assert next(gen) == b''  # 끊김
    r = runner.Runner.__new__(runner.Runner)
    r.io, r.closed = dds, False
    done = threading.Event()

    def read():
        for _ in gen:
            pass
        done.set()
    threading.Thread(target=read, daemon=True).start()
    r.close()
    assert done.wait(2)


def test_sequence_gap_is_reported_even_if_the_drop_flag_was_missed():
    # Codex 20 차 P2: 넘쳐 버린 소리를 알리는 표시보다 다음 조각을 먼저 꺼내도, 순번이 빠졌으면 b'' 를 먼저 준다.
    dds, box, _ = make()
    box['cb'](b'\1' * 1600)
    dds.seq += 5  # 사이 조각이 버려짐
    box['cb'](b'\2' * 1600)
    gen = dds.chunks()
    out = [next(gen), next(gen), next(gen)]
    dds.close()
    assert out[0][:1] == b'\1' and out[1] == b'' and out[2][:1] == b'\2'


def test_undecodable_packet_leaves_a_sequence_gap():
    # Codex 23 차 P2: 풀지 못한 Opus 조각도 순번을 먹어서, 그 앞뒤를 한 말로 잇지 않는다.
    class Flaky(FakeDecoder):
        def decode(self, packet):
            if packet[:1] == b'\x09':
                raise ValueError('bad opus')
            return super().decode(packet)
    dds, box, _ = make()
    dds.decoder = Flaky()
    box['cb'](b'\1' * 1600)
    box['cb'](b'\x09' * 1600)
    box['cb'](b'\2' * 1600)
    gen = dds.chunks()
    out = [next(gen), next(gen), next(gen)]
    dds.close()
    assert out[0][:1] == b'\1' and out[1] == b'' and out[2][:1] == b'\2'
