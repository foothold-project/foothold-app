"""Low-battery decisions use the existing route and explicit charged reserve."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server import scheduler as S
from apps.server.fh_server.models import Assignment, Event, Robot, Run, RunStep, ScenarioVersion
from apps.server.fh_server.sim_low_battery import (HANDOVER, RETURN, RETURN_READY, claim_handover, needs_return, return_request_id)
from .test_mission_handover import Agent, pair, store_run, tick  # noqa: F401
from .test_run_scheduler import add_slot, agent_ws, demo, slot_row  # noqa: F401
from .test_realtime import app_token, hello


@pytest.mark.parametrize(('soc', 'minutes', 'expected'), [(10.1, 2, False),
    (10, 18, False), (10, 2, True), (7.5, 2, True), (0, 0, False),
    (10, None, False)])
def test_only_positive_low_battery_with_insufficient_range_returns(soc, minutes, expected):
    location = dict(x=0, y=0, floor_id='floor', map_version_id='map')
    dock = dict(location, x=10)
    route = dict(run_id='run', floor_id='floor', map_version_id='map', points=[(5, 0), (90, 0)])
    reported = dict(run_id='run', status='MOVING', progress={'done': 1, 'total': 2})
    run = SimpleNamespace(plan={'finish': {'mode': 'STAY'}})
    state = dict(location=location, reported_run=reported, battery={'soc': soc, 'minutes_left': minutes})
    assert needs_return(state, route, run, dock) is expected


class BatteryAgent(Agent):
    minutes = 30
    x = 1.0

    def state(self):
        floor, version = self.floor
        body = dict(t='state', pose={'floor_id': floor, 'map_version_id': version, 'x': self.x, 'y': 2.,
                                     'yaw': 0., 'confidence': 1.}, speed=None,
                    battery={'soc': self.soc, 'minutes_left': self.minutes}, latched=self.latched,
                    stop_gen=self.gen, stop_ref=self.stop_ref, applied=[0, 0, 0], mode='FREE',
                    reported_run=self.run)
        if self.run_result is not None:
            body['run_result'] = self.run_result
        self.ws.send_json(body)


def configure(sched, seeded, good, *, reserve_sim=True):
    a, b = seeded['robots']['mine'], seeded['robots']['theirs']
    sched.low_battery_pairs = ((a, b),)
    sched.paired_simulators = frozenset((a, b))
    with sched.factory.begin() as db:
        for robot_id in (a, b):
            row = db.get(Robot, robot_id)
            row.simulation = robot_id == a or reserve_sim
            row.demo = robot_id == b and reserve_sim
            row.sim_state, row.sim_generation = ('ACTIVE', 1) if row.simulation else ('IDLE', 0)
            row.sim_manager_instance_id = uuid4() if row.simulation else None
        db.get(Robot, a).charge_pose = dict(x=4., y=2., yaw=0.,
            floor_id=good['floor_id'], map_version_id=good['map_version_id'])
        src = db.get(Assignment, UUID(good['assignment_id']))
        backup = Assignment(org_id=seeded['org'], robot_id=b, scenario_version_id=src.scenario_version_id,
            status='ACTIVE', memo='', created_by=seeded['users']['admin'])
        db.add(backup)
        db.flush()
        return a, b, backup.id


def source_run(client, sched, seeded, good, slot_id, a, b=None):
    for _ in range(40):
        tick(client, sched, *((a,) if b is None else (a, b)))
        if slot_row(seeded, slot_id)['state'] == 'STARTED':
            break
    assert slot_row(seeded, slot_id)['state'] == 'STARTED'
    rid = S.run_id_for(slot_id)
    store_run(seeded, good, str(rid))
    a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db, db.begin():
        run = db.get(Run, rid)
        run.plan = {'segments': [{'floor_id': good['floor_id'], 'map_version_id': good['map_version_id'],
                                  'goals': [{'x': x, 'y': 2} for x in (1, 40, 80)]}],
                    'finish': {'mode': 'STAY'}}
        db.add_all([RunStep(org_id=seeded['org'], run_id=rid, idx=i, status='DONE' if i == 0 else 'PENDING')
                    for i in range(3)])
    engine.dispose()
    return rid


def history(sched, code):
    with sched.factory() as db:
        return list(db.scalars(select(Event).where(Event.code == code)))


def returns(agent):
    return [frame for frame in agent.seen if frame.get('t') == 'run.control' and frame.get('op') == 'return']


def complete_return(sched, rid):
    with sched.factory.begin() as db:
        # Substitute for the authenticated agent journal in this fake-agent scenario.
        for idx in (1, 2):
            step = db.get(RunStep, (rid, idx))
            step.status, step.results = 'SKIPPED', {'mode': 'SKIPPED', 'reason': 'OPERATOR_RETURN'}
        run = db.get(Run, rid)
        run.status = 'CANCELED'
        db.add(Event(org_id=run.org_id, robot_id=run.robot_id, run_id=rid, category='RUN', code=RETURN_READY,
                     message='ready', data={'start_idx': 1}))


def test_keeps_work_with_range_then_hands_off_once_after_confirmed_cutoff(pair, seeded):
    client, sched, clock, good, slot_id = pair
    aid, bid, assignment = configure(sched, seeded, good)
    floor = (good['floor_id'], good['map_version_id'])
    with agent_ws(client, seeded) as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = BatteryAgent(wa, floor=floor), BatteryAgent(wb, floor=floor)
        old = source_run(client, sched, seeded, good, slot_id, a, b)
        a.soc, a.minutes = 10, 20
        tick(client, sched, a, b, n=2)
        assert not returns(a) and not history(sched, RETURN)
        a.minutes = 3
        tick(client, sched, a, b, n=2)
        assert [frame['request_id'] for frame in returns(a)] == [return_request_id(old)]
        assert not history(sched, HANDOVER) and 'run.start' not in b.kinds()
        complete_return(sched, old)
        a.run['status'] = 'CANCELED'
        a.x = 4.0
        tick(client, sched, a, b, n=8)
        frames = [frame for frame in b.seen if frame.get('t') == 'run.start']
        assert len(frames) == 1
        new = frames[0]
        assert new['run_id'] != str(old) and new['start_from'] == 1
        assert new['assignment_id'] == str(assignment) and new['scenario_id'] == good['scenario_id']
        assert b.run['progress'] == {'done': 1, 'total': 3}
        assert any(frame.get('t') == 'sim.charge' and frame['on'] for frame in a.seen)
        response = client.get('/api/v1/robots/availability', headers=app_token(client, 'admin'),
            params={'start': clock[0].isoformat(), 'end': (clock[0] + timedelta(minutes=1)).isoformat()})
        assert response.status_code == 200, response.text
        available = next(row for row in response.json()['items'] if row['robot_id'] == str(aid))
        assert (available['state'], available['busy_label'], available['busy_slot_id']) == ('CHARGING', '충전 중', None)

        replacement = S.Scheduler(sched.rt, sched.factory, sched.org_id, clock=sched.clock,
                                  low_battery_pairs=sched.low_battery_pairs)
        tick(client, replacement, a, b, n=3)
        assert b.kinds().count('run.start') == 1 and len(returns(a)) == 1
    [claimed] = history(sched, HANDOVER)
    assert claimed.run_id == old and claimed.data['to_run_id'] == new['run_id']
    with sched.factory() as db:
        run = db.get(Run, old)
        version = db.get(ScenarioVersion, run.scenario_version_id)
        assert (run.robot_id, run.status, db.get(RunStep, (old, 0)).status) == (aid, 'CANCELED', 'DONE')
        assert (db.get(Assignment, assignment).robot_id, version.scenario_id) == (bid, UUID(good['scenario_id']))
        assert db.get(Robot, aid).sim_generation == 1 and db.get(Robot, bid).sim_generation == 1


@pytest.mark.parametrize('reserve', ['offline', 'real', 'maintenance'])
def test_empty_reserve_never_delays_return_or_targets_real(pair, seeded, reserve):
    client, sched, clock, good, slot_id = pair
    configure(sched, seeded, good, reserve_sim=reserve != 'real')
    floor = (good['floor_id'], good['map_version_id'])
    if reserve == 'maintenance':
        add_slot(seeded, robot='theirs', kind='MAINTENANCE', start=clock[0] - timedelta(minutes=1))
    with ExitStack() as stack:
        wa = stack.enter_context(agent_ws(client, seeded))
        wa.send_json(hello())
        a = BatteryAgent(wa, floor=floor)
        b = None
        if reserve != 'offline':
            wb = stack.enter_context(agent_ws(client, seeded, 'theirs'))
            wb.send_json(hello())
            b = BatteryAgent(wb, floor=floor)
        agents = (a, b) if b else (a,)
        old = source_run(client, sched, seeded, good, slot_id, a, b)
        a.soc, a.minutes = 9, 1
        tick(client, sched, *agents, n=2)
        assert len(returns(a)) == 1
        complete_return(sched, old)
        a.run['status'] = 'CANCELED'
        a.x = 4.0
        tick(client, sched, *agents, n=3)
        assert not history(sched, HANDOVER)
        assert b is None or 'run.start' not in b.kinds()


def test_concurrent_claims_keep_only_one_durable_handover(pair, seeded):
    client, sched, clock, good, slot_id = pair
    a, b, _ = configure(sched, seeded, good)
    old = uuid4()
    store_run(seeded, good, str(old))
    with sched.factory.begin() as db:
        db.add(Event(org_id=seeded['org'], robot_id=a, run_id=old, category='RUN', code=RETURN, message='return'))
        db.add(RunStep(org_id=seeded['org'], run_id=old, idx=2, status='SKIPPED',
                       results={'mode': 'SKIPPED', 'reason': 'OPERATOR_RETURN'}))
    loc = dict(floor_id=good['floor_id'], map_version_id=good['map_version_id'])
    assert claim_handover(sched.factory, sched.org_id, a, b, loc, clock[0]) is None  # a manual skip is not proof
    with sched.factory.begin() as db:
        db.add(Event(org_id=seeded['org'], robot_id=a, run_id=old, category='RUN', code=RETURN_READY,
                     message='ready', data={'start_idx': 2}))
    with ThreadPoolExecutor(max_workers=2) as pool:
        claims = list(pool.map(lambda _: claim_handover(sched.factory, sched.org_id, a, b, loc, clock[0]), range(2)))
    [item] = [claim for claim in claims if claim]
    assert item['start_from'] == 2
    replacement = S.Scheduler(sched.rt, sched.factory, sched.org_id)
    assert claim_handover(replacement.factory, replacement.org_id, a, b, loc, clock[0]) is None
    assert len(history(replacement, HANDOVER)) == 1
