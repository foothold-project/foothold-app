"""latch_reason: the agent's first lock cause name folded into a small fixed list."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from typing import get_args
from uuid import UUID

import pytest
from pydantic import ValidationError

from apps.contracts import models as C
from apps.server.fh_server.realtime import AGENT, Peer, Realtime
from apps.server.fh_server.robots import LATCH_REASONS, latch_reason
from .test_direct_server import real_ping, real_robot
from .test_leases import Clock
from .test_realtime import agent, app_token, hello, receive, reply, rt, screen, send, state  # noqa: F401
from .test_status_since import connect, send_and_wait


def agent_cause_names():
    path = Path(__file__).resolve().parents[2] / 'agent' / 'foothold_agent' / 'safety' / 'lock_log.py'
    spec = importlib.util.spec_from_file_location('lock_log_names', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.AGENT_CAUSES | module.SERVER_CAUSES


@pytest.mark.parametrize('cause, expected', [
    ('startup', 'BOOT'), ('user_stop', 'USER_STOP'),
    ('link_grace_expired', 'LINK_LOST'), ('agent_disconnected', 'LINK_LOST'), ('output_closed', 'LINK_LOST'),
    ('output_stalled', 'DEVICE_FAULT'), ('feedback_lost', 'DEVICE_FAULT'), ('identity_changed', 'DEVICE_FAULT'),
    ('agent_policy_stale', 'POLICY'), ('approval_revoked', 'POLICY'), ('access_revoked', 'POLICY'),
    ('lease_release', 'LEASE_END'), ('lease_expired', 'LEASE_END'), ('run_finished', 'LEASE_END'),
    ('admin_takeover', 'LEASE_END'), ('remote_takeover', 'LEASE_END'),
    # 12/01: the robot's (sim's) own STOP or a new sim episode is not 「기타」 (8830 23:29 K-03 · K-06 · K-08)
    ('robot_stop', 'ROBOT_STOP'), ('episode_changed', 'ROBOT_STOP'),
    ('unknown', 'OTHER'), ('other_stop', 'OTHER'), ('not_a_cause', 'OTHER'), ('', 'OTHER'),
    (None, None),
])
def test_table(cause, expected):
    assert latch_reason(cause) == expected


# Cause names added on fix/latch-handover-resume-1128 (not yet in this tree's lock_log).
HANDOVER_BRANCH_NAMES = {'scheduled_run': 'LEASE_END', 'run_paused': 'LEASE_END'}


def test_table_is_closed_and_covers_every_agent_name():
    assert set(LATCH_REASONS.values()) <= set(get_args(C.LatchReason))
    assert agent_cause_names() <= set(LATCH_REASONS)
    assert {name: latch_reason(name) for name in HANDOVER_BRANCH_NAMES} == HANDOVER_BRANCH_NAMES
    assert 'OTHER' in get_args(C.LatchReason)


@pytest.mark.parametrize('bad', ['Not_Upper', 'user_stop\nTOKEN=x', 'a' * 65, '', '1abc', 3, True, [], {}])
def test_agent_contract_bounds_cause_name(bad):
    with pytest.raises(ValidationError):
        AGENT.validate_python(state(latch_cause=bad))


def test_agent_contract_accepts_absent_null_and_name():
    assert AGENT.validate_python(state()).latch_cause is None
    assert AGENT.validate_python(state(latch_cause=None)).latch_cause is None
    assert AGENT.validate_python(state(latch_cause='a' * 64)).latch_cause == 'a' * 64
    assert AGENT.validate_python(state(latch_cause='user_stop')).latch_cause == 'user_stop'


@pytest.fixture
def runtime():
    clock = Clock()
    rid = str(UUID(int=1))
    peers = {rid: Peer(None, auth_checked=clock(), simulation=True)}
    arbiter = SimpleNamespace(robot=lambda _: SimpleNamespace(transfer=None), state=lambda *args: [])
    return SimpleNamespace(agents=peers, clock=clock, arbiter=arbiter, owner_uncertain=False,
        runs={}, last_state_received={}, apply=lambda _: None, note_latch=lambda *args: None), rid


def accept(realtime, rid, **fields):
    realtime.agents[rid].auth_checked = realtime.clock()
    payload = state()
    payload.update(fields)
    assert Realtime.accept_state(realtime, rid, realtime.agents[rid], C.AgentState.model_validate(payload))
    return Realtime.screen_state(realtime, rid)['latch_reason']


def test_screen_state_reason_follows_latch_and_freshness(runtime):
    realtime, rid = runtime
    assert Realtime.screen_state(realtime, rid)['latch_reason'] is None
    assert accept(realtime, rid, latch_cause='startup') == 'BOOT'
    assert accept(realtime, rid, latch_cause='user_stop') == 'USER_STOP'
    assert accept(realtime, rid, latch_cause='brand_new_cause') == 'OTHER'
    # A cause without a latch is never shown; an old agent (no name) shows null.
    assert accept(realtime, rid, latched=False, latch_cause='user_stop') is None
    assert accept(realtime, rid) is None
    assert accept(realtime, rid, latch_cause='agent_policy_stale') == 'POLICY'
    realtime.clock.step(3.001)
    assert Realtime.screen_state(realtime, rid)['latch_reason'] is None
    assert C.ScreenState.model_validate(Realtime.screen_state(realtime, rid)).latch_reason is None


def test_robot_summary_and_screen_socket_carry_reason(client, seeded, rt):
    rid = real_robot(client, seeded)
    admin = app_token(client, 'admin')
    with connect(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        assert client.get(f'/api/v1/robots/{rid}', headers=admin).json()['latch_reason'] is None
        boot = send_and_wait(client, ag, rid, admin, None, latch_cause='startup')
        assert boot['status'] == 'STOP_LATCHED' and boot['latch_reason'] == 'BOOT'
        lost = send_and_wait(client, ag, rid, admin, boot['last_state_received_at'], latch_cause='transport_closed')
        assert lost['latch_reason'] == 'LINK_LOST'
        free = send_and_wait(client, ag, rid, admin, lost['last_state_received_at'], latched=False, mode='FREE')
        assert free['status'] == 'IDLE' and free['latch_reason'] is None
        with screen(client, app_token(client, 'admin')) as ws:
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            ag.send_json(state(7, latch_cause='lease_expired'))
            frame = receive(ws, 'state', predicate=lambda body: body['stop_gen'] == 7)
            assert frame['latch_reason'] == 'LEASE_END'
            assert C.ScreenState.model_validate(frame).latch_reason == 'LEASE_END'
        async def age():
            rt.agents[str(rid)].state_received_at = rt.clock() - 4
        client.portal.call(age)
        stale = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
        assert stale['state_stale'] is True and stale['latch_reason'] is None
    assert client.get(f'/api/v1/robots/{rid}', headers=admin).json()['latch_reason'] is None
