import subprocess

from apps.server.fh_server.wifi_scan import nearby_wifi, parse_networks
from .conftest import login

SCAN = '/api/v1/pairing/wifi-networks'


def test_scan_rows_decode_escaped_names_and_choose_strongest():
    rows = parse_networks(
        '46:WPA2:lower\n99::open\n55:WPA2:Lab\\:East\\\\2\n'
        '70:WPA3:Lab\\:East\\\\2\n90:WPA2:\n101:WPA2:invalid\n'
        '8:WPA2:-invalid\n9::with\tcontrol\n')
    assert [row.model_dump() for row in rows] == [
        {'ssid': 'open', 'signal': 99, 'locked': False},
        {'ssid': 'Lab:East\\2', 'signal': 70, 'locked': True},
        {'ssid': 'lower', 'signal': 46, 'locked': True},
    ]


def test_scan_requires_a_site_session_and_returns_no_store(client, monkeypatch):
    calls = []

    def scan(args, **options):
        calls.append(args)
        assert options['timeout'] == 15
        return subprocess.CompletedProcess(args, 0, stdout='83:WPA2:test-network\n')

    monkeypatch.setattr('apps.server.fh_server.wifi_scan.subprocess.run', scan)
    assert client.get(SCAN).status_code == 401
    assert login(client, 'locked').status_code == 401
    assert login(client, 'foreign').status_code == 401
    assert client.get(SCAN).status_code == 401
    assert calls == []
    for user in ('one', 'admin'):
        assert login(client, user).status_code == 200
        response = client.get(SCAN)
        assert response.status_code == 200
        assert response.headers['cache-control'] == 'no-store'
        assert response.json() == {'items': [{'ssid': 'test-network', 'signal': 83, 'locked': True}]}
    assert calls == [('nmcli', '--terse', '--escape', 'yes', '--fields', 'SIGNAL,SECURITY,SSID',
                      'device', 'wifi', 'list', '--rescan', 'auto')] * 2


def test_unavailable_scan_leaves_manual_fallback(monkeypatch):
    def timeout(args, **options):
        raise subprocess.TimeoutExpired(args, options['timeout'])

    monkeypatch.setattr('apps.server.fh_server.wifi_scan.subprocess.run', timeout)
    assert nearby_wifi() == []
