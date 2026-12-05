"""wifiqr-1202 robot side: one QR -> field Wi-Fi + offer code. Fake nmcli runner only; no real network change."""
import base64
from functools import partial
import json
import sys
import threading
import time
from types import SimpleNamespace

import pytest
import qrcode

from foothold_agent.setup.pairing import (SetupQr, WifiSwitchFailed, build_setup_qr, front_camera_frame, join_wifi,
                                          parse_setup_qr, read_offer_qr_from_front_camera)

CODE = 'Ab3_-' + 'x' * 19
PSK = 'field-wifi-PW-7731'
SETUP = {'v': 1, 'scheme': 'foothold-setup:', 'code': CODE, 'ssid': '현장 Wi-Fi'}


def qr(**over):
    body = {'v': 1, 'server': 'https://app.example.invalid', 'code': CODE, 'ssid': '현장 Wi-Fi', 'psk': PSK, **over}
    return 'foothold-setup:' + base64.urlsafe_b64encode(json.dumps(body).encode()).decode().rstrip('=')


def test_round_trip():
    text = build_setup_qr(SETUP, server='https://app.example.invalid', psk=PSK)
    assert text == qr()
    got = parse_setup_qr(text)
    assert got == SetupQr('https://app.example.invalid', CODE, '현장 Wi-Fi', PSK)
    assert PSK not in repr(got) and PSK not in str(got)


@pytest.mark.parametrize('text', [
    None, 42, 'foothold-offer:' + CODE, 'foothold-setup:', 'foothold-setup:!!!',
    qr(v=2), qr(code='short'), qr(server='http://evil.example'), qr(server='https://u:p@x.example'),
    qr(ssid=''), qr(ssid='x' * 33), qr(ssid='-x'), qr(ssid='--help'), qr(psk='short'), qr(psk='x' * 64 + 'z'), qr(psk='bad\nline1'),
    qr(extra=1), 'foothold-setup:' + 'A' * 2000,
])
def test_bad_qr_refused(text):
    with pytest.raises(ValueError) as error:
        parse_setup_qr(text)
    assert PSK not in str(error.value)
    if isinstance(text, str) and text[len('foothold-setup:'):]:
        # The password rides base64-encoded inside the QR; no error may carry the input back.
        assert text[len('foothold-setup:'):] not in str(error.value) and text not in str(error.value)


def test_build_refuses_bad_psk():
    with pytest.raises(ValueError):
        build_setup_qr(SETUP, server='https://app.example.invalid', psk='1234567')


OLD_UUID = '11111111-1111-1111-1111-111111111111'  # saved profile that already has the field SSID's name
NEW_UUID = '22222222-2222-2222-2222-222222222222'
HOT_UUID = '55555555-5555-5555-5555-555555555555'  # the Go2 hotspot profile active before the switch
OTHER_UUID = '66666666-6666-6666-6666-666666666666'  # a profile something else makes during the switch
SAME_UUID = '77777777-7777-7777-7777-777777777777'  # same-SSID-name profile something else makes meanwhile
BACK = ['up', 'uuid', HOT_UUID, 'ifname', 'wlan0']


class Fake:
    """nmcli stand-in with a fake clock; each call costs min(cost, its own timeout)."""
    def __init__(self, connect_rc=0, online=True, connect_cost=12.0, online_cost=1.0, overrun=False, uuid_fail=(),
                 up_rc=0, other=False, same=False, up_device='wlan0'):
        self.t, self.calls, self.connect_rc, self.up, self.connect_cost = 0.0, [], connect_rc, online, connect_cost
        self.online_cost, self.online_timeouts, self.connected = online_cost, [], False
        # up_rc: exit code of bringing the hotspot back (Codex 15:28: rc 4 was reported as returned).
        # other: an unrelated profile appears during the switch (Codex 15:28: it was deleted too).
        self.up_rc, self.other, self.active, self.ssid = up_rc, other, HOT_UUID, None
        # same: another tool adds a profile named after the same SSID during the switch (Codex 15:45: deleted too).
        # up_device: where the hotspot comes back up (Codex 15:45: up on another device was taken as returned).
        self.same, self.up_device, self.active_device, self.tag = same, up_device, 'wlan0', None
        # overrun: an `online` that ignores its time limit and still says yes (review N7).
        # uuid_fail: which UUID listings fail, 'before' and/or 'after' the connect (review N8).
        self.overrun, self.uuid_fail = overrun, uuid_fail

    def clock(self):
        return self.t

    def run(self, argv, *, input=None, timeout):
        self.calls.append((list(argv), input, timeout, self.t))
        if argv[1:5] == ['-t', '-f', 'UUID,TYPE,DEVICE', 'connection']:
            self.t += min(1.0, timeout)
            return 0, 'lo-uuid:loopback:lo\n' + (f'{self.active}:802-11-wireless:{self.active_device}\n' if self.active else '')
        if argv[1:5] == ['-t', '-f', 'UUID,NAME', 'connection']:
            self.t += min(1.0, timeout)
            if ('after' if self.connected else 'before') in self.uuid_fail:
                return 8, ''
            name = self.ssid or '현장 Wi-Fi'
            out = f'{HOT_UUID}:go2-hotspot\n{OLD_UUID}:{name}\n'
            if self.connected:
                out += f'{NEW_UUID}:{self.tag or name}\n' + (f'{OTHER_UUID}:{name} office\n' if self.other else '')
                out += f'{SAME_UUID}:{name}\n' if self.same else ''
            return 0, out
        if 'up' in argv:
            self.t += min(1.0, timeout)
            if self.up_rc == 0:
                self.active, self.active_device = argv[argv.index('uuid') + 1], self.up_device
            return self.up_rc, ''
        if 'delete' in argv and argv[-1] == NEW_UUID:
            self.active = None
        if 'connect' in argv:
            self.t += min(self.connect_cost, timeout)
            self.connected = True  # nmcli may leave a profile behind even when activation fails
            at = argv.index('connect')
            self.ssid, self.active, self.active_device = argv[at + 1], NEW_UUID, 'wlan0'
            self.tag = argv[argv.index('name') + 1] if 'name' in argv else None
            if self.connect_cost > timeout:
                raise TimeoutError('nmcli connect timed out')
            return self.connect_rc, ''
        self.t += min(1.0, timeout)
        return 0, ''

    def online(self, *, timeout):
        self.online_timeouts.append(timeout)
        if self.overrun:
            self.t += self.online_cost
            return self.up
        self.t += min(self.online_cost, timeout)
        return self.up and self.online_cost <= timeout


def test_join_success_keeps_password_out_of_argv():
    fake = Fake()
    join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    connect = [c for c in fake.calls if 'connect' in c[0]]
    argv = connect[0][0]
    assert len(connect) == 1 and argv[argv.index('connect') + 1] == '현장 Wi-Fi' and connect[0][1] == PSK + '\n'
    assert argv[argv.index('name') + 1].startswith('foothold-setup-')
    assert all(PSK not in ' '.join(c[0]) for c in fake.calls)
    assert not any('up' in c[0] for c in fake.calls)


@pytest.mark.parametrize('fake', [Fake(connect_rc=4), Fake(online=False), Fake(connect_cost=999), Fake(online_cost=999)])
def test_failure_returns_to_hotspot_within_30s(fake):
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert PSK not in str(error.value)
    back = [c for c in fake.calls if c[0][-5:] == BACK]
    assert len(back) == 1
    failed_at = back[0][3]
    assert back[0][2] <= 10
    # Worst case from the failure: every call after the connect attempt may use its full timeout.
    connect_at = next(i for i, c in enumerate(fake.calls) if 'connect' in c[0])
    after = sum(c[2] for c in fake.calls[connect_at + 1:]) + sum(fake.online_timeouts)
    assert after <= 30.0 and fake.t - failed_at <= 30.0
    # Review N6: the whole attempt, from the first nmcli call to being back on the hotspot, stays inside 30 s.
    assert fake.t <= 30.0
    deletes = [c[0] for c in fake.calls if 'delete' in c[0]]
    assert deletes == [['nmcli', 'connection', 'delete', 'uuid', NEW_UUID]]  # the saved same-name profile stays


def test_no_active_wifi_refuses_before_touching_network():
    calls = []

    def run(argv, *, input=None, timeout):
        calls.append(argv)
        return 0, 'lo:loopback\n'
    with pytest.raises(WifiSwitchFailed):
        join_wifi('현장 Wi-Fi', PSK, runner=run, online=lambda timeout: True, clock=lambda: 0.0)
    assert len(calls) == 1


# Added scope: failure reason codes the app shows, and the best-effort progress report.
@pytest.mark.parametrize('fake,reason', [
    (Fake(connect_rc=10), 'NETWORK_NOT_FOUND'), (Fake(connect_rc=4), 'AUTH_FAILED'),
    (Fake(connect_rc=3), 'TIMEOUT'), (Fake(connect_cost=999), 'TIMEOUT'),
    (Fake(online=False), 'SERVER_UNREACHABLE'), (Fake(connect_rc=1), 'TIMEOUT'),
    (Fake(online_cost=999), 'SERVER_UNREACHABLE'),
    (Fake(online_cost=8, overrun=True), 'SERVER_UNREACHABLE'),  # review N7: says yes, but too late
])
def test_failure_reason(fake, reason):
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert error.value.reason == reason


def test_report_wifi_posts_code_stage_reason_only():
    from foothold_agent.setup.pairing import Pairing
    calls = []
    pairing = Pairing('https://server.invalid', post=lambda p, b: calls.append((p, b)) or {})
    assert pairing.report_wifi(CODE, 'SWITCHING') is True
    assert pairing.report_wifi(CODE, 'RETURNED', 'AUTH_FAILED') is True
    assert calls == [('/api/v1/pairing/offer/wifi', {'code': CODE, 'stage': 'SWITCHING'}),
                     ('/api/v1/pairing/offer/wifi', {'code': CODE, 'stage': 'RETURNED', 'reason': 'AUTH_FAILED'})]
    def down(p, b): raise OSError('unreachable')
    assert Pairing('https://server.invalid', post=down).report_wifi(CODE, 'JOINED') is False
    with pytest.raises(ValueError):
        pairing.report_wifi(CODE, 'RETURNED', 'NOPE')


def test_online_check_gets_a_time_limit():
    fake = Fake()
    join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert fake.online_timeouts and all(0 < t <= 5 for t in fake.online_timeouts)


def test_ssid_starting_with_dash_refused_before_nmcli():
    fake = Fake()
    with pytest.raises(ValueError):
        join_wifi('-x', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert fake.calls == []


# Unit 2 · review N8: when the UUID listing fails, fail safe and never touch a saved profile.
def test_uuid_listing_fails_before_connect_stops_without_switching():
    fake = Fake(uuid_fail=('before',))
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert error.value.reason == 'WIFI_TOOL_FAILED'
    assert not any('connect' in c[0] or 'delete' in c[0] for c in fake.calls)


def test_uuid_listing_fails_after_failure_returns_without_deleting():
    fake = Fake(connect_rc=4, uuid_fail=('after',))
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert error.value.reason == 'AUTH_FAILED'  # the real cause stays; a leftover profile is only logged
    assert not any('delete' in c[0] for c in fake.calls)  # the saved same-SSID profile (OLD_UUID) stays
    assert [c[0][-5:] for c in fake.calls if 'up' in c[0]] == [BACK]
    assert fake.t <= 30.0


# Unit 2 · review N3: the install/register step runs QR -> parse -> join_wifi -> claim -> report.
from urllib.error import HTTPError  # noqa: E402

from foothold_agent.setup.pairing import Pairing, setup_with_qr  # noqa: E402
from foothold_agent.setup.storage import Credentials  # noqa: E402

ROBOT = '33333333-3333-3333-3333-333333333333'


class FakeServer:
    def __init__(self, claim='ok'):
        self.posts, self.claim, self.tokens = [], claim, []

    def factory(self, server):
        self.server = server
        return Pairing(server, post=self.post)

    def post(self, path, body, token=None):
        self.posts.append((path, dict(body)))
        self.tokens.append(token)
        if path.endswith('/claim'):
            if self.claim == 'gone':
                raise HTTPError(path, 404, 'not found', None, None)
            if self.claim == 'down':
                raise OSError('unreachable')
            if self.claim == 'busy':
                raise HTTPError(path, 429, 'too many', None, None)
            import time
            from datetime import datetime, timezone
            return {'pairing_id': '44444444-4444-4444-4444-444444444444', 'poll_secret': 's' * 43,
                    'expires_at': datetime.fromtimestamp(time.time() + 300, timezone.utc).isoformat()}
        return {}

    def stages(self):
        return [(b['stage'], b.get('reason')) for p, b in self.posts if p.endswith('/wifi')]


def run_setup(fake, server, text=None, credentials=None):
    return setup_with_qr(lambda: qr() if text is None else text, serial='2234-5678', runner=fake.run,
                         online_for=lambda origin: fake.online, clock=fake.clock, pairing_factory=server.factory,
                         credentials=credentials)


def test_setup_joins_then_claims_and_reports():
    fake, server = Fake(), FakeServer()
    pairing = run_setup(fake, server)
    assert server.server == 'https://app.example.invalid'
    assert server.stages() == [('SWITCHING', None), ('JOINED', None)]
    assert server.posts[-1] == ('/api/v1/pairing/offer/claim', {'code': CODE, 'robot_serial': '2234-5678'})
    assert pairing is not None and pairing._secret == 's' * 43
    assert all(PSK not in str(b) for _, b in server.posts)
    assert not any('up' in c[0] for c in fake.calls)


def test_setup_bad_qr_touches_nothing():
    fake, server = Fake(), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server, text='foothold-setup:!!!')
    assert error.value.reason == 'QR_INVALID' and fake.calls == [] and server.posts == []


def test_setup_wifi_failure_returns_and_reports_reason():
    fake, server = Fake(connect_rc=4), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.reason == 'AUTH_FAILED'
    assert server.stages() == [('SWITCHING', None), ('RETURNED', 'AUTH_FAILED')]
    assert not any(p.endswith('/claim') for p, _ in server.posts)
    assert any(c[0][-5:] == BACK for c in fake.calls)


@pytest.mark.parametrize('claim,reason,stages', [
    # Review W5: every refused claim reports RETURNED. On 404 the server keeps its own QR_EXPIRED / QR_REUSED.
    ('gone', 'QR_EXPIRED', [('SWITCHING', None), ('JOINED', None), ('RETURNED', 'QR_EXPIRED')]),
    ('busy', 'SERVER_UNREACHABLE', [('SWITCHING', None), ('JOINED', None), ('RETURNED', 'SERVER_UNREACHABLE')]),
    ('down', 'SERVER_UNREACHABLE', [('SWITCHING', None), ('JOINED', None), ('RETURNED', 'SERVER_UNREACHABLE')]),
])
def test_setup_claim_failure_returns_to_hotspot(claim, reason, stages):
    fake, server = Fake(), FakeServer(claim)
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.reason == reason and server.stages() == stages
    assert [c[0] for c in fake.calls if 'delete' in c[0]] == [['nmcli', 'connection', 'delete', 'uuid', NEW_UUID]]
    assert [c[0][-5:] for c in fake.calls if 'up' in c[0]] == [BACK]


def saved(server='wss://app.example.invalid/api/v1/agent'):
    return Credentials(ROBOT, '2234-5678', 'fake-agent-token', server)


def test_registered_robot_only_moves_wifi():
    fake, server = Fake(), FakeServer()
    assert run_setup(fake, server, text=qr(wifi_only=True), credentials=saved()) is None
    assert server.stages() == [('SWITCHING', None), ('JOINED', None)]
    assert server.tokens == ['fake-agent-token'] * 2  # review W4: the server checks it is this robot
    assert not any(p.endswith('/claim') or p.endswith('/start') for p, _ in server.posts)


def test_registered_robot_refuses_qr_for_another_server():
    fake, server = Fake(), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server, text=qr(wifi_only=True), credentials=saved('wss://other.example.invalid/api/v1/agent'))
    assert error.value.reason == 'QR_INVALID' and fake.calls == [] and server.posts == []


# Review W4 (coordinator decision): the QR says which kind it is; the wrong kind never touches the network.
def test_wifi_only_flag_round_trips():
    text = build_setup_qr({**SETUP, 'wifi_only': True}, server='https://app.example.invalid', psk=PSK)
    assert text == qr(wifi_only=True) and parse_setup_qr(text).wifi_only is True
    assert parse_setup_qr(qr()).wifi_only is False
    with pytest.raises(ValueError):
        parse_setup_qr(qr(wifi_only=False))  # only `true` or absent


@pytest.mark.parametrize('text,credentials', [
    (qr(), saved()),                    # registered robot, registration QR: would leave the app waiting
    (qr(wifi_only=True), None),         # new robot, Wi-Fi-only QR: nothing to claim
])
def test_wrong_kind_of_qr_refused_before_any_change(text, credentials):
    fake, server = Fake(), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server, text=text, credentials=credentials)
    assert error.value.reason == 'QR_INVALID' and fake.calls == []
    # register-1205 D: a registered robot shown a registration QR says why (RETURNED QR_INVALID), never claims
    assert server.stages() == ([('RETURNED', 'QR_INVALID')] if credentials is not None else [])
    assert not any(p.endswith('/claim') for p, _ in server.posts)


class Wired(Fake):
    """register-1205: a Jetson on LAN only (no active Wi-Fi profile)."""
    def __init__(self, **kw):
        super().__init__(**kw)
        self.active = None


def test_wired_robot_claims_without_moving_wifi():
    # register-1205 A: no Wi-Fi to move from and the server is reachable -> claim directly, no nmcli connect
    fake, server = Wired(), FakeServer()
    pairing = run_setup(fake, server)
    assert pairing is not None and pairing._secret == 's' * 43
    assert server.stages() == []
    assert server.posts[-1] == ('/api/v1/pairing/offer/claim', {'code': CODE, 'robot_serial': '2234-5678'})
    assert not any('connect' in c[0] for c in fake.calls)


def test_wired_robot_claim_refused_reports_reason():
    fake, server = Wired(), FakeServer(claim='gone')
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.reason == 'QR_EXPIRED' and error.value.returned
    assert server.stages() == [('RETURNED', 'QR_EXPIRED')]


def test_no_wifi_and_no_server_reports_returned_instead_of_endless_switching():
    # register-1205 B: nothing changed, so RETURNED with the reason (the app used to wait on SWITCHING)
    fake, server = Wired(online=False), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.reason == 'NETWORK_NOT_FOUND' and error.value.returned
    assert server.stages() == [('SWITCHING', None), ('RETURNED', 'NETWORK_NOT_FOUND')]
    assert not any('connect' in c[0] for c in fake.calls)


def qr_png(path, text, variant='clear'):
    import cv2

    code = qrcode.QRCode(box_size=7, error_correction=qrcode.constants.ERROR_CORRECT_M)
    code.add_data(text)
    code.make_image().save(path)
    image = cv2.imread(str(path))
    if variant == 'blurred':
        image = cv2.GaussianBlur(image, (7, 7), 1.6)
    if variant == 'rotated':
        image = cv2.copyMakeBorder(image, 110, 110, 110, 110, cv2.BORDER_CONSTANT, value=(255, 255, 255))
        center = (image.shape[1] / 2, image.shape[0] / 2)
        rotation = cv2.getRotationMatrix2D(center, 24, 1)
        image = cv2.warpAffine(image, rotation, image.shape[:2][::-1], borderValue=(255, 255, 255))
    assert cv2.imwrite(str(path), image)
    return path


@pytest.fixture
def blank_qr_frame(tmp_path):
    import cv2
    import numpy as np

    path = tmp_path/'blank.png'
    assert cv2.imwrite(str(path), np.full((240, 320, 3), 255, dtype=np.uint8))
    return path.read_bytes()


@pytest.mark.parametrize('variant', ['clear', 'blurred', 'rotated'])
def test_front_camera_reads_setup_qr_image(tmp_path, variant):
    expected = qr()
    path = qr_png(tmp_path/'setup.png', expected, variant)
    assert read_offer_qr_from_front_camera(frame_source=lambda **_: path.read_bytes(), timeout=2) == expected


def test_front_camera_ignores_other_frames_until_setup_qr(tmp_path, blank_qr_frame):
    other = qr_png(tmp_path/'other.png', 'https://example.invalid')
    setup = qr_png(tmp_path/'setup.png', qr())
    frames = iter((b'bad frame', blank_qr_frame, other.read_bytes(), setup.read_bytes()))
    assert read_offer_qr_from_front_camera(frame_source=lambda **_: next(frames), timeout=2) == qr()


def test_front_camera_source_reuses_setup_dds_client(monkeypatch):
    calls = []
    samples = iter([(1, b''), (0, [1, 2, 3])])

    class FakeCamera:
        def __init__(self):
            calls.append('open')

        def Init(self):
            calls.append('init')

        def SetTimeout(self, timeout):
            assert 0 < timeout <= .1

        def GetImageSample(self):
            calls.append('read')
            return next(samples)

    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.go2.video.video_client', SimpleNamespace(VideoClient=FakeCamera))
    subscriptions = SimpleNamespace(video_client=None, video_lock=threading.Lock())
    assert front_camera_frame(subscriptions, timeout=.4) is None
    assert front_camera_frame(subscriptions, timeout=.4) == bytes([1, 2, 3])
    assert calls == ['open', 'init', 'read', 'read']


def test_front_camera_times_out_without_qr(blank_qr_frame):
    limits = []

    def frame(*, timeout):
        limits.append(timeout)
        return blank_qr_frame

    started = time.monotonic()
    assert read_offer_qr_from_front_camera(frame_source=frame, timeout=.25) is None
    elapsed = time.monotonic() - started
    assert .23 <= elapsed < .45
    assert len(limits) >= 2 and .25 >= limits[0] > limits[-1] > 0


def test_front_camera_timeout_bounds_stuck_source(tmp_path):
    setup = qr_png(tmp_path/'late.png', qr()).read_bytes()
    entered, release = threading.Event(), threading.Event()

    def frame(*, timeout):
        entered.set()
        release.wait(2)
        return setup

    started = time.monotonic()
    try:
        assert read_offer_qr_from_front_camera(frame_source=frame, timeout=.25) is None
        assert entered.is_set()
        assert time.monotonic() - started < .45
    finally:
        release.set()


@pytest.mark.parametrize('wifi_only', [False, True])
def test_setup_uses_front_camera_reader_end_to_end(tmp_path, wifi_only):
    fake, server = Fake(), FakeServer()
    image = qr_png(tmp_path/'setup.png', qr(**({'wifi_only': True} if wifi_only else {})))
    reader = partial(read_offer_qr_from_front_camera, frame_source=lambda **_: image.read_bytes(), timeout=2)
    pairing = setup_with_qr(reader, serial='2234-5678', runner=fake.run, online_for=lambda _: fake.online,
                            pairing_factory=server.factory, credentials=saved() if wifi_only else None)

    assert server.stages() == [('SWITCHING', None), ('JOINED', None)]
    assert fake.connected
    claims = [body for path, body in server.posts if path.endswith('/claim')]
    assert claims == ([] if wifi_only else [{'code': CODE, 'robot_serial': '2234-5678'}])
    assert (pairing is None) == wifi_only


# Codex 15:28 반려 4: a failed return is not reported as returned, and only this attempt's profile is deleted.
def test_failed_return_is_not_reported_as_returned():
    fake, server = Fake(online=False, up_rc=4), FakeServer()
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.returned is False and 'did not come back' in str(error.value)
    assert ('RETURNED', 'SERVER_UNREACHABLE') not in server.stages()


def test_return_is_checked_against_the_active_profile():
    fake = Fake(online=False)
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert error.value.returned is True and fake.active == HOT_UUID


def test_unrelated_profile_made_during_switch_stays():
    fake = Fake(online=False, other=True)
    with pytest.raises(WifiSwitchFailed):
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert [c[0] for c in fake.calls if 'delete' in c[0]] == [['nmcli', 'connection', 'delete', 'uuid', NEW_UUID]]


# Codex 15:45 재반려: RETURNED only after a confirmed return, on the same device; only this attempt's profile goes.
@pytest.mark.parametrize('claim', ['gone', 'busy', 'down'])
def test_claim_refused_and_return_failed_is_not_reported_as_returned(claim):
    fake, server = Fake(up_rc=4), FakeServer(claim)
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.returned is False
    assert [s for s, _ in server.stages()] == ['SWITCHING', 'JOINED']


def test_claim_refused_reports_returned_only_after_the_return():
    fake, server = Fake(), FakeServer('gone')
    with pytest.raises(WifiSwitchFailed):
        run_setup(fake, server)
    up_at = next(c[3] for c in fake.calls if 'up' in c[0])
    assert server.stages()[-1] == ('RETURNED', 'QR_EXPIRED') and fake.active == HOT_UUID and up_at > 0


@pytest.mark.parametrize('claim', [None, 'gone'])
def test_previous_profile_up_on_another_device_is_not_returned(claim):
    fake = Fake(online=claim is not None, up_device='wlan1')
    if claim is None:
        fake.up = False
        with pytest.raises(WifiSwitchFailed) as error:
            join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
        assert error.value.returned is False
        return
    server = FakeServer(claim)
    with pytest.raises(WifiSwitchFailed) as error:
        run_setup(fake, server)
    assert error.value.returned is False and 'RETURNED' not in [s for s, _ in server.stages()]


def test_same_ssid_profile_made_during_switch_stays():
    fake = Fake(online=False, same=True)
    with pytest.raises(WifiSwitchFailed):
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert [c[0] for c in fake.calls if 'delete' in c[0]] == [['nmcli', 'connection', 'delete', 'uuid', NEW_UUID]]
