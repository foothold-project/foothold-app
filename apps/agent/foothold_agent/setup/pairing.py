"""Bounded pairing HTTP transport; secrets never enter URLs, reprs or errors."""
from foothold_agent import USER_AGENT
import base64
import binascii
from concurrent.futures import Future
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import dataclass, field
from datetime import datetime
import logging
import json
import math
import re
import secrets
import socket
import subprocess
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from uuid import UUID

from foothold_agent.go2_direct.approval import SERVER_CLOCK_SKEW_S
from .storage import Credentials

log = logging.getLogger(__name__)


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
INSTALL_TICKET = re.compile(r'[A-Za-z0-9_-]{32}')


def take_install_ticket(path):
    """설치 = 등록 (팀장 12/04 19:10): 설치 스크립트가 남긴 1 회용 등록 표. 읽으면 바로 지운다 (서버도 한 번만 받음).
    없거나 형식이 틀리면 None. 표 원문은 로그에 찍지 않는다."""
    try:
        text = path.read_text().strip()
    except OSError:
        return None
    try:
        path.unlink()
    except OSError:
        pass
    return text if INSTALL_TICKET.fullmatch(text) else None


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
    wifi_only: bool = False  # an already registered robot only moves its Wi-Fi (no claim)


def build_setup_qr(setup, *, server, psk):
    """Reference for the phone: server-given `setup` fields + its own origin + the typed password.
    The password is added on the phone only, so it never passes through the server."""
    if setup.get('v') != 1 or setup.get('scheme') != SETUP_PREFIX:
        raise ValueError('unknown setup QR version')
    body = {'v': 1, 'server': origin(server), 'code': setup['code'], 'ssid': _ssid(setup['ssid']), 'psk': _psk(psk),
            **({'wifi_only': True} if setup.get('wifi_only') is True else {})}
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
    if (not isinstance(body, dict) or set(body) - {'wifi_only'} != SETUP_KEYS or body['v'] != 1
            or body.get('wifi_only', True) is not True):
        raise ValueError('unknown setup QR version')
    code = body['code']
    if not isinstance(code, str) or not OFFER_CODE.fullmatch(code):
        raise ValueError('invalid offer code')
    if not isinstance(body['server'], str):
        raise ValueError('invalid server')
    return SetupQr(origin(body['server']), code, _ssid(body['ssid']), _psk(body['psk']), 'wifi_only' in body)


WIFI_STAGES = ('SWITCHING', 'JOINED', 'RETURNED')
WIFI_REASONS = ('NETWORK_NOT_FOUND', 'AUTH_FAILED', 'TIMEOUT', 'SERVER_UNREACHABLE',
                'QR_EXPIRED', 'QR_REUSED', 'QR_INVALID', 'WIFI_TOOL_FAILED')
# nmcli exit codes: 3 timeout, 4 activation failed (wrong password is the usual case), 10 no such AP/device.
NMCLI_REASON = {10: 'NETWORK_NOT_FOUND', 4: 'AUTH_FAILED', 3: 'TIMEOUT'}


class WifiSwitchFailed(RuntimeError):
    def __init__(self, message, reason=None, returned=True):
        super().__init__(message)
        self.reason = reason
        self.returned = returned  # False: the previous Wi-Fi did not come back (do not report RETURNED)


CONNECT_TIMEOUT_S = 12   # nmcli --wait 10 plus margin
ONLINE_TIMEOUT_S = 5     # `online(timeout=...)` must give up by then
ROLLBACK_TIMEOUT_S = 10  # back on the hotspot well inside 30 s of the failure
PROFILE_LIST = ['nmcli', '-t', '-f', 'UUID,NAME', 'connection', 'show']
ACTIVE_LIST = ['nmcli', '-t', '-f', 'UUID,TYPE,DEVICE', 'connection', 'show', '--active']


def _profiles(runner):
    """Saved profiles {uuid: name}, or None when nmcli cannot list them. -t escapes ':' in names as '\\:'."""
    try:
        rc, out = runner(PROFILE_LIST, timeout=3)
    except Exception:
        return None
    if rc != 0:
        return None
    found = {}
    for line in out.splitlines():
        uuid, _, name = line.strip().partition(':')
        if uuid:
            found[uuid] = name.replace('\\:', ':')
    return found


def _active_wifis(runner, timeout=5):
    """Every active Wi-Fi profile as [(uuid, device), ...]; [] when none or nmcli fails."""
    try:
        rc, out = runner(ACTIVE_LIST, timeout=timeout)
    except Exception:
        return []
    found = []
    for line in out.splitlines() if rc == 0 else ():
        uuid, kind, device = (line.strip().split(':') + ['', ''])[:3]
        if uuid and kind == '802-11-wireless':
            found.append((uuid, device))
    return found


def _active_wifi(runner, timeout=5):
    """The active Wi-Fi profile as (uuid, device), or None."""
    return next(iter(_active_wifis(runner, timeout)), None)


def join_wifi(ssid, psk, *, runner, online, clock=time.monotonic):
    """Move to the field Wi-Fi with nmcli; on any failure delete only the profile this call made
    (by UUID: new since the switch and carrying this call's own `foothold-setup-<hex>` name, so a saved
    profile with the SSID's name and any profile something else made meanwhile, same SSID or not, all stay) and bring the previous Wi-Fi (the Go2 hotspot, kept by
    UUID and device) back up, then check it is active again. `runner(argv, *, input, timeout) -> (rc, stdout)`;
    `online(*, timeout) -> bool`. After the failure: list 3 + delete 3 + up 10 + check 3 = 19 s at most.
    The password goes on stdin (`--ask`), never in argv, so it is not visible in the process list.
    If the saved profiles cannot be listed first, it does not switch at all (WIFI_TOOL_FAILED); if they
    cannot be listed after a failure, nothing is deleted. Returns `undo() -> bool` (True when the previous
    Wi-Fi is active again) for a later step that fails."""
    _ssid(ssid), _psk(psk)
    previous = _active_wifi(runner)
    if previous is None:
        # register-1205 B: nothing was changed, so the robot is where it was (returned). The app gets RETURNED with
        # the reason instead of a SWITCHING that never ends (it waited 5 minutes on 「인식 기다리는 중」).
        raise WifiSwitchFailed('no active Wi-Fi to return to; not switching', 'NETWORK_NOT_FOUND')
    before = _profiles(runner)
    if before is None:
        raise WifiSwitchFailed('cannot list saved Wi-Fi profiles; not switching', 'WIFI_TOOL_FAILED')

    # Codex 15:45: the profile this attempt makes carries a name nothing else uses, so a same-SSID profile
    # another tool adds during the switch (new UUID, name "<ssid>" or "<ssid> 1") is never taken for ours.
    tag = 'foothold-setup-' + secrets.token_hex(4)

    def undo():
        after = _profiles(runner)
        made = sorted(u for u, name in (after or {}).items() if u not in before and name == tag)
        for u in made:
            try:
                runner(['nmcli', 'connection', 'delete', 'uuid', u], timeout=3)
            except Exception:
                pass
        up = ['nmcli', '--wait', '8', 'connection', 'up', 'uuid', previous[0]]
        if previous[1]:
            up += ['ifname', previous[1]]
        try:
            rc, _ = runner(up, timeout=ROLLBACK_TIMEOUT_S)
        except Exception:
            rc = 3
        # Codex 15:45: back means the previous profile is active on the device it was on, not just anywhere.
        back = rc == 0 and any(u == previous[0] and (not previous[1] or d == previous[1])
                               for u, d in _active_wifis(runner, timeout=3))
        if not back:
            log.warning('previous Wi-Fi did not come back (nmcli up rc=%s)', rc)
        return back
    started = clock()
    try:
        rc, _ = runner(['nmcli', '--wait', '10', '--ask', 'device', 'wifi', 'connect', ssid, 'name', tag],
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
        return undo
    if undo():
        raise WifiSwitchFailed('field Wi-Fi failed; returned to the previous Wi-Fi', reason)
    raise WifiSwitchFailed('field Wi-Fi failed; the previous Wi-Fi did not come back', reason, returned=False)


def nmcli_runner(argv, *, input=None, timeout):
    """The real `runner` for join_wifi: no shell, bounded, output kept local."""
    done = subprocess.run(argv, input=input, capture_output=True, text=True, timeout=timeout, check=False)
    return done.returncode, done.stdout


def server_online(server):
    """The real `online` for join_wifi: can a TCP connection reach the server origin in time?"""
    parsed = urlsplit(origin(server))
    port = parsed.port or (443 if parsed.scheme == 'https' else 80)

    def online(*, timeout):
        try:
            socket.create_connection((parsed.hostname, port), timeout=timeout).close()
        except OSError:
            return False
        return True
    return online


def setup_with_qr(read_qr, *, serial, runner, online_for, pairing_factory=None, credentials=None,
                  server=None, clock=time.monotonic, say=lambda cue: None):
    """Install/register step (wifiqr-1202 N3): read the setup QR, move to the field Wi-Fi, then claim the
    offer and report progress. A robot that already has `credentials` only moves its Wi-Fi (no claim, so no
    new pairing and no token change). A QR for another server than `server` (or the saved one) is refused
    before any network change. `online_for(server)` gives join_wifi's `online`. Returns the claimed Pairing to
    poll (its `wifi_undo()` returns to the previous Wi-Fi if the poll or save later fails), or None for a
    Wi-Fi-only move. Any failure here after the move returns to the previous Wi-Fi; raises WifiSwitchFailed
    with the reason (`returned` False when the previous Wi-Fi did not come back). Reports are best effort and never carry the password.
    `say(cue)` speaks one fixed line (voice.runner.SETUP_CUES) at each moment; it never gets QR contents."""
    try:
        text = read_qr()
        if (isinstance(text, str) and text.startswith(OFFER_PREFIX) and credentials is None
                and server is not None):
            return _claim_offer_qr(text, server, serial, pairing_factory or Pairing, say)
        qr = parse_setup_qr(text)
    except ValueError:
        say('qr-failed')
        log.warning('읽은 QR 을 쓰지 못함 (FOOTHOLD 설치 · 등록 QR 형식 아님)')
        raise WifiSwitchFailed('setup QR unreadable', 'QR_INVALID') from None
    expected = server or (ws_origin(credentials.agent_ws_url) if credentials is not None else None)
    if expected is not None and expected != qr.server:
        say('qr-failed')
        # 서버 주소는 비밀이 아니다. 폰 웹 주소 (QR 안) 와 로봇 --server 가 다르면 여기서 막힌다 (12/04 진단).
        log.warning('설치 QR 의 서버 %s 가 이 로봇의 서버 %s 와 다름: 같은 주소로 연 웹에서 QR 을 만드세요', qr.server, expected)
        raise WifiSwitchFailed('setup QR is for another server', 'QR_INVALID')
    if qr.wifi_only != (credentials is not None):
        # Review W4: a registered robot takes only a Wi-Fi-only QR, a new robot only a registration QR.
        log.warning('설치 QR 종류가 맞지 않음 (등록 QR 은 새 로봇만 · Wi-Fi 옮기기 QR 은 등록된 로봇만)')
        say('qr-failed')
        if not qr.wifi_only:
            # register-1205 D: a registered robot shown a registration QR tells the app why (it waited 2 minutes on
            # 「로봇이 QR을 읽지 못했어요」). Best effort, no token, no network change, no claim.
            (pairing_factory or Pairing)(qr.server).report_wifi(qr.code, 'RETURNED', 'QR_INVALID')
        raise WifiSwitchFailed('setup QR is for the other kind of robot', 'QR_INVALID')
    if not qr.wifi_only:
        say('qr-seen')
    token = credentials.agent_token if credentials is not None else None
    pairing = (pairing_factory or Pairing)(qr.server)
    if credentials is None and _active_wifi(runner) is None and _reachable(online_for(qr.server)):
        # register-1205 A: a wired robot (no active Wi-Fi, server already reachable, e.g. Go2 EDU Jetson on LAN) cannot
        # move Wi-Fi (join_wifi refuses: nothing to return to) and needs not. Claim directly, as _claim_offer_qr does.
        log.warning('켜진 Wi-Fi 가 없고 서버에 닿아 Wi-Fi 를 옮기지 않고 등록합니다 (유선)')
        try:
            pairing.claim_offer(OFFER_PREFIX + qr.code, serial)
        except HTTPError as error:
            reason = 'QR_EXPIRED' if error.code == 404 else 'SERVER_UNREACHABLE'
            say('pair-failed')
            pairing.report_wifi(qr.code, 'RETURNED', reason)
            raise WifiSwitchFailed('claim refused (wired)', reason) from None
        except (OSError, ValueError, KeyError):
            say('pair-failed')
            pairing.report_wifi(qr.code, 'RETURNED', 'SERVER_UNREACHABLE')
            raise WifiSwitchFailed('claim failed (wired)', 'SERVER_UNREACHABLE') from None
        pairing.wifi_undo = lambda: True
        return pairing
    pairing.report_wifi(qr.code, 'SWITCHING', token=token)
    say('wifi-connecting')
    try:
        undo = join_wifi(qr.ssid, qr.psk, runner=runner, online=online_for(qr.server), clock=clock)
    except WifiSwitchFailed as error:
        say('wifi-failed')
        if error.returned:  # never report RETURNED for a Wi-Fi that did not come back
            pairing.report_wifi(qr.code, 'RETURNED', error.reason, token=token)
        raise
    say('wifi-ok')
    pairing.report_wifi(qr.code, 'JOINED', token=token)
    if credentials is not None:
        return None
    try:
        pairing.claim_offer(OFFER_PREFIX + qr.code, serial)
    except HTTPError as error:
        # Review W5: report while still on the field Wi-Fi. On 404 the server keeps the QR_EXPIRED or
        # QR_REUSED it already wrote (the robot cannot tell which). Any other refusal (429 capacity, 5xx)
        # is SERVER_UNREACHABLE: the server did not take the robot, and the app's retry is the same.
        reason = 'QR_EXPIRED' if error.code == 404 else 'SERVER_UNREACHABLE'
        say('pair-failed')
        raise _undone(undo, pairing, qr.code, 'claim refused', reason) from None
    except (OSError, ValueError, KeyError):
        say('pair-failed')
        raise _undone(undo, pairing, qr.code, 'claim failed', 'SERVER_UNREACHABLE') from None
    pairing.wifi_undo = undo
    return pairing


def _claim_offer_qr(text, server, serial, factory, say):
    """12/04 18:45 (조선대 Go2 EDU): 폰 등록 QR `foothold-offer:<code>` (와이파이 건너뛰기 · PC 가 보낸 QR) 은 Wi-Fi 를
    옮기지 않고 이미 닿는 서버 (--server) 에 바로 claim 한다. 앞 판은 foothold-setup: 만 받아 이 QR 을 말없이 버렸다.
    거절 · 끊김은 returned=True 로 올려 --wait-qr 가 다시 기다리게 한다 (Wi-Fi 는 그대로)."""
    offer_code(text)  # ValueError -> qr-failed
    say('qr-seen')
    pairing = factory(server)
    try:
        pairing.claim_offer(text, serial)
    except HTTPError as error:
        say('pair-failed')
        log.warning('등록 QR claim 거절 (HTTP %s)', error.code)
        raise WifiSwitchFailed('offer claim refused', 'QR_EXPIRED' if error.code == 404 else 'SERVER_UNREACHABLE') from None
    except (OSError, ValueError, KeyError) as error:
        say('pair-failed')
        log.warning('등록 QR claim 실패 (%s)', type(error).__name__)
        raise WifiSwitchFailed('offer claim failed', 'SERVER_UNREACHABLE') from None
    log.warning('등록 QR 을 읽고 서버에 claim 했습니다 (등록 확정 기다림)')
    return pairing


def _reachable(online):
    """online(timeout=...) within its limit; any error is 'no'."""
    try:
        return online(timeout=ONLINE_TIMEOUT_S) is True
    except Exception:
        return False


def _undone(undo, pairing, code, what, reason):
    """Return to the previous Wi-Fi, then report RETURNED only when that return was confirmed (Codex 15:45:
    it used to be reported before the return, so a failed return was still reported as returned)."""
    if undo():
        pairing.report_wifi(code, 'RETURNED', reason)
        return WifiSwitchFailed(what + '; returned to the previous Wi-Fi', reason)
    return WifiSwitchFailed(what + '; the previous Wi-Fi did not come back', reason, returned=False)


VIDEO_RECREATE_S = 10.0


def front_camera_frame(subscriptions, *, timeout):
    """Get a Go2 front-camera JPEG on the DDS participant already started by setup."""
    from foothold_agent.go2_direct.sdk import SDK_TIMEOUT_S

    deadline = time.monotonic() + timeout
    lock = subscriptions.video_lock
    if not lock.acquire(timeout=timeout):
        return None
    try:
        if subscriptions.video_client is None:
            from unitree_sdk2py.go2.video.video_client import VideoClient

            client = VideoClient()
            client.SetTimeout(SDK_TIMEOUT_S)
            client.Init()
            subscriptions.video_client = client
        client = subscriptions.video_client
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        client.SetTimeout(min(remaining, SDK_TIMEOUT_S))
        try:
            code, data = client.GetImageSample()
        finally:
            client.SetTimeout(SDK_TIMEOUT_S)
        if code == 0 and data is not None:
            subscriptions.video_failed_since = None
            return bytes(data)
        # 12/04 조선대 EDU: 프레임을 몇 장 준 뒤 「[ClientStub] send request error」 만 이어짐. unitree_sdk2py 는 요청 토픽의
        # 받는 쪽 (본체 videohub) 이 안 보이면 (publication_matched_count 0) 0.1 s 기다린 뒤 이 줄을 찍는다. 이어지면 손님을
        # 새로 만들어 다시 맞춰 본다 (VIDEO_RECREATE_S 마다 한 번). DDS 공장은 프로세스에 하나라 다시 만들지 못한다.
        now = time.monotonic()
        since = getattr(subscriptions, 'video_failed_since', None)
        if since is None:
            subscriptions.video_failed_since = now
        elif now - since >= VIDEO_RECREATE_S:
            subscriptions.video_client = None
            subscriptions.video_failed_since = None
            log.warning('앞 카메라 요청이 %.0f 초 동안 실패 (마지막 코드 %s): 카메라 손님을 다시 만듭니다. 이어지면 본체 '
                        'videohub · 랜선 (DDS) 을 의심하고 에이전트를 다시 켜세요', VIDEO_RECREATE_S, code)
        return None
    finally:
        lock.release()


QR_DIAG_S = 15.0  # 이만큼마다 앞 카메라 QR 읽기 형편을 한 줄로 (현민 12/04: 왜 안 읽히는지 기록 · 상태 화면에서 바로)
QR_PREFIXES = (SETUP_PREFIX, OFFER_PREFIX)


QR_SMALL_AREA = .015  # 보인 QR 넓이가 프레임의 이만큼 아래면 「조금 더 가까이」 (1920x1080 에서 변 약 175 픽셀)


def _qr_diag(frames, none, bad, noqr, other, size, mean, seen=0, small=False):
    """(한 줄, 말 이름 또는 None). QR 내용은 적지 않는다 (1 회용 코드 · Wi-Fi 비밀번호). 셈 · 그림 크기 · 밝기만."""
    if frames == 0:
        why, cue = '앞 카메라 프레임 없음 (VideoClient 응답 없음: DDS NIC · 본체 videohub 확인)', 'camera-retry'
    elif other:
        why, cue = 'QR 은 보이나 FOOTHOLD QR 이 아님', 'qr-other'
    elif bad == frames:
        why, cue = '프레임을 그림으로 풀지 못함', 'camera-retry'
    elif seen and small:
        why, cue = 'QR 이 보이나 작아서 못 읽음 (폰을 더 가까이)', 'qr-closer'
    elif seen:
        why, cue = 'QR 이 보이나 읽지 못함 (흔들림 · 반사 · 폰 밝기 최대 · Wi-Fi 없는 등록 QR 이 덜 빽빽함)', 'qr-unread'
    elif mean is not None and mean < 40:
        why, cue = '그림이 너무 어두움 (폰 밝기 최대)', 'qr-none'
    elif mean is not None and mean > 215:
        why, cue = '그림이 너무 밝음 (폰 화면 반사 · 각도)', 'qr-none'
    else:
        why, cue = 'QR 을 찾지 못함 (폰을 30~50 cm · 정면 · 화면 밝기 최대)', 'qr-none'
    return (f'앞 카메라 QR: {why} · 프레임 {frames} · 빈 응답 {none} · 풀기 실패 {bad} · QR 없음 {noqr} · 보이나 못 읽음 {seen}'
            f' · 다른 QR {other}' + (f' · {size[0]}x{size[1]} 밝기 {mean:.0f}' if size else '')), cue


def _crop(image, part):
    h, w = image.shape[:2]
    ch, cw = int(h * part), int(w * part)
    y, x = (h - ch) // 2, (w - cw) // 2
    return image[y:y + ch, x:x + cw]


def _qr_variants(cv2):
    """원본에서 못 찾으면 프레임마다 QR_EXTRA_PER_FRAME 개씩 돌아가며 해 보는 손질 (12/04 19:08 현민 EDU: 1920x1080 ·
    밝기 95~115 · 프레임은 오는데 QR 없음 전부). 폰 화면 모아레는 살짝 흐리기로, 작은 QR 은 가운데 자르기 · 확대로."""
    def resize(width):
        return lambda g: cv2.resize(g, (width, int(g.shape[0] * width / g.shape[1])), interpolation=cv2.INTER_AREA)

    def clahe(g):
        return cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8)).apply(g)

    def adaptive(g):
        return cv2.adaptiveThreshold(cv2.GaussianBlur(g, (5, 5), 0), 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                     cv2.THRESH_BINARY, 51, 5)

    def up(g, part):
        c = _crop(g, part)
        return cv2.resize(c, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    return [
        ('1280', resize(1280)),
        ('crop1/2', lambda g: _crop(g, .5)),
        ('960', resize(960)),
        ('blur', lambda g: cv2.GaussianBlur(g, (5, 5), 1.2)),
        ('crop1/3x2', lambda g: up(g, 1 / 3)),
        ('clahe', lambda g: clahe(cv2.GaussianBlur(resize(1280)(g), (3, 3), 0))),
        ('adaptive', lambda g: adaptive(resize(1280)(g))),
        ('crop1/2x2', lambda g: up(g, .5)),
        ('invert', lambda g: 255 - resize(1280)(g)),
        ('crop1/2clahe', lambda g: clahe(_crop(g, .5))),
    ]


QR_EXTRA_PER_FRAME = 3  # 원본 다음에 한 프레임에서 해 보는 손질 수 (Jetson 부하 · 15 fps 로 1 초에 손질 전부 한 번 넘게)


def decode_qr_frame(image, step, detectors, cv2, variants=None, extra=QR_EXTRA_PER_FRAME):
    """회색 프레임 하나 → (FOOTHOLD QR 글 또는 None, 'other' | 'seen' | None, 보인 QR 넓이 비율 또는 None).
    seen: 꼭짓점은 찾았는데 풀지 못함. step 이 바뀌면 다른 손질을 해 본다."""
    variants = variants if variants is not None else _qr_variants(cv2)
    tries = [('orig', lambda g: g)] + [variants[(step * extra + i) % len(variants)] for i in range(min(extra, len(variants)))]
    kind, area, quad = None, None, None
    for label, make in tries:
        try:
            img = make(image)
        except cv2.error:
            continue
        for detector in detectors:
            try:
                text, points, _ = detector.detectAndDecode(img)
            except (UnicodeDecodeError, cv2.error):
                text, points = '', None
            if text and text.startswith(QR_PREFIXES):
                return text, None, None, None
            if text:
                kind = 'other'
            elif points is not None and len(points) and kind is None:
                kind = 'seen'
                found_quad = points.reshape(-1, 2).astype('float32')
                if label == 'orig':
                    quad = found_quad  # 원본 좌표일 때만 위치 안내에 쓴다
                try:
                    area = float(abs(cv2.contourArea(found_quad))) / (img.shape[0] * img.shape[1])
                except cv2.error:
                    area = None
                found = _decode_around(img, found_quad, detectors, cv2)
                if found:
                    return found, None, None, None
    return None, kind, area, quad


def _screen_box(image, cv2):
    """QR 을 못 찾았을 때 폰 화면 · QR 후보 네모 (밝은 볼록 사각형) 를 윤곽으로 찾는다. 원본 좌표 4 점 또는 None."""
    import numpy as np
    h, w = image.shape[:2]
    k = 640 / w
    small = cv2.resize(image, (640, int(h * k)), interpolation=cv2.INTER_AREA)
    edges = cv2.Canny(cv2.GaussianBlur(small, (5, 5), 0), 40, 120)
    edges = cv2.dilate(edges, None)
    contours, _ = cv2.findContours(edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    best, best_area = None, small.shape[0] * small.shape[1] * .004
    base = float(small.mean())
    for c in contours:
        area = cv2.contourArea(c)
        if area < best_area:
            continue
        approx = cv2.approxPolyDP(c, .04 * cv2.arcLength(c, True), True)
        if len(approx) != 4 or not cv2.isContourConvex(approx):
            continue
        x, y, bw, bh = cv2.boundingRect(approx)
        if not .5 < bw / max(bh, 1) < 2.0:
            continue
        mask = np.zeros(small.shape, np.uint8)
        cv2.drawContours(mask, [approx], -1, 255, -1)
        inside = cv2.mean(small, mask=mask)[0]
        std = cv2.meanStdDev(small, mask=mask)[1][0][0]
        if inside < base + 15 and std < 50:  # 밝은 화면이거나 흑백 무늬 (QR) 가 센 곳만
            continue
        best, best_area = approx.reshape(-1, 2).astype('float32') / k, area
    return best


QR_HINT_S = 4.0  # 위치 안내 말 간격 (팀장 19:13 「3~5 초」). 같은 말 쉼은 setup.__main__.QR_CUE_GAP_S


def qr_hint(image, quad, cv2):
    """못 읽은 프레임에서 사람에게 할 말 하나 (팀장 12/04 19:13). quad: 찾은 QR 꼭짓점 (원본 좌표) 또는 None.
    왼쪽 · 오른쪽은 로봇을 마주 본 사람 쪽 (카메라 그림이 거울상이 아니라는 가정, 실기 미확인)."""
    if quad is None:
        quad = _screen_box(image, cv2)
    if quad is None:
        return 'qr-none'
    h, w = image.shape[:2]
    x0, y0 = quad.min(axis=0)
    x1, y1 = quad.max(axis=0)
    side = max(x1 - x0, y1 - y0) / h
    edge = .02 * h
    cut = x0 < edge or y0 < edge or x1 > w - edge or y1 > h - edge
    if side > .6 or cut and side > .3:
        return 'qr-farther'
    dx, dy = ((x0 + x1) / 2 - w / 2) / w, ((y0 + y1) / 2 - h / 2) / h
    if cut or max(abs(dx), abs(dy)) > .2:
        if abs(dy) >= abs(dx):
            return 'qr-down' if dy < 0 else 'qr-up'  # 그림 위쪽 = 너무 높음 → 내려 주세요
        return 'qr-left' if dx < 0 else 'qr-right'  # 그림 왼쪽 = 로봇 왼쪽 = 마주 본 사람의 오른쪽 → 왼쪽으로
    if side < .12:
        return 'qr-closer'
    return 'qr-blur'


def _decode_around(img, quad, detectors, cv2):
    """꼭짓점은 찾았는데 못 푼 QR: 그 둘레만 잘라 2 · 3 배로 키우고 (모듈이 2 픽셀 아래인 작은 QR) 다시 푼다."""
    x0, y0 = quad.min(axis=0)
    x1, y1 = quad.max(axis=0)
    m = max(x1 - x0, y1 - y0) * .25
    h, w = img.shape[:2]
    box = img[max(0, int(y0 - m)):min(h, int(y1 + m)), max(0, int(x0 - m)):min(w, int(x1 + m))]
    if box.size == 0:
        return None
    for fx in (2, 3):
        big = cv2.resize(box, None, fx=fx, fy=fx, interpolation=cv2.INTER_CUBIC)
        for candidate in (big, cv2.GaussianBlur(big, (0, 0), fx * .5)):
            for detector in detectors:
                try:
                    text, _, _ = detector.detectAndDecode(candidate)
                except (UnicodeDecodeError, cv2.error):
                    text = ''
                if text.startswith(QR_PREFIXES):
                    return text
    return None


def _write_debug(path, data):
    """등록 전 확인용 마지막 프레임 (현민 scp 용). 비밀 없음: 카메라 그림만. 쓰다 끊겨도 반쪽 파일이 남지 않게."""
    try:
        tmp = f'{path}.tmp'
        with open(tmp, 'wb') as f:
            f.write(data)
        import os
        os.replace(tmp, path)
    except OSError:
        pass


def read_offer_qr_from_front_camera(*, frame_source, timeout=30, report=None, clock=time.monotonic, cue=None,
                                    debug_path=None):
    """Read a setup (foothold-setup:) or phone offer (foothold-offer:) QR from encoded images supplied as
    frame_source(timeout=seconds). Every QR_DIAG_S: report(line) gets a one-line reading summary (default: log),
    cue(name) the matching short spoken line, and debug_path (if any) the latest frame as JPEG."""
    report = report or (lambda line: log.warning('%s', line))
    if not math.isfinite(timeout) or timeout < 0:
        raise ValueError('invalid front camera QR timeout')
    if timeout == 0:
        return None
    deadline = time.monotonic() + timeout
    result = Future()

    def scan():
        import cv2
        import numpy as np

        # The classic detector misses an upright, front-on phone QR (measured 12/03 with the web-made QR);
        # the ArUco-based one (OpenCV >= 4.8) reads it, so try it first and keep the classic one as fallback.
        detectors = [d() for d in (getattr(cv2, 'QRCodeDetectorAruco', None), cv2.QRCodeDetector) if d]
        counts = dict(frames=0, none=0, bad=0, noqr=0, other=0, seen=0)
        shape, errors, last = [None, None], [None], [None, None]  # last: 최근 프레임 · 가장 큰 보인 QR 넓이
        variants = _qr_variants(cv2)
        step = [int(time.monotonic() * 7) % 97]  # 다음 부름도 다른 손질부터
        next_hint = [clock() + QR_HINT_S]
        next_diag = clock() + QR_DIAG_S

        def diag(force=False):
            nonlocal next_diag
            if force or clock() >= next_diag:
                next_diag = clock() + QR_DIAG_S
                try:
                    line, name = _qr_diag(counts['frames'], counts['none'], counts['bad'], counts['noqr'],
                                          counts['other'], shape[0], shape[1], counts['seen'],
                                          last[1] is not None and last[1] < QR_SMALL_AREA)
                    report(line + (f' · 오류 {errors[0]}' if errors[0] else ''))
                    if cue is not None and name == 'camera-retry':  # 프레임이 올 때의 말은 위치 안내 (qr_hint) 몫
                        cue(name)
                    if debug_path is not None and last[0]:
                        _write_debug(debug_path, last[0])
                except Exception:
                    pass
                for k in counts:
                    counts[k] = 0
                errors[0] = last[1] = None
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                data = frame_source(timeout=remaining)
            except Exception as error:  # SDK 예외 내용은 적지 않고 종류만 (diag 줄 끝에)
                errors[0] = type(error).__name__
                data = None
                time.sleep(max(0, min(1.0, deadline - time.monotonic())))
            if time.monotonic() >= deadline:
                diag(force=counts['frames'] + counts['none'] > 0 and clock() >= next_diag)
                return None
            if not data:
                counts['none'] += 1
            else:
                counts['frames'] += 1
                image = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
                if image is None:
                    counts['bad'] += 1
                else:
                    shape[0], shape[1] = (image.shape[1], image.shape[0]), float(image.mean())
                    last[0] = data
                    decoded, kind, area, quad = decode_qr_frame(image, counts['frames'] + step[0], detectors, cv2,
                                                                variants)
                    if decoded:
                        return decoded if time.monotonic() < deadline else None
                    counts[kind or 'noqr'] += 1
                    if area is not None:
                        last[1] = max(last[1] or 0, area)
                    if cue is not None and clock() >= next_hint[0]:
                        next_hint[0] = clock() + QR_HINT_S
                        try:
                            cue('qr-other' if kind == 'other' else qr_hint(image, quad, cv2))
                        except Exception:
                            pass
            diag()
            time.sleep(max(0, min(.05, deadline - time.monotonic())))
        return None

    def read():
        try:
            result.set_result(scan())
        except Exception as error:
            # Neither image contents nor SDK exception details belong in setup status; the kind does (12/04).
            try:
                report(f'앞 카메라 QR 읽기 못 씀: {type(error).__name__} (cv2 · unitree_sdk2py VideoClient)')
            except Exception:
                pass
            result.set_exception(ValueError('front camera QR reader unavailable'))

    # Bound the caller even if native camera initialization or decoding stalls.
    # The worker checks the same deadline before requesting any further frame.
    threading.Thread(target=read, name='setup-camera-qr', daemon=True).start()
    try:
        return result.result(timeout=max(0, deadline - time.monotonic()))
    except FutureTimeoutError:
        return None


class Pairing:
    def __init__(self, server, *, post=None, wall=time.time):
        self.server = origin(server)
        self.wall = wall
        self._post = post or self._http
        self._id = self._secret = None
        self.code = None
        self.expires_at = None

    def _http(self, path, body, token=None):
        headers = {'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'User-Agent': USER_AGENT}
        if token is not None:
            headers['Authorization'] = 'Bearer ' + token
        request = Request(self.server+path, json.dumps(body).encode(), headers, method='POST')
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

    def claim_install(self, ticket, serial):
        """설치 = 등록: 설치 열쇠가 넘긴 1 회용 표로 claim. 서버가 열쇠를 낸 사람 이름으로 이미 등록했으므로 poll 만 남는다."""
        if not INSTALL_TICKET.fullmatch(ticket):
            raise ValueError('invalid install ticket')
        value = self._post('/api/v1/pairing/install/claim', {'ticket': ticket, 'robot_serial': serial})
        pairing_id = str(UUID(value['pairing_id']))
        secret = value['poll_secret']
        expires = timestamp(value['expires_at'])
        now = self.wall()
        if (not isinstance(secret, str) or not 32 <= len(secret) <= 256
                or not now < expires <= now+600+SERVER_CLOCK_SKEW_S):
            raise ValueError('invalid install claim response')
        self._id, self._secret, self.code, self.expires_at = pairing_id, secret, None, expires

    def report_wifi(self, code, stage, reason=None, *, token=None):
        """Best effort: tell the app how the field Wi-Fi move went. False if the server is not reachable."""
        if (not OFFER_CODE.fullmatch(code) or stage not in WIFI_STAGES
                or (stage == 'RETURNED') != (reason in WIFI_REASONS)):
            raise ValueError('invalid Wi-Fi report')
        try:
            body = {'code': code, 'stage': stage, **({'reason': reason} if reason else {})}
            # A Wi-Fi-only move is reported with the robot's own token (the server matches the offer's robot).
            self._post('/api/v1/pairing/offer/wifi', body, *(() if token is None else (token,)))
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
