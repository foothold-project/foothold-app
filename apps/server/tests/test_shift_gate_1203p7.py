"""Codex 1203p 7 차 반려 (REVIEW-CODEX-7): 인계 관문 source_gate 의 STILL · NO_LINK 시계와 NO_LINK 인계의 시작 지점.

1: STILL 은 원본이 다시 붙은 뒤 연결된 채 0 출력을 SOURCE_QUIET (3 초) 동안 이어 보고해야 한다. 끊겨 있던 시간은 STILL 에
   섞이지 않는다 (7 차: 2 초 끊김 뒤 첫 0 출력 약 1.07 초 만에 STILL). NO_LINK 도 끊긴 순간부터 자기 3 초를 잰다.
2: 원본이 다시 붙지 않은 채 (NO_LINK) 넘어가도 대기조는 서버가 끊기기 전에 기록한 완료 지점 다음부터 간다
   (7 차: 1/4 · 2/12 완료 뒤 start_from=0).
"""
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import shift
from apps.server.fh_server.models import Assignment, Run, ScheduleSlot
from .test_relink_exclusive_1203p import Body
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import events, kst, set_robots

RUN = 'run-7'


class Rt:
    """source_gate 가 보는 것만: 단조 시계 · 연결된 에이전트 표 · 관문 표 (rt.__dict__)."""
    def __init__(self):
        self.now, self.agents = 0.0, {}

    def clock(self):
        return self.now


def connect(rt, at):
    peer = SimpleNamespace(closing=False, state={}, state_received_at=float('-inf'))
    rt.agents['r'] = peer
    return peer


def zero(rt, peer, at):
    """연결된 원본이 at 에 0 출력을 보고하고 관문을 본다."""
    rt.now = at
    peer.state = {'applied': [0, 0, 0], 'stop_ref': 0, 'reported_run': {'run_id': RUN}}
    peer.state_received_at = at
    return shift.source_gate(rt, {'robot_id': 'r', 'run_id': RUN})


def look(rt, at):
    rt.now = at
    return shift.source_gate(rt, {'robot_id': 'r', 'run_id': RUN})


def test_still_counts_only_connected_zero_output_after_a_short_drop():
    rt = Rt()
    assert look(rt, 0.0) is None          # 끊김 (계획된 LINK_DROP) · 2 초
    assert look(rt, 1.0) is None
    peer = connect(rt, 2.0)
    assert zero(rt, peer, 2.0) is None    # 다시 붙은 뒤 첫 0 출력
    assert zero(rt, peer, 3.1) is None    # 7 차: 여기서 STILL (끊긴 2 초가 섞임)
    assert zero(rt, peer, 4.9) is None
    assert zero(rt, peer, 5.05) == 'STILL'


def test_no_link_counts_from_the_drop_not_from_connected_quiet():
    rt = Rt()
    peer = connect(rt, 0.0)
    assert zero(rt, peer, 0.0) is None    # 연결된 0 출력 2.5 초
    assert zero(rt, peer, 2.5) is None
    rt.agents.pop('r')                    # 끊김: NO_LINK 는 서버가 끊김을 본 여기서부터 3 초
    assert look(rt, 2.5) is None
    assert look(rt, 5.4) is None
    assert look(rt, 5.6) == 'NO_LINK'


def test_no_link_counts_its_own_three_seconds():
    rt = Rt()
    assert look(rt, 0.0) is None
    assert look(rt, 2.9) is None
    assert look(rt, 3.0) == 'NO_LINK'


def test_no_link_handover_starts_after_the_server_confirmed_progress(demo, seeded):
    """원본이 1/3 을 끝냈다고 서버가 기록 (runs.record → Run.progress) 한 뒤 끊겨 다시 붙지 않는다: 대기조 start_from=1."""
    client, sched, clock = demo
    rt = client.app.state.realtime
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'),
               theirs=dict(simulation=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        version = db.get(Assignment, UUID(good['assignment_id'])).scenario_version_id
        db.add(Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=seeded['robots']['theirs'],
                          status='ACTIVE', memo='', created_by=seeded['users']['admin']))
        start = kst(3, 10, 0)
        slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
            start_at=start, end_at=start + timedelta(minutes=30), memo='mission-v3 F-A 10:00',
            created_by=seeded['users']['one'], confirmed_by=seeded['users']['one'])
        db.add(slot); db.commit()
        slot_id = slot.id
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 7, 0, 1)
    with agent_ws(client, seeded, 'theirs') as wb:
        wb.send_json(hello())
        b = Body(wb, soc=95.0, floor=where)
        with agent_ws(client, seeded, 'mine') as wa:
            wa.send_json(hello())
            a = Body(wa, soc=90.0, floor=where)
            tick(client, sched, a, b, n=2)
            clock[0] = kst(3, 10, 0, 1)
            for _ in range(40):
                tick(client, sched, a, b)
                if slot_row(seeded, slot_id)['state'] == 'STARTED':
                    break
            assert slot_row(seeded, slot_id)['state'] == 'STARTED'
            run_id = a.run['run_id']
            with DBSession(engine) as db:  # 서버가 받은 run.started · run.update (1/3 완료) 의 기록 (가짜 에이전트는 보내지 않음)
                db.add(Run(id=UUID(run_id), org_id=seeded['org'], robot_id=seeded['robots']['mine'], simulation=True,
                    assignment_id=UUID(good['assignment_id']), scenario_version_id=version,
                    floor_id=UUID(good['floor_id']), map_version_id=UUID(good['map_version_id']),
                    started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
                    agent_instance_id=uuid4(), status='MOVING', step=1, progress={'done': 1, 'total': 3}, plan={},
                    started_at=kst(3, 10, 0, 2)))
                db.commit()
        # 1013 뒤 다시 붙지 않음 · 이어 가기 포기 (계획된 LINK_DROP 과 같은 표지). 관문은 원본 프레임을 하나도 보지 못한다.
        rt.__dict__.setdefault('relink_refused', set()).add(run_id)
        for i in range(30):
            clock[0] = kst(3, 10, 1, i)
            gate = rt.__dict__.get('source_gates', {}).get(run_id)
            if gate is not None:
                gate['since'] -= 4
                for key in ('quiet', 'still_since', 'no_link_since'):
                    if gate.get(key) is not None:
                        gate[key] -= 4
            tick(client, sched, b)
            if any(f.get('t') == 'run.start' for f in b.seen):
                break
        starts = [f for f in b.seen if f.get('t') == 'run.start']
        assert len(starts) == 1 and starts[0]['start_from'] == 1, starts
        [(_, robot, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
        assert data['source_stop'] == 'NO_LINK' and data['start_from'] == 1, data
    engine.dispose()
