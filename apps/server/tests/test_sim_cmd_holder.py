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
