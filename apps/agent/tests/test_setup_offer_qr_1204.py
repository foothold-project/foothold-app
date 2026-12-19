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
    assert _qr_diag(0, 5, 0, 0, 0, None, None)[1] == 'camera-retry'
    line, cue = _qr_diag(3, 0, 0, 0, 3, (640, 480), 120.0)
    assert 'FOOTHOLD QR 이 아님' in line and cue == 'qr-other'
    assert _qr_diag(3, 0, 0, 3, 0, (640, 480), 120.0)[1] == 'qr-none'
    assert _qr_diag(3, 0, 0, 0, 0, (640, 480), 120.0, seen=3)[1] == 'qr-unread'
    assert _qr_diag(3, 0, 0, 0, 0, (640, 480), 120.0, seen=3, small=True)[1] == 'qr-closer'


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


def test_synthetic_phone_frames_detection_and_cues(tmp_path):
    """1920x1080 합성 폰 프레임 (QR 변 = 높이의 17~25 %, 기울기 · 원근 · 모아레 · 밝기 · 흐림 · JPEG). 앞 판 검출기 (원본에
    두 검출기) 보다 많이 읽고, 못 읽은 장면은 말 이름을 내며 마지막 프레임을 디버그 그림으로 남긴다."""
    import cv2
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from qr_synth import make
    from foothold_agent.setup.pairing import decode_qr_frame, _qr_variants

    frames = make(16, seed=3, frac=(.17, .25))
    dets = [cv2.QRCodeDetectorAruco(), cv2.QRCodeDetector()]
    import numpy as np
    old = new = 0
    for text, data in frames:
        g = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_GRAYSCALE)
        old += any(d.detectAndDecode(g)[0] == text for d in dets)
        new += any(decode_qr_frame(g, step, dets, cv2, _qr_variants(cv2))[0] == text for step in range(4))
    assert new > old and new >= len(frames) * .6

    blank = cv2.imencode('.jpg', np.full((1080, 1920, 3), 110, np.uint8))[1].tobytes()
    cues, lines, ticks = [], [], iter(range(0, 10_000, 20))
    debug = tmp_path/'qr-debug.jpg'
    assert read_offer_qr_from_front_camera(frame_source=lambda **_: blank, timeout=.6, report=lines.append,
                                           cue=cues.append, debug_path=str(debug), clock=lambda: next(ticks)) is None
    assert 'qr-none' in cues and debug.read_bytes() == blank


def test_position_hints_from_quad_and_screen_box():
    import cv2
    import numpy as np
    from foothold_agent.setup.pairing import qr_hint

    img = np.full((1080, 1920), 100, np.uint8)
    q = lambda x0, y0, s: np.float32([[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s]])
    assert qr_hint(img, None, cv2) == 'qr-none'
    assert qr_hint(img, q(910, 490, 100), cv2) == 'qr-closer'
    assert qr_hint(img, q(660, 240, 700), cv2) == 'qr-farther'
    assert qr_hint(img, q(800, 60, 300), cv2) == 'qr-down'      # 그림 위쪽
    assert qr_hint(img, q(800, 700, 300), cv2) == 'qr-up'
    assert qr_hint(img, q(100, 400, 300), cv2) == 'qr-left'     # 그림 왼쪽 = 사람 쪽 오른쪽 → 왼쪽으로
    assert qr_hint(img, q(1500, 400, 300), cv2) == 'qr-right'
    assert qr_hint(img, q(810, 390, 300), cv2) == 'qr-blur'     # 가운데 · 알맞은 크기인데 못 읽음
    # 꼭짓점 없이도 밝은 폰 화면 네모로 위치를 잡는다
    cv2.rectangle(img, (150, 380), (450, 700), 240, -1)
    assert qr_hint(img, None, cv2) == 'qr-left'
