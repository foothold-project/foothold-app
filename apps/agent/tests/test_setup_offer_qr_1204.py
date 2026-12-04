"""12/04 18:45 팀장 (조선대 Go2 EDU): 폰 등록 QR `foothold-offer:<code>` 도 앞 카메라로 읽어 바로 claim 하고,
못 읽는 까닭을 한 줄로 남기고, 묶음 launch.py 가 등록 말을 켠다. 가짜 프레임 · 가짜 서버 · 가짜 스피커만."""
import pytest

from foothold_agent.setup.pairing import (OFFER_PREFIX, WifiSwitchFailed, _qr_diag, read_offer_qr_from_front_camera,
                                          setup_with_qr)
from test_setup_wifi_qr import CODE, Fake, FakeServer, qr_png

OFFER = OFFER_PREFIX + CODE
SERVER = 'https://app.example.invalid'


def run_offer(server, text=OFFER, credentials=None, origin=SERVER):
    said = []
    fake = Fake()
    result = setup_with_qr(lambda: text, serial='2234-5678', runner=fake.run, online_for=lambda o: fake.online,
                           clock=fake.clock, pairing_factory=server.factory, credentials=credentials, server=origin,
                           say=said.append)
    return result, said, fake


def test_offer_qr_claims_without_moving_wifi():
    server = FakeServer()
    pairing, said, fake = run_offer(server)
    assert server.server == SERVER and fake.calls == []  # Wi-Fi 손대지 않음
    assert server.posts == [('/api/v1/pairing/offer/claim', {'code': CODE, 'robot_serial': '2234-5678'})]
    assert pairing._secret == 's' * 43 and getattr(pairing, 'wifi_undo', None) is None
    assert said == ['qr-seen']


@pytest.mark.parametrize('claim,reason', [('gone', 'QR_EXPIRED'), ('down', 'SERVER_UNREACHABLE')])
def test_offer_qr_refused_keeps_waiting(claim, reason):
    server = FakeServer(claim)
    with pytest.raises(WifiSwitchFailed) as error:
        run_offer(server)
    assert error.value.reason == reason and error.value.returned  # --wait-qr 가 다시 기다림


def test_offer_qr_without_server_or_with_bad_code_refused():
    with pytest.raises(WifiSwitchFailed) as error:
        run_offer(FakeServer(), origin=None)
    assert error.value.reason == 'QR_INVALID'
    server = FakeServer()
    with pytest.raises(WifiSwitchFailed):
        run_offer(server, text=OFFER_PREFIX + 'short')
    assert server.posts == []


def test_camera_reads_offer_qr_and_reports_why_not(tmp_path):
    import cv2
    import numpy as np

    dark = tmp_path/'dark.png'
    cv2.imwrite(str(dark), np.full((240, 320, 3), 10, dtype=np.uint8))
    offer = qr_png(tmp_path/'offer.png', OFFER).read_bytes()
    lines, ticks = [], iter(range(0, 10_000, 20))
    frames = iter([None, dark.read_bytes(), dark.read_bytes(), offer])
    got = read_offer_qr_from_front_camera(frame_source=lambda **_: next(frames), timeout=2, report=lines.append,
                                          clock=lambda: next(ticks))
    assert got == OFFER
    assert '프레임 없음' in lines[0] and any('어두움' in line for line in lines) and CODE not in ''.join(lines)


def test_diag_lines():
    assert '프레임 없음' in _qr_diag(0, 5, 0, 0, 0, None, None)
    assert 'FOOTHOLD QR 이 아님' in _qr_diag(3, 0, 0, 0, 3, (640, 480), 120.0)
    assert '찾지 못함' in _qr_diag(3, 0, 0, 3, 0, (640, 480), 120.0)


def test_camera_source_error_is_reported_not_fatal(tmp_path):
    offer = qr_png(tmp_path/'offer.png', OFFER).read_bytes()
    calls, lines, ticks = [], [], iter(range(0, 10_000, 20))

    def frame(**_):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError('sdk detail must not leak')
        return offer
    assert read_offer_qr_from_front_camera(frame_source=frame, timeout=3, report=lines.append,
                                           clock=lambda: next(ticks)) == OFFER
    assert all('sdk detail' not in line for line in lines)


def test_setup_voice_on_by_bundle_flag(tmp_path):
    from foothold_agent.voice import runner

    played = []

    class Speaker:
        def play(self, pcm):
            played.append(len(pcm))
    env = {'FOOTHOLD_SETUP_VOICE': '1', 'FOOTHOLD_VOICE_REPLIES': str(tmp_path)}
    import wave
    for name in ('qr-wait', 'qr-read', 'registered'):
        with wave.open(str(tmp_path/f'{name}.wav'), 'wb') as f:
            f.setnchannels(1); f.setsampwidth(2); f.setframerate(16000); f.writeframes(b'\x01\x00' * 1600)
    for cue in ('qr-show', 'qr-seen', 'registered'):
        runner.announce_setup(env, cue, speaker_factory=lambda e: Speaker()).join(2)
    assert len(played) == 3
    assert runner.announce_setup({}, 'qr-show', speaker_factory=lambda e: Speaker()) is None  # 꺼짐 그대로


def test_bundle_launcher_turns_setup_voice_on():
    from pathlib import Path
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'installer'))
    import install_jetson_bundle as bundle
    assert "setdefault('FOOTHOLD_SETUP_VOICE', '1')" in bundle.LAUNCHER
    assert "bundle/apps/agent/voice-replies" in bundle.LAUNCHER
    compile(bundle.LAUNCHER, 'launch.py', 'exec')


def test_front_camera_recreates_client_after_failures(monkeypatch):
    import sys
    import threading
    import time
    from types import SimpleNamespace
    from foothold_agent.setup import pairing

    made = []

    class FakeCamera:
        def __init__(self):
            made.append(self)

        def Init(self):
            pass

        def SetTimeout(self, timeout):
            pass

        def GetImageSample(self):
            return 3102, None  # RPC_ERR_CLIENT_SEND: videohub 받는 쪽 안 보임
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.go2.video.video_client', SimpleNamespace(VideoClient=FakeCamera))
    monkeypatch.setattr(pairing, 'VIDEO_RECREATE_S', 0.05)
    subscriptions = SimpleNamespace(video_client=None, video_lock=threading.Lock())
    assert pairing.front_camera_frame(subscriptions, timeout=.2) is None
    time.sleep(.06)
    assert pairing.front_camera_frame(subscriptions, timeout=.2) is None  # 다시 만들 차례: 손님을 버림
    assert subscriptions.video_client is None
    assert pairing.front_camera_frame(subscriptions, timeout=.2) is None
    assert len(made) == 2
