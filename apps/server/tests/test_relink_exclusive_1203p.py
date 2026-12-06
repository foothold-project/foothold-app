"""Codex 1203p 2 차 반려 1 · 2: 끊김 뒤 한 임무는 한 로봇만 움직인다 · 넘어진 실행은 연결이 바뀌어도 자동으로 다시 걷지 않는다.

1: 원본이 재접속해 같은 실행 resume 을 받는 동안 (scheduler.relink) 대기조가 같은 칸을 run.start 로 받지 않는다.
2: 넘어짐을 보고한 직후 끊겼다 다시 붙어 지금 상태에 넘어짐이 없어도, 그 실행에는 자동 resume 이 나가지 않는다.
"""
from contextlib import ExitStack
from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Assignment, ScheduleSlot
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, kst, set_robots


class Body(Worker):
    fallen = False

    def state(self):
        if not self.fallen:
            return super().state()
        floor_id, map_version_id = self.floor or (None, None)
        self.ws.send_json(dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id, 'x': 1.0,
                                                'y': 2.0, 'yaw': 0.0, 'confidence': 1.0}, speed=None,
                               battery={'soc': self.soc}, latched=False, stop_gen=self.gen, stop_ref=self.stop_ref,
                               applied=[0, 0, 0], mode='FREE', reported_run=self.run, robot_info=dict(
                                   source='GO2_DDS', attitude=dict(roll=1.4, pitch=0.), error_code=None,
                                   fallen=True, fallen_source='imu_tilt_estimate')))


@pytest.mark.parametrize('case', ['link_lost', 'fell_then_link_lost'])
def test_one_mission_one_body_after_a_link_drop(demo, seeded, case):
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
    engine.dispose()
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
            a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
            if case == 'fell_then_link_lost':
                a.fallen = True
                a.state()
                a.pump()
            run = dict(a.run)
        # 1013: 원본 소켓만 닫힘 (실행은 PAUSED LINK_LOST), 곧 다시 붙는다 · 넘어짐은 새 연결 상태에 없다
        clock[0] = kst(3, 10, 0, 5)
        with agent_ws(client, seeded, 'mine') as wa:
            paused = dict(run, status='PAUSED', wait_reason='LINK_LOST')
            wa.send_json(dict(hello(), latched=False, run=paused))
            a = Body(wa, soc=90.0, floor=where)
            a.run = paused
            for i in range(30):
                clock[0] = kst(3, 10, 0, 6 + i)
                tick(client, sched, a, b)
            resumes = [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'resume']
            starts = [f for f in b.seen if f.get('t') == 'run.start']
            print(case, 'resume', len(resumes), 'standby starts', len(starts), 'a', a.run['status'],
                  'slot', slot_row(seeded, slot_id))
            if case == 'link_lost':
                # 원본이 같은 실행을 이어 간다 · 대기조는 같은 칸을 받지 않는다 (둘이 함께 움직이지 않는다)
                assert len(resumes) == 1 and resumes[0]['run_id'] == run['run_id']
                assert a.run['status'] == 'MOVING'
                assert starts == [] and not events(seeded, 'SHIFT_SUBSTITUTED')
            else:
                # 넘어진 실행: 원본에는 자동 resume 0 · 원래 칸은 넘어짐으로 닫힌다 (남은 지점은 대기조)
                assert resumes == []
                assert slot_row(seeded, slot_id)['code'] == 'ROBOT_FALLEN'
                assert rt.arbiter.robot(str(seeded['robots']['mine'])).holder is None or \
                    rt.arbiter.robot(str(seeded['robots']['mine'])).holder.holder_type != 'RUN'


def age(rt, run_id, seconds):
    """source_gate 의 기다림을 seconds 만큼 지난 것으로 (rt.clock 은 실제 단조 시계)."""
    gate = rt.__dict__.get('source_gates', {}).get(run_id)
    if gate is not None:
        gate['since'] -= seconds
        for key in ('still_since', 'no_link_since'):  # 7 차: STILL · NO_LINK 시계를 따로 잰다
            if gate.get(key) is not None:
                gate[key] -= seconds


class Deaf(Body):
    """resume 을 받아도 실행이 PAUSED LINK_LOST 그대로인 원본 (Codex 1203p 3 차: 루프백 장치가 resume 을 버림)."""
    def pump(self):
        held = self.run
        super().pump()
        self.run = held


class Moving(Deaf):
    """60 초 경계에서 이미 움직이던 원본 (0 아닌 출력) 에 회수 stop 이 늦게 닿는다 (Codex 1203p 5 차: 7.2 s 지연).
    holding 동안은 받은 stop 을 아직 적용하지 않은 것처럼 옛 stop_ref · 0 아닌 출력을 보고한다."""
    holding, late = False, 0

    def pump(self):
        ref = self.stop_ref
        super().pump()
        if self.holding:
            self.late, self.stop_ref = max(self.late, self.stop_ref), ref

    def release(self):
        self.holding, self.stop_ref = False, max(self.stop_ref, self.late)
        self.state()

    def state(self):
        if not self.holding:
            return super().state()
        floor_id, map_version_id = self.floor or (None, None)
        self.ws.send_json(dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id, 'x': 1.0,
                                                'y': 2.0, 'yaw': 0.0, 'confidence': 1.0}, speed=None,
                               battery={'soc': self.soc}, latched=False, stop_gen=self.gen, stop_ref=self.stop_ref,
                               applied=[0.3, 0, 0.5], mode='FREE', reported_run=self.run))


@pytest.mark.parametrize('case', ['resume_lost', 'planned_drop', 'moved_then_paused', 'no_link', 'still_moving'])
def test_standby_takes_over_when_the_original_does_not_resume_in_a_minute(demo, seeded, case):
    """팀장 12/04 00:48: 임무 도중 문제가 생기면 다른 로봇에게 넘겨 완수한다. 재접속 뒤 60 초 안에 원본이 다시 가지 않으면
    (또는 계획된 LINK_DROP 이면) 대기조가 남은 지점부터 넘겨받고, 원본은 그 뒤 다시 붙어도 그 실행을 잡지 않는다."""
    client, sched, clock = demo
    rt = client.app.state.realtime
    mine = str(seeded['robots']['mine'])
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
    engine.dispose()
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
            a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
            a.state(); a.pump()
            run = dict(a.run)
        if case == 'planned_drop':
            rt.__dict__.setdefault('relink_refused', set()).add(run['run_id'])  # sim_events 가 LINK_DROP 을 보낼 때 적는 것
        paused = dict(run, status='PAUSED', wait_reason='LINK_LOST')
        clock[0] = kst(3, 10, 0, 5)
        with ExitStack() as stack:
            wa = stack.enter_context(agent_ws(client, seeded, 'mine'))
            wa.send_json(dict(hello(), latched=False, run=paused))
            moving = case in ('moved_then_paused', 'no_link', 'still_moving')
            a = (Moving if moving else Deaf)(wa, soc=90.0, floor=where)
            bodies = (a, b)
            a.run = paused
            lost = case != 'planned_drop'
            for i in range(8):
                clock[0] = kst(3, 10, 0, 6 + i)
                tick(client, sched, a, b)
            if lost:
                assert not [f for f in b.seen if f.get('t') == 'run.start']  # 60 초 안: 아직 원본 차례
                mark = rt.relinked_runs[mine]
                rt.relinked_runs[mine] = (mark[0], mark[1] - 61, *mark[2:])  # 재접속 뒤 61 초가 지남
            if moving:
                # Codex 1203p 5 · 6 차: 60 초 경계에서 원본이 이미 움직이고 회수 stop 이 늦게 닿는다. 서기 전에는 출발 0.
                a.holding = True
                for i in range(6):
                    clock[0] = kst(3, 10, 1, i)
                    tick(client, sched, *bodies)
                assert not [f for f in b.seen if f.get('t') == 'run.start']
                assert rt.relink_stopping[mine][0] == run['run_id']
                if case == 'moved_then_paused':
                    # 6 차 1: 늦게 닿은 stop 을 적용하고 PAUSED · 사유 없음 · 0 출력 (LINK_LOST 아님) 으로 선다
                    a.release()
                    a.run = dict(paused, wait_reason=None)
                    a.state()
                elif case == 'no_link':
                    stack.close()  # 6 차 2: 정지 확인 전에 원본 소켓이 닫히고 다시 붙지 않는다
                    bodies = (b,)
                    for i in range(3):
                        clock[0] = kst(3, 10, 1, 6 + i)
                        tick(client, sched, *bodies)
                    assert not [f for f in b.seen if f.get('t') == 'run.start']  # SOURCE_QUIET 전
                else:
                    # 6 차 3: 회수 뒤 10 초가 지나도 원본이 움직인다: 출발하지 않고 STOP 을 다시 보낸다
                    before = sum(f.get('t') == 'stop' for f in a.seen)
                    age(rt, run['run_id'], 11)
                    for i in range(4):
                        clock[0] = kst(3, 10, 1, 6 + i)
                        tick(client, sched, *bodies)
                    assert not [f for f in b.seen if f.get('t') == 'run.start']
                    assert sum(f.get('t') == 'stop' for f in a.seen) > before
                    assert len(events(seeded, 'SHIFT_SOURCE_STILL_MOVING')) == 1
                    a.release()  # 다시 보낸 stop 을 적용하고 0 출력: 그 뒤에야 출발
            for i in range(20):
                clock[0] = kst(3, 10, 1, 10 + i)
                if case in ('planned_drop', 'no_link'):
                    age(rt, run['run_id'], 4)  # 원본이 서 있는 (보고 0 출력 · 연결 없음) 채 SOURCE_QUIET 가 지남
                tick(client, sched, *bodies)
                if any(f.get('t') == 'run.start' for f in b.seen):
                    break
            if moving:
                assert a.holding is False or case == 'no_link'
            starts = [f for f in b.seen if f.get('t') == 'run.start']
            assert len(starts) == 1 and starts[0]['start_from'] == 1, starts
            [(_, robot, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
            assert data['reason'] == 'LINK_LOST' and robot == seeded['robots']['mine']
            assert data.get('source_stop') == {'resume_lost': 'CONFIRMED', 'planned_drop': 'STILL',
                                               'moved_then_paused': 'CONFIRMED', 'no_link': 'NO_LINK',
                                               'still_moving': 'CONFIRMED'}[case], data
            resumes = [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'resume']
            # 같은 resume (같은 request_id) 을 UNLOCK_EVERY 마다 다시 보내는 것은 한 지시다. 뜻: 원본에 이어 가기 지시는 하나뿐
            assert len({f['request_id'] for f in resumes}) == (1 if lost else 0)
            # Codex VERIFY-SIMREAL 4: 같은 지시를 다시 낸 조종권도 하나뿐 (회수 · 재발급이 두 번 돌지 않음)
            assert len({f['lease_id'] for f in resumes}) == (1 if lost else 0)
            # Codex 1203p 4 차: 대기조 출발과 같은 틱에 원본 RUN 조종권을 거뒀다 (lease null 다음 stop). 인계 전에 보낸
            # resume 이 늦게 닿아도 에이전트에는 그 lease 가 없다 (에이전트 시험 test_run_relay ... [revoked])
            assert rt.arbiter.robot(mine).holder is None and rt.arbiter.robot(mine).transfer is None
            if lost:
                after = a.seen[a.seen.index(resumes[0]) + 1:]
                nulls = [i for i, f in enumerate(after) if f.get('t') == 'lease' and f.get('lease_id') is None]
                stops = [i for i, f in enumerate(after) if f.get('t') == 'stop']
                assert nulls and stops and nulls[0] < stops[-1], after
                assert after[nulls[0]].get('cause') == 'run_paused'
                assert mine not in rt.scheduled_runs
        # 원본이 그 뒤에 다시 붙어도 넘어간 실행을 잡지 않는다 (RUN 조종권 · resume 0)
        with agent_ws(client, seeded, 'mine') as wa:
            wa.send_json(dict(hello(), latched=False, run=paused))
            a = Deaf(wa, soc=90.0, floor=where)
            a.run = paused
            for i in range(10):
                clock[0] = kst(3, 10, 2, i)
                tick(client, sched, a, b)
            assert not [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') in ('resume', 'unlock')]
            holder = rt.arbiter.robot(mine).holder
            assert holder is None or holder.holder_type != 'RUN'
            assert mine not in rt.relinked_runs
            assert sum(f.get('t') == 'run.start' for f in b.seen) == 1
