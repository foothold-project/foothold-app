"""The agent's local field gate reaches the screen and robot summary as display only."""
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from apps.contracts import models as C
from apps.server.fh_server.realtime import AGENT, Realtime
from apps.server.fh_server.robots import robot_objects
from .test_automatic_field_gate import relay  # noqa: F401
from .test_realtime import state
from .test_screen_safety_reason import runtime  # noqa: F401

# robot_objects reads these Robot columns too (4a4bd8e2 and later); defaults match an unset DB row.
UNSET = dict(equipment_tier=None, shift_group='ON_DUTY', shift_crew=None, default_gait=None, max_speed_mps=None, charge_pose=None, disconnected_at=None)


@pytest.mark.parametrize('value', ['OPEN', 'CLOSED', None])
def test_agent_contract_accepts_field_gate(value):
    assert AGENT.validate_python(state(field_gate=value)).field_gate == value
    assert AGENT.validate_python(state()).field_gate is None


@pytest.mark.parametrize('value', ['open', 'UNKNOWN', '', 1, True])
def test_invalid_field_gate_rejected(value):
    with pytest.raises(ValidationError):
        AGENT.validate_python(state(field_gate=value))


def test_screen_state_passes_field_gate_and_old_agent_is_null(runtime):
    realtime, rid, other = runtime
    peer = realtime.agents[rid]
    accept = lambda **kw: Realtime.accept_state(realtime, rid, peer, C.AgentState.model_validate(state(**kw)))
    assert accept(field_gate='CLOSED')
    assert Realtime.screen_state(realtime, rid)['field_gate'] == 'CLOSED'
    assert Realtime.screen_state(realtime, other)['field_gate'] is None
    assert accept(field_gate='OPEN')
    assert Realtime.screen_state(realtime, rid)['field_gate'] == 'OPEN'
    assert accept()  # old agent: field absent
    assert Realtime.screen_state(realtime, rid)['field_gate'] is None
    assert accept(field_gate='CLOSED')
    realtime.clock.step(3.001)
    assert Realtime.screen_state(realtime, rid)['field_gate'] is None


def summary(realtime, rid, owner, *, simulation=False):
    robot = SimpleNamespace(id=UUID(rid), name='fake', model='unitree_go2', simulation=simulation, demo=False,
        owner_user_id=owner, serial='1234-test', **UNSET)
    user = SimpleNamespace(id=owner, org_id=uuid4(), role='OPERATOR')
    db = MagicMock()
    db.scalars.return_value = []
    db.execute.return_value = []
    db.get.return_value = SimpleNamespace(settings={})
    return robot_objects(db, [robot], user, realtime)[0]


@pytest.mark.parametrize('gate, expected', [('CLOSED', ['FIELD_GATE_CLOSED']), ('OPEN', []), (None, [])])
def test_closed_field_gate_is_its_own_blocked_reason(relay, gate, expected):
    realtime, rid, owner, peer, sent = relay
    peer.state_received_at = realtime.clock()
    peer.state['field_gate'] = gate
    body = summary(realtime, rid, owner)
    assert body.server_drive_allowed is True  # display only, decision unchanged
    assert body.server_drive_blocked == expected
    assert summary(realtime, rid, owner, simulation=True).server_drive_blocked is None


def test_server_side_reason_is_not_doubled_by_closed_field_gate(relay):
    # Keeps the web's single-AGENT_OFFLINE reconnect rule (keepDrive) unchanged.
    realtime, rid, owner, peer, sent = relay
    realtime.field_approvals[rid] = None
    peer.state_received_at = realtime.clock()
    peer.state['field_gate'] = 'CLOSED'
    assert summary(realtime, rid, owner).server_drive_blocked == ['AGENT_OFFLINE']


def test_stop_applied_only_when_agent_reports_latest_server_stop(runtime):
    # Review H1: a gate-close latch (agent reports stop_ref 0 or an older ref)
    # must not read as the human STOP being applied.
    realtime, rid, other = runtime
    peer = realtime.agents[rid]
    realtime.arbiter.robots = {rid: SimpleNamespace(stop_ref=3)}
    accept = lambda **kw: Realtime.accept_state(realtime, rid, peer, C.AgentState.model_validate(state(**kw)))
    assert accept(stop_ref=3)
    assert Realtime.screen_state(realtime, rid)['stop_applied'] is True
    assert accept(stop_ref=0, field_gate='CLOSED')
    assert Realtime.screen_state(realtime, rid)['stop_applied'] is False
    assert accept(stop_ref=2, field_gate='OPEN')
    assert Realtime.screen_state(realtime, rid)['stop_applied'] is False
    assert Realtime.screen_state(realtime, other)['stop_applied'] is None
    assert accept(stop_ref=3)
    realtime.clock.step(3.001)
    assert Realtime.screen_state(realtime, rid)['stop_applied'] is None


@pytest.mark.parametrize('sent, kw, expected', [
    (None, dict(stop_ref=0, latched=False), None),   # never stopped
    (None, dict(stop_ref=0, latched=True), None),    # gate latch, no server STOP yet
    (3, dict(stop_ref=3, latched=True), True),       # latched and applied
    (3, dict(stop_ref=2, latched=True), False),      # latched, STOP not yet applied
    (3, dict(stop_ref=3, latched=False), None),      # unlocked after an earlier STOP
    (3, dict(stop_ref=2, latched=False), None),
])
def test_stop_applied_is_null_unless_robot_reports_latched(runtime, sent, kw, expected):
    # S11: after STOP and unlock the old stop_ref echo still matches the server's
    # last ref, so it must not read as applied while the robot is not latched.
    realtime, rid, other = runtime
    peer = realtime.agents[rid]
    realtime.arbiter.robots = {rid: SimpleNamespace(stop_ref=sent)}
    latched = kw.pop('latched')
    assert Realtime.accept_state(realtime, rid, peer, C.AgentState.model_validate(dict(state(**kw), latched=latched)))
    assert Realtime.screen_state(realtime, rid)['stop_applied'] is expected
