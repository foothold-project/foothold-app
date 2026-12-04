"""Bounded pairing HTTP transport; secrets never enter URLs, reprs or errors."""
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
        raise WifiSwitchFailed('no active Wi-Fi to return to; not switching', 'NETWORK_NOT_FOUND', returned=False)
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
        raise WifiSwitchFailed('setup QR is for the other kind of robot', 'QR_INVALID')
    if not qr.wifi_only:
        say('qr-seen')
    token = credentials.agent_token if credentials is not None else None
    pairing = (pairing_factory or Pairing)(qr.server)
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


def _qr_diag(frames, none, bad, noqr, other, size, mean):
    """QR 내용은 적지 않는다 (1 회용 코드 · Wi-Fi 비밀번호). 셈 · 그림 크기 · 밝기 평균만."""
    if frames == 0:
        why = '앞 카메라 프레임 없음 (VideoClient 응답 없음: DDS NIC · 본체 videohub 확인)'
    elif other:
        why = 'QR 은 보이나 FOOTHOLD QR 이 아님'
    elif bad == frames:
        why = '프레임을 그림으로 풀지 못함'
    elif mean is not None and mean < 40:
        why = '그림이 너무 어두움 (폰 밝기 최대)'
    elif mean is not None and mean > 215:
        why = '그림이 너무 밝음 (폰 화면 반사 · 각도)'
    else:
        why = 'QR 을 찾지 못함 (폰을 30~50 cm · 정면 · 화면 밝기 최대)'
    return (f'앞 카메라 QR: {why} · 프레임 {frames} · 빈 응답 {none} · 풀기 실패 {bad} · QR 없음 {noqr} · 다른 QR {other}'
            + (f' · {size[0]}x{size[1]} 밝기 {mean:.0f}' if size else ''))


def read_offer_qr_from_front_camera(*, frame_source, timeout=30, report=None, clock=time.monotonic):
    """Read a setup (foothold-setup:) or phone offer (foothold-offer:) QR from encoded images supplied as
    frame_source(timeout=seconds). report(line) gets a one-line reading summary every QR_DIAG_S (default: log)."""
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
        counts = dict(frames=0, none=0, bad=0, noqr=0, other=0)
        shape, errors = [None, None], [None]
        next_diag = clock() + QR_DIAG_S

        def diag(force=False):
            nonlocal next_diag
            if force or clock() >= next_diag:
                next_diag = clock() + QR_DIAG_S
                try:
                    report(_qr_diag(counts['frames'], counts['none'], counts['bad'], counts['noqr'], counts['other'],
                                    shape[0], shape[1]) + (f' · 오류 {errors[0]}' if errors[0] else ''))
                except Exception:
                    pass
                for k in counts:
                    counts[k] = 0
                errors[0] = None
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                data = frame_source(timeout=remaining)
            except Exception as error:  # SDK 예외 내용은 적지 않고 종류만 (diag 줄 끝에)
                errors[0] = type(error).__name__
                data = None
                time.sleep(max(0, min(1.0, deadline - time.monotonic())))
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
                    seen = False
                    for detector in detectors:
                        try:
                            decoded, _, _ = detector.detectAndDecode(image)
                        except (UnicodeDecodeError, cv2.error):
                            decoded = ''
                        if decoded.startswith(QR_PREFIXES):
                            return decoded if time.monotonic() < deadline else None
                        seen = seen or bool(decoded)
                    counts['other' if seen else 'noqr'] += 1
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
        headers = {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}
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
