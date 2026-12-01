"""실기 run.start 관문 (mai 01:21 (가)): 실기 임무는 SF-12 증명 길로만, 칸 RUN lease 의 run.start 는 시뮬만.

RM1: sim_only 칸 검사는 USER lease 로 일반 관문을 넘는 실기 peer 에서만 혼자 막는다 (RUN lease 는 시뮬 조건이 먼저 막음).
RM5: 실기에서 start_from (칸·인계가 잡은 이어 시작) 은 SF-12 증명 길 (run_start_recheck) 에서도 RUN_UNSUPPORTED.
실기 SF-12 길 통과 자체는 test_real_mission.test_real_wire_issues_one_run_bound_proof_and_keeps_user_holder 가 덮는다.
"""
from types import SimpleNamespace

from apps.server.fh_server.realtime import Realtime
from .test_real_mission import ready, wire
from .test_run_relay import relay  # noqa: F401

RID, RUN, LEASE, NOW = 'robot-a', 'run-1', 'lease-1', 100.0


def gate(*, simulation, sim_only, holder_type):
    peer = SimpleNamespace(simulation=simulation, actor=None, server_drive=True, auth_checked=NOW,
                           state={'remote_held': False})
    holder = SimpleNamespace(holder_type=holder_type, actor=None, lease_id=LEASE)
    rt = SimpleNamespace(
        agents={RID: peer}, robot_changes=set(), owner_uncertain=False, clock=lambda: NOW,
        arbiter=SimpleNamespace(robots={RID: SimpleNamespace(holder=holder)}),
        scheduled_runs={RID: {'run_id': RUN, 'lease_id': LEASE, 'sim_only': sim_only}},
        field_approved=lambda rid: True)
    return Realtime.blocked_agent_control(rt, peer, {'t': 'run.start', 'run_id': RUN, 'lease_id': LEASE})


def test_a_sim_only_slot_refuses_real_peer_that_passes_general_gate():
    # 같은 조건에서 sim_only 만 끄면 통과하므로, 거절은 sim_only 검사 몫이다.
    assert gate(simulation=False, sim_only=False, holder_type='USER') is False
    assert gate(simulation=False, sim_only=True, holder_type='USER') is True


def test_b_real_peer_refused_on_slot_run_lease_without_sim_only():
    assert gate(simulation=False, sim_only=False, holder_type='RUN') is True


def test_c_sim_peer_passes_on_slot_run_lease():
    assert gate(simulation=True, sim_only=False, holder_type='RUN') is False
    assert gate(simulation=True, sim_only=True, holder_type='RUN') is False


def test_real_start_from_refused_on_sf12_path(relay):
    rt, rid, peer, _, request = ready(relay)
    request = request.model_copy(update={'start_from': 3})
    sent, replies = wire(rt, peer, request)
    assert sent == []
    assert replies == [(False, 'RUN_UNSUPPORTED')]
    assert rt.real_plan_proof(rid, request.run_id) is None
