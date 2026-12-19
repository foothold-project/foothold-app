"""One screen teleop on a simulation Hub writes one history line pair (server TAKE/RELEASE) (12/01).

The server path takes the Hub through the relay peer (surface='server'). The server already records
that lease (lease_log TAKE · RELEASE), so the Hub must not add «폰 조종권을 받았습니다 / 반납했습니다».
A real phone keeps its PHONE_LEASE_* lines.
"""
from test_sim_boot_unlatched import booted, sim_up
from test_scenario_run import uid


def test_server_relay_teleop_writes_no_phone_lease_lines():
    h = booted()
    try:
        sim_up(h)
        lease, user = uid(), uid()
        h.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
        h.observer.receive({'t': 'cmd', 'lease_id': lease, 'seq': 1, 'axes': [0, 0, 0], 'user_id': user})
        assert h.hub.owner is h.observer.relay  # the relay holds the Hub
        h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
        assert h.hub.owner is None
        codes = [e.get('code') for e in h.events]
        assert 'PHONE_LEASE_TAKEN' not in codes and 'PHONE_LEASE_RELEASED' not in codes, codes
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()
