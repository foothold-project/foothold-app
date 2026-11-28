"""Normal handovers grant on a zero-output STOP confirm, without a latch (owner 11/28 19:24).

A latch is only a STOP button, a fall, a fault or a lost link. Those keep needing a latched confirm.
"""
import itertools

import pytest

from apps.server.fh_server.leases import HOLD_CAUSES, Actor, Arbiter, Transfer
from .test_leases import Clock


@pytest.fixture
def rig():
    clock = Clock()
    ids = itertools.count()
    return clock, Arbiter(clock, lambda: str(next(ids))), Actor('a', 'sa', 'ca'), Actor('b', 'sb', 'cb')


def test_server_and_agent_share_the_handover_causes():
    from foothold_agent.safety.lock_log import HOLD_CAUSES as AGENT
    assert HOLD_CAUSES == AGENT


def test_take_of_a_free_robot_grants_on_unlatched_zero(rig):
    c, a, owner, other = rig
    a.take('r', owner)
    assert a.robot('r').transfer.hold
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)
    assert a.robot('r').holder.actor == owner


def test_release_then_take_by_another_person_needs_no_latch(rig):
    c, a, owner, other = rig
    a.take('r', owner)
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)
    causes = [e.cause for e in a.release('r', owner) if e.target == 'agent']
    assert causes == ['lease_release', 'lease_release']
    a.take('r', other)
    ref = a.robot('r').stop_ref
    assert a.state('r', False, [0.1, 0, 0], 1, stop_ref=ref) == []  # still moving: no grant
    a.state('r', False, [0, 0, 0], 1, stop_ref=ref)
    assert a.robot('r').holder.actor == other


def test_accepted_request_and_run_takeover_are_handovers(rig):
    c, a, owner, other = rig
    a.take('r', owner)
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, True)
    a.state('r', False, [0, 0, 0], 1, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == other
    a.revoke('r', other, op=None, cause='scheduled_run')
    a.begin('r', None, op=None, cause='scheduled_run')
    a.state('r', False, [0, 0, 0], 1, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.holder_type == 'RUN'
    effects = a.take('r', owner)
    assert [e.cause for e in effects if e.target == 'agent'] == ['run_takeover', 'run_takeover']
    a.state('r', False, [0, 0, 0], 1, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == owner


def test_reconnect_reservation_and_stale_refs_still_need_the_latched_confirm(rig):
    c, a, owner, other = rig
    r = a.robot('r')
    r.transfer = Transfer(None, c() + 2, r.stop_ref)  # agent_connected: the agent latched on connect
    assert a.state('r', False, [0, 0, 0], 1, stop_ref=r.stop_ref) == [] and r.holder is None
    a.state('r', True, [0, 0, 0], 1, stop_ref=r.stop_ref)
    assert r.holder.holder_type == 'RUN'


def test_a_persons_stop_cancels_the_handover(rig):
    c, a, owner, other = rig
    a.take('r', owner)
    a.stop('r', other)
    assert a.robot('r').transfer is None
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)
    assert a.robot('r').holder is None


def test_admin_takeover_is_a_handover(rig):
    """팀장 11/28: 총괄은 바로 조종한다. 이름을 직접 써서 HOLD_CAUSES 에서 빠지면 잡는다."""
    c, a, owner, other = rig
    admin = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    a.take('r', owner)
    a.state('r', False, [0, 0, 0], 1, stop_ref=1)
    effects = a.take('r', admin, force=True)
    assert [e.cause for e in effects if e.target == 'agent'] == ['admin_takeover', 'admin_takeover']
    assert a.robot('r').transfer.hold
    a.state('r', False, [0, 0, 0], 1, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == admin
