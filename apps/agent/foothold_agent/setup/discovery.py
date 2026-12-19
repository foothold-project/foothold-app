"""Kernel metadata queries only: no interface changes, ARP, ping or port scans."""
from dataclasses import dataclass
from ipaddress import IPv4Interface, IPv4Network
import json
import os
from pathlib import Path
import re
import subprocess

ROBOT_NETWORK = IPv4Network('192.168.123.0/24')


@dataclass(frozen=True)
class NIC:
    name: str
    index: int
    mac: str
    addresses: tuple
    dds_name: str | None = None  # Windows FriendlyName; name stays socket.if_nameindex identity


def query(*args):
    # A family filter drops link_type/MAC and interfaces without that family.
    # Address consumers select inet entries after retaining full link metadata.
    family = [] if args and args[0] == 'address' else ['-4']
    result = subprocess.run(['ip', '-j', *family, *args], check=True,
                            capture_output=True, text=True, timeout=.15)
    if len(result.stdout) > 65536:
        raise ValueError('network metadata exceeds limit')
    return json.loads(result.stdout)


def candidates(*, query_fn=query, sysfs=Path('/sys/class/net'), onboard=False):
    """Wired NICs that hold a 192.168.123.0/24 address.

    The robot body (.161) is never ours. A laptop must not be the robot computer (.18);
    ``onboard`` is the robot computer itself, where .18 is its own address (조선대 12/04).
    On the robot computer, addresses outside the robot network on the same NIC (e.g. a site LAN
    192.168.0.31) and the default route are allowed; only its robot-network addresses identify
    the NIC. A laptop NIC must still be dedicated to the robot network.
    """
    if os.name == 'nt':
        from foothold_agent.desktop.windows import candidates as windows_candidates
        return windows_candidates()
    rows = query_fn('address', 'show')
    routes = query_fn('route', 'show', 'table', 'all')
    if not isinstance(rows, list) or not isinstance(routes, list):
        raise ValueError('invalid network metadata')
    defaults = {row.get('dev') for row in routes if row.get('dst') == 'default'}
    refused = ('192.168.123.161',) if onboard else ('192.168.123.161', '192.168.123.18')
    found = []
    for row in rows:
        name = row.get('ifname', '')
        # On the robot computer the one wired NIC may also carry the site default route.
        if (not re.fullmatch(r'[A-Za-z0-9_.:-]{1,15}', name) or (name in defaults and not onboard)
                or row.get('link_type') != 'ether' or row.get('operstate') != 'UP'
                or not (sysfs/name/'device').exists() or (sysfs/name/'wireless').exists()):
            continue
        addresses = tuple(sorted((a['local'], a['prefixlen']) for a in row.get('addr_info', [])
                                 if a.get('family') == 'inet'))
        robot = tuple(item for item in addresses if IPv4Interface('%s/%s' % item).network == ROBOT_NETWORK)
        # A laptop NIC must be dedicated to the robot network; the robot computer keeps its robot addresses.
        if not robot or (robot != addresses and not onboard) or any(a in refused for a, _ in robot):
            continue
        addresses = robot
        index, mac = row.get('ifindex'), row.get('address')
        if type(index) is not int or not isinstance(mac, str):
            continue
        found.append(NIC(name, index, mac, addresses))
    return found


def select(found, name=None):
    choices = [nic for nic in found if name is None or nic.name == name]
    if len(choices) != 1:
        raise PermissionError('one dedicated wired robot NIC required')
    return choices[0]
