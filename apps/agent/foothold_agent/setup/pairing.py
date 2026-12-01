"""Bounded pairing HTTP transport; secrets never enter URLs, reprs or errors."""
import base64
import binascii
from dataclasses import dataclass, field
from datetime import datetime
import json
import math
import re
import time
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from uuid import UUID

from foothold_agent.go2_direct.approval import SERVER_CLOCK_SKEW_S
from .storage import Credentials


def timestamp(value):
    if isinstance(value, str):
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('timezone required')
        value = parsed.timestamp()
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError('finite timestamp required')
    return float(value)


def origin(value):
    parsed = urlsplit(value)
    if (parsed.scheme not in ('https', 'http') or not parsed.hostname or parsed.username
            or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('', '/')
            or parsed.scheme == 'http' and parsed.hostname != '127.0.0.1'):
        raise ValueError('HTTPS server origin required (HTTP only on loopback)')
    return urlunsplit((parsed.scheme, parsed.netloc, '', '', ''))


def ws_origin(value):
    parsed = urlsplit(value)
    return origin(urlunsplit(('https' if parsed.scheme == 'wss' else 'http', parsed.netloc, '', '', '')))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OFFER_PREFIX = 'foothold-offer:'
OFFER_CODE = re.compile(r'[A-Za-z0-9_-]{24}')


def offer_code(text):
    """u08: the phone QR holds only `foothold-offer:<code>`, never an address or secret."""
    if not isinstance(text, str) or not text.startswith(OFFER_PREFIX):
        raise ValueError('not a foothold offer QR')
    code = text[len(OFFER_PREFIX):]
    if not OFFER_CODE.fullmatch(code):
        raise ValueError('invalid offer code')
    return code


SETUP_PREFIX = 'foothold-setup:'
SETUP_KEYS = {'v', 'server', 'code', 'ssid', 'psk'}
HEX_PSK = re.compile(r'[0-9A-Fa-f]{64}')


def _ssid(value):
    # A leading '-' could be read by nmcli as an option.
    if (not isinstance(value, str) or not 1 <= len(value.encode()) <= 32 or any(ord(c) < 32 for c in value)
            or value.startswith('-')):
        raise ValueError('invalid Wi-Fi name')
    return value


def _psk(value):
    # WPA2-PSK: 8..63 printable ASCII, or 64 hex digits.
    if not isinstance(value, str) or not (HEX_PSK.fullmatch(value) or 8 <= len(value) <= 63
                                          and all(32 <= ord(c) < 127 for c in value)):
        raise ValueError('invalid Wi-Fi password')
    return value


@dataclass(frozen=True)
class SetupQr:
    server: str
    code: str
    ssid: str
    psk: str = field(repr=False)


def build_setup_qr(setup, *, server, psk):
    """Reference for the phone: server-given `setup` fields + its own origin + the typed password.
    The password is added on the phone only, so it never passes through the server."""
    if setup.get('v') != 1 or setup.get('scheme') != SETUP_PREFIX:
        raise ValueError('unknown setup QR version')
    body = {'v': 1, 'server': origin(server), 'code': setup['code'], 'ssid': _ssid(setup['ssid']), 'psk': _psk(psk)}
    if not OFFER_CODE.fullmatch(body['code']):
        raise ValueError('invalid offer code')
    raw = json.dumps(body).encode()
    return SETUP_PREFIX + base64.urlsafe_b64encode(raw).decode().rstrip('=')


def parse_setup_qr(text):
    """One QR: field Wi-Fi + server origin + 5-minute single-use offer code. Errors never carry the input."""
    if not isinstance(text, str) or not text.startswith(SETUP_PREFIX) or len(text) > 1024:
        raise ValueError('not a foothold setup QR')
    data = text[len(SETUP_PREFIX):]
    try:
        body = json.loads(base64.urlsafe_b64decode(data + '=' * (-len(data) % 4)))
    except (binascii.Error, ValueError, UnicodeDecodeError):
        raise ValueError('unreadable setup QR') from None
    if not isinstance(body, dict) or set(body) != SETUP_KEYS or body['v'] != 1:
        raise ValueError('unknown setup QR version')
    code = body['code']
    if not isinstance(code, str) or not OFFER_CODE.fullmatch(code):
        raise ValueError('invalid offer code')
    if not isinstance(body['server'], str):
        raise ValueError('invalid server')
    return SetupQr(origin(body['server']), code, _ssid(body['ssid']), _psk(body['psk']))


WIFI_STAGES = ('SWITCHING', 'JOINED', 'RETURNED')
WIFI_REASONS = ('NETWORK_NOT_FOUND', 'AUTH_FAILED', 'TIMEOUT', 'SERVER_UNREACHABLE',
                'QR_EXPIRED', 'QR_REUSED', 'QR_INVALID')
# nmcli exit codes: 3 timeout, 4 activation failed (wrong password is the usual case), 10 no such AP/device.
NMCLI_REASON = {10: 'NETWORK_NOT_FOUND', 4: 'AUTH_FAILED', 3: 'TIMEOUT'}


class WifiSwitchFailed(RuntimeError):
    def __init__(self, message, reason=None):
        super().__init__(message)
        self.reason = reason


CONNECT_TIMEOUT_S = 12   # nmcli --wait 10 plus margin
ONLINE_TIMEOUT_S = 5     # `online(timeout=...)` must give up by then
ROLLBACK_TIMEOUT_S = 10  # back on the hotspot well inside 30 s of the failure
UUID_LIST = ['nmcli', '-t', '-f', 'UUID', 'connection', 'show']


def _uuids(runner):
    try:
        rc, out = runner(UUID_LIST, timeout=3)
    except Exception:
        return None
    return {line.strip() for line in out.splitlines() if line.strip()} if rc == 0 else None


def join_wifi(ssid, psk, *, runner, online, clock=time.monotonic):
    """Move to the field Wi-Fi with nmcli; on any failure delete only the profile this call made
    (by UUID, so a saved profile with the same name stays) and bring the previous Wi-Fi (the Go2
    hotspot) back up. `runner(argv, *, input, timeout) -> (rc, stdout)`; `online(*, timeout) -> bool`.
    After the failure: UUID list 3 + delete 3 + up 10 = 16 s at most, inside 30 s.
    The password goes on stdin (`--ask`), never in argv, so it is not visible in the process list."""
    _ssid(ssid), _psk(psk)
    rc, out = runner(['nmcli', '-t', '-f', 'NAME,TYPE', 'connection', 'show', '--active'], timeout=5)
    previous = next((line.rsplit(':', 1)[0].replace('\\:', ':') for line in out.splitlines()
                     if rc == 0 and line.endswith(':802-11-wireless')), None)
    if previous is None:
        raise WifiSwitchFailed('no active Wi-Fi to return to; not switching', 'NETWORK_NOT_FOUND')
    before = _uuids(runner)
    started = clock()
    try:
        rc, _ = runner(['nmcli', '--wait', '10', '--ask', 'device', 'wifi', 'connect', ssid],
                       input=psk + '\n', timeout=CONNECT_TIMEOUT_S)
    except Exception:
        rc = 3
    if rc == 0 and clock() - started > CONNECT_TIMEOUT_S + 1:
        rc = 3
    reason = None if rc == 0 else NMCLI_REASON.get(rc, 'TIMEOUT')
    if reason is None:
        asked = clock()
        try:
            reason = None if online(timeout=ONLINE_TIMEOUT_S) else 'SERVER_UNREACHABLE'
        except Exception:
            reason = 'SERVER_UNREACHABLE'
        if clock() - asked > ONLINE_TIMEOUT_S + 1:
            reason = 'SERVER_UNREACHABLE'
    if reason is None:
        return
    after = _uuids(runner)
    made = sorted(after - before) if before is not None and after is not None else []
    for argv in [['nmcli', 'connection', 'delete', 'uuid', u] for u in made] + [
            ['nmcli', '--wait', '8', 'connection', 'up', 'id', previous]]:
        try:
            runner(argv, timeout=ROLLBACK_TIMEOUT_S if 'up' in argv else 3)
        except Exception:
            pass
    raise WifiSwitchFailed('field Wi-Fi failed; returned to the previous Wi-Fi', reason)


def read_offer_qr_from_front_camera():
    """Contract only. Reading the phone QR with the Go2 front camera waits for an on-site check."""
    raise NotImplementedError('front camera QR reading is not built (u08, on-site check first)')


class Pairing:
    def __init__(self, server, *, post=None, wall=time.time):
        self.server = origin(server)
        self.wall = wall
        self._post = post or self._http
        self._id = self._secret = None
        self.code = None
        self.expires_at = None

    def _http(self, path, body):
        request = Request(self.server+path, json.dumps(body).encode(),
                          {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}, method='POST')
        # No inherited proxy and no redirect can carry the one-time secret elsewhere.
        with build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=5) as response:
            payload = response.read(8193)
            if response.status == 204:
                return {}
            if len(payload) > 8192:
                raise ValueError('pairing response exceeds limit')
            value = json.loads(payload)
            if not isinstance(value, dict):
                raise ValueError('pairing object required')
            return value

    def start(self, serial):
        value = self._post('/api/v1/pairing/start', {'model': 'unitree_go2', 'robot_serial': serial})
        pairing_id = str(UUID(value['pairing_id']))
        code, secret = value['code'], value['poll_secret']
        expires = timestamp(value['expires_at'])
        now = self.wall()
        if (not isinstance(code, str) or len(code) != 6 or not code.isascii() or not code.isdigit()
                or not isinstance(secret, str) or not 32 <= len(secret) <= 256
                or not now < expires <= now+600+SERVER_CLOCK_SKEW_S):
            raise ValueError('invalid pairing response')
        self._id, self._secret, self.code, self.expires_at = pairing_id, secret, code, expires

    def claim_offer(self, qr_text, serial):
        """Claim the phone-shown offer; the poll secret arrives only in this reply."""
        value = self._post('/api/v1/pairing/offer/claim',
                           {'code': offer_code(qr_text), 'robot_serial': serial})
        pairing_id = str(UUID(value['pairing_id']))
        secret = value['poll_secret']
        expires = timestamp(value['expires_at'])
        now = self.wall()
        if (not isinstance(secret, str) or not 32 <= len(secret) <= 256
                or not now < expires <= now+600+SERVER_CLOCK_SKEW_S):
            raise ValueError('invalid offer claim response')
        self._id, self._secret, self.code, self.expires_at = pairing_id, secret, None, expires

    def report_wifi(self, code, stage, reason=None):
        """Best effort: tell the app how the field Wi-Fi move went. False if the server is not reachable."""
        if (not OFFER_CODE.fullmatch(code) or stage not in WIFI_STAGES
                or (stage == 'RETURNED') != (reason in WIFI_REASONS)):
            raise ValueError('invalid Wi-Fi report')
        try:
            self._post('/api/v1/pairing/offer/wifi', {'code': code, 'stage': stage, **({'reason': reason} if reason else {})})
        except (OSError, ValueError):
            return False
        return True

    def poll(self, serial):
        if self._secret is None or self.wall() >= self.expires_at:
            self.clear()
            raise PermissionError('pairing expired or consumed')
        value = self._post(f'/api/v1/pairing/{self._id}/poll', {'poll_secret': self._secret})
        state = value.get('state')
        if state == 'waiting':
            return None
        self.clear()
        if state != 'paired':
            raise PermissionError('pairing no longer available')
        credentials = Credentials(value['robot_id'], serial, value['agent_token'], value['agent_ws_url'])
        if ws_origin(credentials.agent_ws_url) != self.server:
            raise PermissionError('agent endpoint must share pairing server origin')
        return credentials

    def clear(self):
        self._id = self._secret = self.code = self.expires_at = None
