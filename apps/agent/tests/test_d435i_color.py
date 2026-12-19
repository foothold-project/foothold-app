"""앞 카메라 업로드 = D435i 컬러가 먼저, 끊기면 go2_front (팀장 12/06 17:04 · 실시간 3DGS 는 D435i RGB 진짜 자료)."""
import io
from types import SimpleNamespace

from PIL import Image

from foothold_agent.go2_direct.media import D435I_FRESH_S, D435iColor, Source


def jpeg(size, colour):
    b = io.BytesIO()
    Image.new('RGB', size, colour).save(b, 'JPEG')
    return b.getvalue()


class Reader:
    def __init__(self):
        self.queue = []

    def take(self):
        out, self.queue = self.queue, []
        return out


def source(color):
    s = object.__new__(Source)
    s.fast_camera, s.follow_capture, s.d435i = False, None, color
    s.recorder = SimpleNamespace(rgb=lambda data: None)
    s.sent = []
    s.publish = lambda channel, received, frame: s.sent.append(frame[0])
    return s


def test_fresh_d435i_colour_replaces_go2_front_and_stale_falls_back():
    clock = [100.]
    reader = Reader()
    color = D435iColor(participant=lambda: None, images=lambda p, sel: reader, now=lambda: clock[0])
    s = source(color)
    go2 = jpeg((1280, 720), (0, 0, 255))
    reader.queue.append(SimpleNamespace(data=list(jpeg((640, 480), (255, 0, 0)))))
    s.convert_camera(clock[0], go2, record=True)
    assert s.sent[-1]['source'] == 'd435i_rgb' and s.sent[-1]['frame'] == 'd435i_color'
    assert (s.sent[-1]['width'], s.sent[-1]['height']) == (480, 360)          # 4:3 그대로 계약 상한 안
    clock[0] += D435I_FRESH_S + .1                                           # D435i 끊김
    s.convert_camera(clock[0], go2, record=True)
    assert s.sent[-1]['source'] == 'go2_front'


def test_reader_failure_never_blocks_go2_front():
    def broken():
        raise RuntimeError('no participant')
    s = source(D435iColor(participant=broken, now=lambda: 0.))
    s.convert_camera(0., jpeg((640, 360), (0, 255, 0)), record=False)
    assert s.sent[-1]['source'] == 'go2_front'
    s2 = source(None)                                                        # FH_GO2_RGB_SOURCE=go2
    s2.convert_camera(0., jpeg((640, 360), (0, 255, 0)), record=False)
    assert s2.sent[-1]['source'] == 'go2_front'


def test_broken_d435i_jpeg_publishes_the_go2_front_frame_at_once():
    """Codex 18:32 2: 깨진 D435i 장 (FF D8 FF D9) 이 싱싱해도 그 호출의 go2_front 장을 바로 보낸다 · 계속 깨져도 계속."""
    reader = Reader()
    s = source(D435iColor(participant=lambda: None, images=lambda p, sel: reader, now=lambda: 0.))
    for n in range(3):
        reader.queue.append(SimpleNamespace(data=[0xFF, 0xD8, 0xFF, 0xD9]))
        s.convert_camera(0., jpeg((640, 360), (0, 255, 0)), record=False)
    assert [f['source'] for f in s.sent] == ['go2_front'] * 3


def sos_broken(size):
    """SOF 는 정상 (치수 읽힘) · SOS 길이만 1 로 깨고 EOI 를 붙인 JPEG (Codex 19:17 2 재현)."""
    data = bytearray(jpeg(size, (0, 0, 255)))
    at = data.index(b'\xff\xda')
    data[at + 2:at + 4] = (1).to_bytes(2, 'big')
    return bytes(data[:at + 8]) + b'\xff\xd9'


def test_small_broken_d435i_jpeg_is_not_relayed_on_the_fast_binary_path():
    """빠른 (WS 바이너리) 길: 480x270 · 64 KiB 아래 D435i 장도 풀어 보고, 못 풀면 그 호출의 go2_front 장을 보낸다."""
    import cv2
    import numpy as np
    bad = sos_broken((480, 270))
    assert cv2.imdecode(np.frombuffer(bad, np.uint8), cv2.IMREAD_COLOR) is None
    reader = Reader()
    s = source(D435iColor(participant=lambda: None, images=lambda p, sel: reader, now=lambda: 0.))
    s.fast_camera = True
    for _ in range(2):
        reader.queue.append(SimpleNamespace(data=list(bad)))
        s.convert_camera(0., jpeg((640, 360), (0, 255, 0)), record=False)
    assert [f['source'] for f in s.sent] == ['go2_front'] * 2
    reader.queue.append(SimpleNamespace(data=list(jpeg((480, 270), (0, 0, 255)))))   # 정상 작은 D435i 는 그대로 D435i
    s.convert_camera(0., jpeg((640, 360), (0, 255, 0)), record=False)
    assert s.sent[-1]['source'] == 'd435i_rgb'
