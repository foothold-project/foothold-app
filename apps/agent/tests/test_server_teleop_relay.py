"""Server USER-lease teleop on a simulation Hub (11/29): the screen's cmd reaches the SAME Hub cmd a phone sends.

Measured 11/29 03:16 on the 8830 stack: a MuJoCo body run by simmgr (Observer + Hub path) got the
server cmd frames on its socket, yet applied stayed [0, 0, 0] (Observer dropped every server cmd).
Fake sink only. No robot, simulator child or network.
"""
from uuid import uuid4

import pytest

from test_phone import Harness
from foothold_agent.executor.scenario_run import ServerRelay
from foothold_agent.phone.observer import Observer
from foothold_agent.safety.core import Z


def uid():
    return str(uuid4())


def rig(simulation=True):
    h = Harness(simulation=simulation)
    h.observer = Observer(h.hub)
    h.observer.connect()
    h.state(True)   # the sim confirms its boot STOP; a simulation Hub releases it without a person
    h.state(False)
    h.user, h.lease, h.seq = uid(), uid(), 0
    return h


def close(h):
    h.observer._messages.close()
    h.hub.close()
    h.verifier.close()


@pytest.fixture
def h():
    fixture = rig()
    yield fixture
    close(fixture)


def server_lease(h, lease=None):
    h.observer.receive({'t': 'lease', 'lease_id': lease or h.lease, 'holder_type': 'USER'})


def server_cmd(h, axes, *, lease=None, user=...):
    h.seq += 1
    frame = {'t': 'cmd', 'lease_id': lease or h.lease, 'seq': h.seq, 'axes': list(axes),
             't_server': '2026-11-29T03:16:00Z'}
    if user is not ...:
        frame['user_id'] = user
    else:
        frame['user_id'] = h.user
    h.observer.receive(frame)
    h.state(False)
    return list(h.hub.session.core.out)


def test_server_user_lease_drives_simulation_hub(h):
    assert not h.hub.session.core.latch and h.hub.owner is None
    server_lease(h)
    assert server_cmd(h, Z) == list(Z)  # fresh neutral first, as every screen sends
    assert isinstance(h.hub.owner, ServerRelay)
    assert h.hub.peers[h.hub.owner].user == h.user
    # 05 §9: screen axes are -1..1; the simulation Hub takes SI within SIMULATION_LIMITS.
    assert server_cmd(h, [.5, 0, 0]) == [.75, 0, 0]
    assert server_cmd(h, [0, .5, 0]) == [0, .15, 0]
    assert server_cmd(h, [0, -1, 0]) == [0, -.3, 0]
    assert server_cmd(h, [0, 0, .6]) == [0, 0, .3]
    assert server_cmd(h, [-1, 0, -1]) == [-.3, 0, -.5]
    assert server_cmd(h, Z) == list(Z)


def test_fresh_neutral_gate_still_holds(h):
    server_lease(h)
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # no neutral seen since the take
    assert server_cmd(h, Z) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == [.75, 0, 0]


def test_server_stop_latches_and_relay_input_cannot_move(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [.5, 0, 0]) == [.75, 0, 0]
    h.observer.receive({'t': 'stop', 'stop_ref': 1, 'by_user_id': h.user, 'cause': 'user_stop'})
    h.state(True)
    assert h.hub.session.core.latch
    for _ in range(3):
        assert server_cmd(h, Z) == list(Z)
        assert server_cmd(h, [.5, 0, 0]) == list(Z)
    assert h.hub.session.core.latch  # only the server unlock path clears it


def test_lease_release_stands_the_robot(h):
    server_lease(h)
    server_cmd(h, Z)
    assert server_cmd(h, [.5, 0, 0]) == [.75, 0, 0]
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
    h.state(False)
    assert h.hub.owner is None and list(h.hub.session.core.out) == list(Z)
    assert server_cmd(h, [.5, 0, 0]) == list(Z)  # the old lease drives nothing


@pytest.mark.parametrize('case', ['stale_lease', 'no_server_lease', 'no_user', 'bad_user', 'run_lease'])
def test_unproven_server_cmd_is_ignored(h, case):
    if case == 'run_lease':
        h.observer.receive({'t': 'lease', 'lease_id': h.lease, 'holder_type': 'RUN:' + uid()})
    elif case != 'no_server_lease':
        server_lease(h)
    kwargs = dict(stale_lease=dict(lease=uid()), no_user=dict(user=None), bad_user=dict(user='x')).get(case, {})
    for axes in (Z, [.5, 0, 0], [.5, 0, 0]):
        assert server_cmd(h, axes, **kwargs) == list(Z)
    assert h.hub.owner is None


def test_phone_controller_wins(h):
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    server_lease(h)
    for axes in (Z, [.5, 0, 0]):
        assert server_cmd(h, axes) == list(Z)
    assert h.hub.owner is peer


def test_physical_hub_never_takes_server_cmd():
    h = rig(simulation=False)
    try:
        server_lease(h)
        for axes in (Z, [.5, 0, 0], [.5, 0, 0]):
            assert server_cmd(h, axes) == list(Z)
        assert h.hub.owner is None
    finally:
        close(h)
