"""12/04 팀장 16:24: 아직 등록 안 된 로봇 (--wait-qr) 은 앞 카메라로 설치 QR 을 계속 기다리고 1 분마다 「QR 을 보여 주세요」.
가짜 카메라 프레임 · 가짜 nmcli · 가짜 서버만 쓴다."""
import asyncio
import threading

from foothold_agent.setup.pairing import Pairing
from foothold_agent.setup.storage import load, save
from foothold_agent.setup.view import Status
from test_setup_pairing import (PID, SERIAL, TOKEN, RepairSubscriptions, credentials, setup_dependencies,
                                setup_qr_args, setup_qr_post)


def wait_args(path):
    args = setup_qr_args(path)
    args.setup_qr, args.wait_qr = False, True  # launch.py 꼴: --wait-qr 만
    return args


def camera(frames):
    """GetImageSample 이 frames() 의 다음 JPEG 를 준다."""
    reads = []

    class FakeCamera:
        def SetTimeout(self, timeout):
            pass

        def GetImageSample(self):
            reads.append(1)
            return 0, frames(len(reads))

    class CameraSubscriptions(RepairSubscriptions):
        video_client = FakeCamera()
        video_lock = threading.Lock()
    return CameraSubscriptions, reads


def jpeg(path):
    import cv2
    ok, data = cv2.imencode('.jpg', cv2.imread(str(path)))
    assert ok
    return data.tobytes()


class Voice:
    def __init__(self):
        self.cues = []

    def __call__(self, env, cue):
        self.cues.append(cue)


def test_unregistered_robot_keeps_waiting_for_the_setup_qr_then_registers(tmp_path, monkeypatch):
    import cv2
    import numpy as np
    from foothold_agent.setup import __main__ as setup
    from test_setup_wifi_qr import CODE, Fake, qr, qr_png

    monkeypatch.setattr(setup, 'QR_PROMPT_S', .3)
    blank = tmp_path/'blank.png'
    cv2.imwrite(str(blank), np.full((240, 320, 3), 255, dtype=np.uint8))
    wrong = jpeg(qr_png(tmp_path/'wrong.png', qr(wifi_only=True)))  # 등록된 로봇용 QR: 거절하고 계속 기다림
    good = jpeg(qr_png(tmp_path/'setup.png', qr()))
    empty = jpeg(blank)
    # 1 초 넘게 빈 화면 (30 초 한 번 읽고 끝나던 것과 달리 여러 번 다시 묻는다) → 잘못된 QR → 맞는 QR
    frames = lambda n: empty if n <= 25 else wrong if n <= 27 else good
    subscriptions, reads = camera(frames)
    voice = Voice()

    async def scenario():
        path = tmp_path/'private'/'agent.json'
        calls, used, fake = [], [], Fake()

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(wait_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=setup_qr_post(calls)),
                            runtime=runtime, announce_setup=voice, wifi_runner=fake.run,
                            online_for=lambda server: fake.online)
        assert used == [TOKEN] and load(path).agent_token == TOKEN
        assert [c[0] for c in calls][-2:] == ['/api/v1/pairing/offer/claim', f'/api/v1/pairing/{PID}/poll']
        assert calls[-2][1] == dict(code=CODE, robot_serial=SERIAL)
    asyncio.run(scenario())
    first = voice.cues.index('qr-failed')
    assert voice.cues[:first].count('qr-show') >= 3  # 빈 화면 동안 간격마다 다시 말함
    assert voice.cues[first + 1] == 'qr-show'  # 잘못된 QR 뒤에도 다시 기다림
    # 등록되면 멈춤. 음성 Runner 가 없는 묶음 (FOOTHOLD_VOICE_NAME 없음) 은 등록 말을 여기서 (12/04 18:45)
    assert voice.cues[-4:] == ['qr-seen', 'wifi-connecting', 'wifi-ok', 'registered']
    assert len(reads) >= 28


def test_registered_robot_ignores_wait_qr(tmp_path):
    """Go2 X 처럼 저장된 연결이 있으면 --wait-qr 는 아무것도 바꾸지 않는다 (카메라 · 말 · 와이파이 없음)."""
    from foothold_agent.setup import __main__ as setup
    from test_setup_wifi_qr import Fake

    subscriptions, reads = camera(lambda n: b'')
    voice = Voice()

    async def scenario():
        path = tmp_path/'private'/'agent.json'
        old = credentials('wss://app.example.invalid/api/v1/agent/ws')
        save(old, path)
        calls, used, fake = [], [], Fake()

        async def runtime(value, *args, **kwargs):
            used.append(value.agent_token)
        await setup.connect(wait_args(path), Status(), asyncio.Event(),
                            **{**setup_dependencies(), 'subscriptions_factory': subscriptions},
                            pairing_factory=lambda server: Pairing(server, post=setup_qr_post(calls)),
                            runtime=runtime, announce_setup=voice, wifi_runner=fake.run,
                            online_for=lambda server: fake.online)
        assert used == [TOKEN] and load(path) == old and calls == [] and fake.calls == []
    asyncio.run(scenario())
    assert reads == [] and voice.cues == []


def test_wait_stops_without_speaking_failure(tmp_path):
    from foothold_agent.setup.__main__ import wait_for_setup_qr

    stop, said, asked = threading.Event(), [], []

    def read(timeout):
        asked.append(timeout)
        if len(asked) == 2:
            stop.set()
        return None
    assert wait_for_setup_qr(read, said.append, stop, every=5) is None
    assert said == ['qr-show', 'qr-show'] and asked == [5, 5]


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


def test_registered_robot_qr_read_window_reads_moves_wifi_and_stops():
    """12/04 16:31 팀장 「QR 읽기 켜기」: 서버 t='qr.read' 로 켜면 1 분마다 말하며 QR 을 기다리고, 읽으면 Wi-Fi 만 옮김."""
    from foothold_agent.setup.__main__ import QR_PROMPT_S, QrReadWindow
    clock, said, moved, asked = Clock(), [], [], []
    frames = iter([None, None, 'WIFI-QR'])

    def read(timeout):
        asked.append(timeout)
        clock.now += timeout
        return next(frames)

    def setup(read_qr, say):
        moved.append(read_qr())
    window = QrReadWindow(setup, read, said.append, clock=clock)
    window({'t': 'qr.read', 'on': True, 'seconds': 300})
    window.worker.join(5)
    assert moved == ['WIFI-QR'] and said == ['qr-show'] * 3 and asked == [QR_PROMPT_S] * 3


def test_qr_read_window_ends_at_deadline_and_on_off():
    from foothold_agent.setup.__main__ import QrReadWindow
    from foothold_agent.setup.pairing import WifiSwitchFailed
    clock, said, moved = Clock(), [], []

    def read(timeout):
        clock.now += timeout
        return 'BAD'

    def setup(read_qr, say):
        moved.append(read_qr())
        raise WifiSwitchFailed('setup QR is for the other kind of robot', 'QR_INVALID')  # 등록 QR 은 거절 (returned)
    window = QrReadWindow(setup, read, said.append, clock=clock)
    window({'t': 'qr.read', 'on': True, 'seconds': 150})
    window.worker.join(5)
    assert not window.worker.is_alive() and clock.now == 150 and len(moved) == 3  # 60 + 60 + 30 뒤 끝
    stop = threading.Event()

    def slow(timeout):
        stop.wait(5)
        return None
    window = QrReadWindow(setup, slow, said.append)
    window({'t': 'qr.read', 'on': True, 'seconds': 300})
    window({'t': 'qr.read', 'on': False, 'seconds': 0})
    stop.set()
    window.worker.join(5)
    assert not window.worker.is_alive() and window.cancel.is_set()
    window({'t': 'qr.read', 'on': True, 'seconds': 'x'})  # 잘못된 값은 끔과 같음
    assert window.until == 0.0


def test_installed_session_passes_qr_read_frames_to_the_window_without_output():
    import sys
    sys.path.insert(0, str(__import__('pathlib').Path(__file__).parent))
    from test_pointlio_live_pose import session as gated
    s = gated()
    if not s.connected:
        s.connect()
    got = []
    s.qr_read = got.append
    s.receive({'t': 'qr.read', 'on': True, 'seconds': 300})
    assert got == [{'t': 'qr.read', 'on': True, 'seconds': 300}]
