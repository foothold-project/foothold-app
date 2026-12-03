"""폰 화면 설치 QR 을 Go2 앞 카메라 프레임처럼 넣어 read_offer_qr_from_front_camera 가 푸는지 (기울기 · 거리 · 밝기).

fixtures/web_setup_qr.png 는 web 의 setupQr · qrGraphic (apps/web/src/screens/u2/wifi-step.tsx, feat/phone-v5-1207
586f0a08a) 과 같은 줄을 실제 npm qrcode 1.5.4 (errorCorrectionLevel M · 여백 4 칸 · #1f2421 on white) 로 만든 그림이다.
값은 시험용 (https://fh.test · 가짜 SSID · 가짜 비밀번호). 프레임은 Go2 앞 카메라 크기 1280x720 JPEG.
"""
from pathlib import Path

import pytest

cv2 = pytest.importorskip('cv2')
np = pytest.importorskip('numpy')

from foothold_agent.setup.pairing import parse_setup_qr, read_offer_qr_from_front_camera

HERE = Path(__file__).parent / 'fixtures'
TEXT = (HERE / 'web_setup_qr.txt').read_text().strip()
W, H = 1280, 720


def phone_screen():
    qr = cv2.imread(str(HERE / 'web_setup_qr.png'))
    pad = qr.shape[0] // 5
    # 폰 몸통 (검은 테) 안의 흰 유리 판 가운데 QR
    screen = cv2.copyMakeBorder(qr, pad, pad * 2, pad, pad, cv2.BORDER_CONSTANT, value=(245, 245, 245))
    return cv2.copyMakeBorder(screen, 18, 18, 18, 18, cv2.BORDER_CONSTANT, value=(16, 13, 11))


def camera_frame(*, qr_px, yaw_deg=0.0, roll_deg=0.0, gain=1.0, offset=0.0, noise=0.0, quality=80):
    """qr_px: 프레임에서 QR (여백 포함) 이 차지하는 폭. 작을수록 멀다. yaw: 폰을 옆으로 비튼 각 (원근)."""
    phone = phone_screen()
    scale = qr_px / cv2.imread(str(HERE / 'web_setup_qr.png')).shape[1]
    ph, pw = phone.shape[:2]
    src = np.float32([[0, 0], [pw, 0], [pw, ph], [0, ph]])
    w, h = pw * scale, ph * scale
    # yaw 원근: 한쪽 세로 변이 짧아진다
    k = np.sin(np.radians(yaw_deg)) * 0.35
    quad = np.float32([[-w / 2, -h / 2 * (1 - k)], [w / 2 * np.cos(np.radians(yaw_deg)), -h / 2 * (1 + k)],
                       [w / 2 * np.cos(np.radians(yaw_deg)), h / 2 * (1 + k)], [-w / 2, h / 2 * (1 - k)]])
    r = np.radians(roll_deg)
    rot = np.float32([[np.cos(r), -np.sin(r)], [np.sin(r), np.cos(r)]])
    dst = quad @ rot.T + np.float32([W / 2, H / 2])
    matrix = cv2.getPerspectiveTransform(src, dst)
    background = np.full((H, W, 3), (92, 104, 110), np.uint8)
    cv2.rectangle(background, (0, 470), (W, H), (60, 66, 70), -1)  # 바닥
    warped = cv2.warpPerspective(phone, matrix, (W, H))
    mask = cv2.warpPerspective(np.full((ph, pw), 255, np.uint8), matrix, (W, H))
    frame = np.where(mask[..., None] > 0, warped, background).astype(np.float32)
    frame = frame * gain + offset
    if noise:
        frame += np.random.default_rng(7).normal(0, noise, frame.shape)
    frame = np.clip(frame, 0, 255).astype(np.uint8)
    ok, jpeg = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, quality])
    assert ok
    return jpeg.tobytes()


def frames(*images):
    queue = list(images)

    def source(*, timeout):
        return queue.pop(0) if queue else None
    return source


CASES = {
    '정면 · 가까이': dict(qr_px=420),
    '정면 · 멀리 (QR 폭 150 px)': dict(qr_px=150),
    '돌림 25 도': dict(qr_px=330, roll_deg=25),
    '돌림 90 도 (폰 가로)': dict(qr_px=330, roll_deg=90),
    '옆으로 비틂 35 도': dict(qr_px=360, yaw_deg=35),
    '비틂 25 도 + 돌림 15 도': dict(qr_px=300, yaw_deg=25, roll_deg=-15),
    '어두움 (밝기 0.35 · 잡음)': dict(qr_px=330, gain=0.35, noise=4),
    '밝음 (빛 번짐 1.5 + 40)': dict(qr_px=330, gain=1.5, offset=40),
    'JPEG 품질 40': dict(qr_px=260, quality=40),
}


@pytest.mark.parametrize('case', CASES)
def test_front_camera_reads_the_web_setup_qr(case):
    text = read_offer_qr_from_front_camera(frame_source=frames(camera_frame(**CASES[case])), timeout=5)
    assert text == TEXT
    qr = parse_setup_qr(text)
    assert (qr.server, qr.ssid, qr.psk, qr.wifi_only) == ('https://fh.test', '현장-WiFi 5G', 'pass word!8', False)


def test_keeps_reading_until_the_qr_shows_then_stops():
    calls = []
    empty = camera_frame(qr_px=40)
    images = [b'', b'not a jpeg', empty, camera_frame(qr_px=330), camera_frame(qr_px=330)]

    def source(*, timeout):
        calls.append(timeout)
        return images[len(calls) - 1]
    assert read_offer_qr_from_front_camera(frame_source=source, timeout=10) == TEXT
    assert len(calls) == 4  # 찾은 뒤에는 더 받지 않는다


def test_too_far_or_no_qr_gives_none_by_the_deadline():
    far = camera_frame(qr_px=40)

    def source(*, timeout):
        return far
    assert read_offer_qr_from_front_camera(frame_source=source, timeout=0.6) is None


def test_setup_voice_waits_for_the_previous_cue_and_survives_a_broken_speaker():
    import threading
    from foothold_agent.setup.__main__ import SetupVoice
    order, release = [], threading.Event()

    def announce(env, cue):
        order.append(cue)
        if cue == 'boom':
            raise OSError('speaker down')
        thread = threading.Thread(target=release.wait if cue == 'qr-seen' else (lambda: None))
        thread.start()
        return thread
    say = SetupVoice(announce, env={})
    say('qr-seen')
    threading.Timer(0.2, release.set).start()
    say('wifi-connecting')  # 앞 말이 끝난 뒤에만
    assert release.is_set() and order == ['qr-seen', 'wifi-connecting']
    say('boom')
    say.wait()
    assert say.last is None
