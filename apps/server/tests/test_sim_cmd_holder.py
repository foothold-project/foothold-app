"""A simulation agent's cmd names the server-verified lease holder (11/29), as unlock does since 11/28.

The demo Hub's relay (apps/agent observer._server_cmd) takes the Hub for that person; without the name
a sim body under a screen's USER lease never moved. A real agent's cmd keeps its exact shape. No I/O.
"""
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import TypeAdapter

from apps.contracts import models as C
from apps.server.fh_server.leases import Actor, Arbiter, Holder
from apps.server.fh_server.realtime import Peer, Realtime


def sent_cmd(simulation, display_name='one'):
    realtime = Realtime.__new__(Realtime)
    realtime.settings = SimpleNamespace(org_id=uuid4())
    realtime.clock = lambda: 0
    realtime.arbiter = Arbiter(realtime.clock)
    realtime.owner_uncertain = False
    realtime.field_approved = lambda rid: True
    realtime.robot_changes = set()
    realtime.effect_depth = 0
    realtime.finish_effects = lambda: None
    realtime.screens, realtime.agents = {}, {}
    realtime.note_audit = lambda rid, body: None
    actor = Actor(str(uuid4()), str(uuid4()), str(uuid4()), display_name=display_name)
    rid, lease = str(uuid4()), str(uuid4())
    peer = Peer(socket=None, simulation=simulation, server_drive=not simulation)  # real: server-drive trial
    realtime.agents[rid] = peer
    realtime.arbiter.robot(rid).holder = Holder(actor, lease, 0, 0)
    realtime.apply(realtime.arbiter.cmd(rid, actor, lease, 1, [.5, 0, 0] if simulation else [1.5, 0, 0]))
    frames = [f for f in peer.queue._queue if f.get('t') == 'cmd']
    assert len(frames) == 1
    return frames[0], actor, lease


def test_simulation_cmd_names_the_holder():
    body, actor, lease = sent_cmd(True)
    assert body['user_id'] == actor.user and body['display_name'] == 'one'
    assert (body['lease_id'], body['seq'], body['axes']) == (lease, 1, [.5, 0, 0])
    assert isinstance(TypeAdapter(C.ServerAgentMessage).validate_python(body), C.AgentCommand)


def test_simulation_cmd_without_display_name_omits_it():
    body, actor, _ = sent_cmd(True, display_name='')
    assert body['user_id'] == actor.user and 'display_name' not in body


@pytest.mark.parametrize('display_name', ['one', ''])
def test_real_cmd_shape_unchanged(display_name):
    body, _, lease = sent_cmd(False, display_name)
    assert set(body) == {'t', 'lease_id', 'seq', 'axes', 't_server'} and body['lease_id'] == lease


@pytest.mark.parametrize('axes,ok', [([1.5, 0, 0], True), ([-1.5, -.5, 1.2], True), ([1.5, .5, -1.2], True),
                                     ([0, .6, 0], False), ([0, 0, 1.3], False), ([1.6, 0, 0], False)])
def test_simulation_screen_cmd_takes_si_within_the_ceiling(axes, ok):
    # 11/29 조종 길 통일: the web's teleop SI reaches a sim robot unchanged (W at full = 1.5 m/s).
    from apps.server.fh_server.realtime import screen_cmd_axes_ok
    assert screen_cmd_axes_ok(axes, simulation=True) is ok


@pytest.mark.parametrize('axes,ok', [([1, 0, -1], True), ([1.5, 0, 0], False), ([0, 0, 1.2], False)])
def test_other_robots_keep_normalized_axes(axes, ok):
    from apps.server.fh_server.realtime import screen_cmd_axes_ok
    assert screen_cmd_axes_ok(axes, simulation=False) is ok


def test_simulation_cmd_carries_the_screen_si_unchanged():
    body, _, _ = sent_cmd(True)
    assert body['axes'] == [.5, 0, 0]
    assert isinstance(TypeAdapter(C.ServerAgentMessage).validate_python({**body, 'axes': [1.5, -.5, 1.2]}), C.AgentCommand)


@pytest.mark.parametrize('axes,ok', [([1.0, 0, 0], True), ([1.01, 0, 0], False), ([-1.0, 0, 0], True),
                                     ([-1.01, 0, 0], False), ([0, .2, 0], True), ([0, -.21, 0], False),
                                     ([0, 0, .6], True), ([0, 0, -.61], False)])
def test_simulation_cmd_obeys_lowered_organization_caps(axes, ok):
    """An admin's lower sim_max_* binds a cmd sent outside the web screen too, as real within_caps does."""
    from apps.server.fh_server.realtime import screen_cmd_axes_ok
    settings = SimpleNamespace(sim_max_vx=1.0, sim_max_vy=.2, sim_max_wz=.6)
    assert screen_cmd_axes_ok(axes, simulation=True, settings=settings) is ok
