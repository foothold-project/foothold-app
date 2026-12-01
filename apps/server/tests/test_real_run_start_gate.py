"""실기 run.start 관문 (팀장 02:02): 실기 임무는 시뮬 임무와 같은 길 · 같은 속도.

- 칸이 잡은 RUN lease 의 run.start 는 실기도 일반 관문을 넘는다. 실기는 그 뒤 SF-12 증명 (run_start_recheck) 을 그대로 거친다.
- 칸의 sim_only 속성은 칸 설정이라 남는다: sim_only 칸은 실기를 거절한다.
- 실기 start_from 은 시뮬과 같게 증명 길을 통과한다.
"""
from dataclasses import replace
from types import SimpleNamespace

import pytest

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


def test_b_real_peer_passes_on_slot_run_lease_like_sim():
    assert gate(simulation=False, sim_only=False, holder_type='RUN') is False
    assert gate(simulation=False, sim_only=True, holder_type='RUN') is True


def test_c_sim_peer_passes_on_slot_run_lease():
    assert gate(simulation=True, sim_only=False, holder_type='RUN') is False
    assert gate(simulation=True, sim_only=True, holder_type='RUN') is False


def test_real_start_from_passes_sf12_path_like_sim(relay):
    rt, rid, peer, _, request = ready(relay)
    request = request.model_copy(update={'start_from': 3})
    sent, replies = wire(rt, peer, request)
    assert sent == [request.model_dump(mode='json')]
    assert replies[0][0] is True
    assert rt.real_plan_proof(rid, request.run_id) is not None


def slot_run_lease(rt, rid, request, scheduled_run):
    record = rt.arbiter.robot(rid)
    record.holder = replace(record.holder, holder_type='RUN', actor=None)
    rt.scheduled_runs = {rid: {'run_id': scheduled_run, 'slot_id': 'slot-1'}}


def test_real_start_on_slot_run_lease_goes_through_sf12_proof(relay):
    rt, rid, peer, _, request = ready(relay)
    slot_run_lease(rt, rid, request, str(request.run_id))
    sent, replies = wire(rt, peer, request)
    assert sent == [request.model_dump(mode='json')]
    assert replies[0][0] is True
    assert rt.real_plan_proof(rid, request.run_id) is not None


def test_real_start_on_slot_run_lease_refused_for_another_run(relay):
    rt, rid, peer, _, request = ready(relay)
    slot_run_lease(rt, rid, request, 'other-run')
    sent, replies = wire(rt, peer, request)
    assert sent == []
    assert replies[0][0] is False
    assert rt.real_plan_proof(rid, request.run_id) is None


def test_real_start_on_slot_run_lease_still_needs_stop_ack(relay):
    rt, rid, peer, _, request = ready(relay)
    slot_run_lease(rt, rid, request, str(request.run_id))
    peer.observed_stop_ref = rt.arbiter.robot(rid).stop_ref - 1  # 에이전트가 마지막 STOP 을 아직 확인 못 함
    sent, replies = wire(rt, peer, request)
    assert sent == []
    assert replies[0][0] is False


def test_real_mission_on_slot_run_lease_stops_when_speed_policy_narrows(relay):
    from apps.contracts import models as C
    rt, rid, peer, actor, request = ready(relay)
    slot_run_lease(rt, rid, request, str(request.run_id))
    sent, _ = wire(rt, peer, request)
    assert sent and peer.real_mission is not None
    before = [f for f in peer.queue._queue if f.get('t') == 'stop']
    rt.stop_fast_server_drives(rt.settings.org_id, actor, settings=C.OrgSettings(real_max_vx=.1))
    assert len([f for f in peer.queue._queue if f.get('t') == 'stop']) == len(before) + 1


def test_real_plan_proof_on_run_lease_binds_to_the_slot_run(relay):
    # 관문 뒤 칸이 다른 run 으로 바뀌면 (또는 칸이 풀리면) 증명도 더는 맞지 않는다.
    rt, rid, peer, _, request = ready(relay)
    slot_run_lease(rt, rid, request, str(request.run_id))
    sent, _ = wire(rt, peer, request)
    assert sent and rt.real_plan_proof(rid, request.run_id) is not None
    rt.scheduled_runs[rid]['run_id'] = 'other-run'
    assert rt.real_plan_proof(rid, request.run_id) is None
    rt.scheduled_runs.pop(rid)
    assert rt.real_plan_proof(rid, request.run_id) is None


BREAKS = {
    'S7a_applied': lambda peer: peer.state.update(applied=[.1, 0, 0]),
    'S7b_server_drive_axes': lambda peer: setattr(peer, 'server_drive_axes', (.1, 0, 0)),
    'S8a_latched': lambda peer: peer.state.update(latched=True),
    'S8c_field_gate': lambda peer: peer.state.update(field_gate='CLOSED'),
}


@pytest.mark.parametrize('lease', ['RUN', 'USER'])
@pytest.mark.parametrize('name', sorted(BREAKS))
def test_real_start_refused_when_robot_not_idle_and_safe(relay, lease, name):
    # reviewer G1: 출력 0 · 손 조종 축 0 · 잠금 풀림 · 현장 관문 OPEN 중 하나라도 어긋나면 증명 없음 · run.start 안 나감.
    rt, rid, peer, _, request = ready(relay)
    if lease == 'RUN':
        slot_run_lease(rt, rid, request, str(request.run_id))
    BREAKS[name](peer)
    sent, replies = wire(rt, peer, request)
    assert sent == [] and replies[0][0] is False
    assert rt.real_plan_proof(rid, request.run_id, phase='pending') is None
    assert rt.real_plan_proof(rid, request.run_id) is None
