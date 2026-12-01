"""wifiqr-1202 robot side: one QR -> field Wi-Fi + offer code. Fake nmcli runner only; no real network change."""
import base64
import json

import pytest

from foothold_agent.setup.pairing import (SetupQr, WifiSwitchFailed, build_setup_qr, join_wifi,
                                          parse_setup_qr)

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


class Fake:
    """nmcli stand-in with a fake clock; each call costs min(cost, its own timeout)."""
    def __init__(self, connect_rc=0, online=True, connect_cost=12.0, online_cost=1.0):
        self.t, self.calls, self.connect_rc, self.up, self.connect_cost = 0.0, [], connect_rc, online, connect_cost
        self.online_cost, self.online_timeouts, self.connected = online_cost, [], False

    def clock(self):
        return self.t

    def run(self, argv, *, input=None, timeout):
        self.calls.append((list(argv), input, timeout, self.t))
        if argv[1:5] == ['-t', '-f', 'NAME,TYPE', 'connection']:
            self.t += min(1.0, timeout)
            return 0, 'lo:loopback\ngo2-hotspot:802-11-wireless\n'
        if argv[1:5] == ['-t', '-f', 'UUID', 'connection']:
            self.t += min(1.0, timeout)
            return 0, OLD_UUID + '\n' + (NEW_UUID + '\n' if self.connected else '')
        if 'connect' in argv:
            self.t += min(self.connect_cost, timeout)
            self.connected = True  # nmcli may leave a profile behind even when activation fails
            if self.connect_cost > timeout:
                raise TimeoutError('nmcli connect timed out')
            return self.connect_rc, ''
        self.t += min(1.0, timeout)
        return 0, ''

    def online(self, *, timeout):
        self.online_timeouts.append(timeout)
        self.t += min(self.online_cost, timeout)
        return self.up and self.online_cost <= timeout


def test_join_success_keeps_password_out_of_argv():
    fake = Fake()
    join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    connect = [c for c in fake.calls if 'connect' in c[0]]
    assert len(connect) == 1 and connect[0][0][-1] == '현장 Wi-Fi' and connect[0][1] == PSK + '\n'
    assert all(PSK not in ' '.join(c[0]) for c in fake.calls)
    assert not any('up' in c[0] for c in fake.calls)


@pytest.mark.parametrize('fake', [Fake(connect_rc=4), Fake(online=False), Fake(connect_cost=999), Fake(online_cost=999)])
def test_failure_returns_to_hotspot_within_30s(fake):
    with pytest.raises(WifiSwitchFailed) as error:
        join_wifi('현장 Wi-Fi', PSK, runner=fake.run, online=fake.online, clock=fake.clock)
    assert PSK not in str(error.value)
    back = [c for c in fake.calls if c[0][-3:] == ['up', 'id', 'go2-hotspot']]
    assert len(back) == 1
    failed_at = back[0][3]
    assert back[0][2] <= 10
    # Worst case from the failure: every call after the connect attempt may use its full timeout.
    connect_at = next(i for i, c in enumerate(fake.calls) if 'connect' in c[0])
    after = sum(c[2] for c in fake.calls[connect_at + 1:]) + sum(fake.online_timeouts)
    assert after <= 30.0 and fake.t - failed_at <= 30.0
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
