"""저전력 복귀 RUN lease 예외 (75b6e462) 의 조건 하나하나가 거짓이면 복귀 명령이 막힌다.

blocked_agent_control 이 True 면 서버는 그 몸을 에이전트로 보내지 않는다.
LB1 peer.simulation · LB2 latched is False · LB3 auth_checked 0.5 s · LB4 MOVING ·
LB5 칸/인계 lease 대조 · LB6 request_id · LB7 body lease_id · LB8 sim_only 칸 실기 거절.
"""
from types import SimpleNamespace

import pytest

from apps.server.fh_server.realtime import Realtime
from apps.server.fh_server.sim_low_battery import return_request_id

RID, RUN, LEASE, NOW = 'robot-a', 'run-1', 'lease-run', 100.0


def world(*, simulation=True, sim_only=True, slot_lease=LEASE, handoff=None, **state):
    peer = SimpleNamespace(
        simulation=simulation, closing=False, actor=None, server_drive=True, server_drive_axes=(0, 0, 0),
        auth_checked=NOW, state_received_at=NOW,
        state={'latched': False, 'safety_reason': None, 'remote_held': False,
               'reported_run': {'run_id': RUN, 'status': 'MOVING'}, **state})
    record = SimpleNamespace(holder=SimpleNamespace(holder_type='RUN', actor=None, lease_id=LEASE))
    rt = SimpleNamespace(
        agents={RID: peer}, robot_changes=set(), owner_uncertain=False, clock=lambda: NOW,
        arbiter=SimpleNamespace(robots={RID: record}, robot=lambda rid: record),
        scheduled_runs={RID: {'run_id': RUN, 'lease_id': slot_lease, 'sim_only': sim_only}},
        handoffs={} if handoff is None else {RID: handoff}, field_approved=lambda rid: True)
    return rt, peer


def ret(**over):
    return {'t': 'run.control', 'op': 'return', 'run_id': RUN, 'lease_id': LEASE,
            'request_id': return_request_id(RUN), **over}


def blocked(rt, peer, body):
    return Realtime.blocked_agent_control(rt, peer, body)


def test_all_conditions_true_lets_return_through():
    assert blocked(*world(), ret()) is False
    # LB5 인계 쪽: 칸 lease 가 달라도 인계 기록 (run, lease) 가 맞으면 보낸다.
    assert blocked(*world(slot_lease='other', handoff=(RUN, LEASE)), ret()) is False


def test_lb1_real_peer_never_gets_managed_return():
    # sim_only 가 아닌 칸이라 LB8 이 아니라 managed_lease 의 peer.simulation 만이 막는다.
    rt, peer = world(simulation=False, sim_only=False)
    assert blocked(rt, peer, ret()) is True


@pytest.mark.parametrize('latched', [True, None])
def test_lb2_latched_or_unknown_blocks_return(latched):
    assert blocked(*world(latched=latched), ret()) is True


def test_lb3_stale_auth_blocks_return():
    rt, peer = world()
    peer.auth_checked = NOW - 0.6
    assert blocked(rt, peer, ret()) is True


@pytest.mark.parametrize('status', ['PAUSED', 'CANCELED', None])
def test_lb4_not_moving_blocks_return(status):
    assert blocked(*world(reported_run={'run_id': RUN, 'status': status}), ret()) is True


@pytest.mark.parametrize('handoff', [None, ('other-run', LEASE), (RUN, 'other')])
def test_lb5_lease_matching_neither_slot_nor_handoff_blocks_return(handoff):
    assert blocked(*world(slot_lease='other', handoff=handoff), ret()) is True


@pytest.mark.parametrize('request_id', [None, 'web-1', return_request_id('run-2')])
def test_lb6_wrong_request_id_blocks_return(request_id):
    assert blocked(*world(), ret(request_id=request_id)) is True


@pytest.mark.parametrize('lease_id', [None, 'other'])
def test_lb7_body_lease_mismatch_blocks_return(lease_id):
    assert blocked(*world(), ret(lease_id=lease_id)) is True


def test_lb8_sim_only_slot_refuses_real_peer_even_on_general_gate():
    # sim_only 칸의 run.start 는 실기 peer 에 막힌다. 실기 임무 (4e376ee9 · SF-12) 뒤로는 칸이 잡은 RUN lease 의
    # run.start 일반 관문 자체가 시뮬 전용이라 실기는 sim_only 가 아니어도 막히고, 시뮬은 통과한다.
    start = {'t': 'run.start', 'run_id': RUN, 'lease_id': LEASE}
    assert blocked(*world(simulation=True, sim_only=False), start) is False
    assert blocked(*world(simulation=False, sim_only=False), start) is True
    assert blocked(*world(simulation=False, sim_only=True), start) is True
