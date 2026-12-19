"""Read the site's NetworkManager scan without fetching saved profiles."""
import os
import re
import subprocess
from threading import Lock

from apps.contracts.models import NearbyWifiNetwork

_scan_lock = Lock()


def parse_networks(output: str) -> list[NearbyWifiNetwork]:
    strongest: dict[str, NearbyWifiNetwork] = {}
    for row in output.split('\n'):
        # SSID is last, so its escaped colons never split a field.
        parts = row.split(':', 2)
        if len(parts) != 3:
            continue
        signal, security, escaped = parts
        ssid = re.sub(r'\\([:\\])', r'\1', escaped)
        if (not signal.isascii() or not signal.isdecimal() or len(signal) > 3
                or int(signal) > 100 or not ssid or ssid.startswith('-')
                or re.search(r'[\x00-\x1f\x7f\ufffd]', ssid) or len(ssid.encode()) > 32):
            continue
        candidate = NearbyWifiNetwork(ssid=ssid, signal=int(signal), locked=security not in ('', '--'))
        previous = strongest.get(ssid)
        if previous is None or candidate.signal > previous.signal:
            strongest[ssid] = candidate
    return sorted(strongest.values(), key=lambda item: (-item.signal, item.ssid))


def nearby_wifi() -> list[NearbyWifiNetwork]:
    # A refresh in one pairing dialog should not start competing radio scans.
    if not _scan_lock.acquire(blocking=False):
        return []
    try:
        result = subprocess.run(
            ('nmcli', '--terse', '--escape', 'yes', '--fields', 'SIGNAL,SECURITY,SSID',
             'device', 'wifi', 'list', '--rescan', 'auto'),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True,
            encoding='utf-8', errors='replace', timeout=15,
            env={**os.environ, 'LC_ALL': 'C.UTF-8'},
        )
        return parse_networks(result.stdout)
    except (OSError, subprocess.SubprocessError):
        return []
    finally:
        _scan_lock.release()
