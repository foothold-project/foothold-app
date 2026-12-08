"""Codex 5 차 반려 재현 (12/03): 충전 OFF 가 사람 명령보다 먼저, 대신 맡기 확정 중 조종권, 도크 · 정비 경계, 표지 길 권한."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event as AuditEvent, ScheduleSlot, User
from apps.server.tests.conftest import client, migrated, postgres, seeded
from apps.server.tests.test_duty_slots import AT, duty, maps, scenario
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until, _take_during_run
from apps.server.tests.test_maps import auth
from apps.server.tests.test_mission_handover import store_run, tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import add_slot, agent_ws, app_token, demo, screen, slot_row
from apps.server.tests.test_shift_rotation import Worker, events, kst, set_robots


@pytest.mark.parametrize('origin', ['automatic', 'reservation', 'dock'])
def test_charge_should_stop_before_first_manual_command(demo, seeded, origin):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    config = dict(simulation=True, demo=True, shift_crew='DAY')
    if origin == 'dock':
        config['charge_pose'] = dict(floor_id=where[0], map_version_id=where[1], x=1., y=2., yaw=0.)
    set_robots(seeded, mine=config)
    start = kst(3, 10, 0)
    if origin == 'reservation':
        add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=30)
    rid = str(seeded['robots']['mine'])
    clock[0] = start + timedelta(minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=25. if origin == 'automatic' else 80., floor=where)
        tick(client, sched, a, n=3)
        assert [f for f in a.seen if f['t'] == 'sim.charge'][-1]['on']
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            assert _pump_until(a, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            accepted = reply(sc, send(sc, 'cmd', rid, lease_id=lease, seq=1, axes=[.5, 0, 0]))
            a.pump()
            cmd_idx = next(i for i, f in enumerate(a.seen) if f['t'] == 'cmd' and f['axes'][0] != 0)
            charge_when_forwarded = [f['on'] for f in a.seen[:cmd_idx] if f['t'] == 'sim.charge'][-1]
            clock[0] += timedelta(seconds=1)
            tick(client, sched, a)
            charge_after_tick = [f['on'] for f in a.seen if f['t'] == 'sim.charge'][-1]
            print(f'{origin}: holder=USER cmd_ok={accepted["ok"]} charge_on_at_cmd={charge_when_forwarded} charge_on_after_tick={charge_after_tick}')
            assert accepted['ok']
            assert not charge_after_tick
            assert not charge_when_forwarded


@pytest.mark.parametrize('trigger', ['OVERHEAT', 'BATTERY_LOW'])
def test_source_resume_races_substitute_claim(demo, seeded, monkeypatch, trigger):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one']))
    at = kst(3, 10, 0)
    sid = add_slot(seeded, good, start=at)
    clock[0] = at + timedelta(seconds=1)
    rid = str(seeded['robots']['mine'])
    run = str(scheduler.run_id_for(sid))
    claim_entered, claim_continue = Event(), Event()
    original = shift.claim

    def gate(*args, **kw):   # claim 의 키워드 (connected · photo_ok) 도 넘긴다
        claim_entered.set()
        assert claim_continue.wait(10)
        return original(*args, **kw)

    monkeypatch.setattr(shift, 'claim', gate)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello())
        wb.send_json(hello())
        a, b = Worker(wa, soc=80., floor=where), Worker(wb, soc=80., floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, sid)['state'] == 'STARTED':
                break
        assert slot_row(seeded, sid)['state'] == 'STARTED'
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        store_run(seeded, good, run)
        with screen(client, app_token(client)) as sc:
            clock[0] = at + timedelta(minutes=2)
            if trigger == 'OVERHEAT':
                a.joints = [45] * 11 + [63]
            else:
                a.soc = min(25., float(sched.settings.battery_low_pct))
            a.pump()
            b.pump()
            assert _pump_until(a, lambda: shift.trouble(sched.rt.agents[rid].state, sched.settings) == trigger)
            with ThreadPoolExecutor(1) as tasks:
                pending = tasks.submit(client.portal.call, sched.tick)
                try:
                    assert claim_entered.wait(5)
                    lease = _take_during_run(sched.rt, a, sc, rid)
                    if trigger == 'OVERHEAT':
                        a.joints = [45] * 12
                        assert _pump_until(a, lambda: shift.trouble(sched.rt.agents[rid].state, sched.settings) is None)
                    else:
                        a.pump()
                        assert shift.trouble(sched.rt.agents[rid].state, sched.settings) == trigger
                    resume = reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run,
                                            screen_id=str(uuid4()), op='resume'))
                    a.pump()
                    assert resume['ok'] and a.run['status'] == 'MOVING'
                finally:
                    claim_continue.set()
                pending.result(timeout=10)
            sub = shift.substitute_slot_id(sid)
            for _ in range(24):
                tick(client, sched, a, b)
                if (b.run or {}).get('status') == 'MOVING' and run in getattr(sched.rt, 'handed_over_runs', set()):
                    break
            if not b.run:  # 고친 뒤: 확정 동안 사람이 조종권을 받았으면 대체 칸은 시작하지 않고 FAILED 로 닫힌다
                try:
                    state = slot_row(seeded, sub)['state']
                except AttributeError:  # 칸이 없다
                    state = None
                print(f'{trigger}: USER took source during shift.claim; resume={resume["ok"]} substitute_slot={state} '
                      f'source={a.run["status"]} substitute_started=0')
                assert state in (None, 'FAILED')
                assert not any(f['t'] == 'run.start' for f in b.seen)
                return
            first = next(f for f in a.seen if f['t'] == 'run.start')
            second = next(f for f in b.seen if f['t'] == 'run.start')
            assert (first['scenario_id'], first['scenario_version']) == (second['scenario_id'], second['scenario_version'])
            returns = sum(f['t'] == 'run.control' and f.get('op') == 'return' for f in a.seen)
            print(f'{trigger}: USER took source during shift.claim; resume={resume["ok"]} same_scenario=true '
                  f'subslot_state={slot_row(seeded, sub)["state"]} source={a.run["status"]} '
                  f'substitute={b.run["status"]} source_step={a.run["step"]} substitute_step={b.run["step"]} '
                  f'source_return_frames={returns} source_holder={_holder(sched.rt, rid).holder_type}')
            assert (a.run['status'], b.run['status']) != ('MOVING', 'MOVING')


def test_live_dock_stops_at_maintenance_boundary(demo, seeded):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY',
        charge_pose=dict(floor_id=where[0], map_version_id=where[1], x=1., y=2., yaw=0.)))
    start = kst(3, 10, 0)
    add_slot(seeded, kind='MAINTENANCE', start=start, minutes=30)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=80., floor=where)
        measurements = []
        for offset in (-1, 0, 15, 30):
            clock[0] = start + timedelta(minutes=offset)
            tick(client, sched, a, n=3)
            measurements.append([frame['on'] for frame in a.seen if frame['t'] == 'sim.charge'][-1])
        print(f'dock at 09:59, 10:00, 10:15, 10:30: {measurements}')
        assert measurements == [True, False, False, True]


def test_mark_route_permission_rollback_and_audit(duty, seeded):
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/slots', headers=admin, json=body(memo='independent'))
    assert made.status_code == 201, made.text
    sid = made.json()['id']
    path = f'/api/v1/schedule/duty-slots/{sid}/duty'

    def snapshot():
        with factory() as db:
            row = db.get(ScheduleSlot, UUID(sid))
            return {column.key: getattr(row, column.key) for column in row.__table__.columns}

    before = snapshot()
    assert before['duty'] is False
    denied = http.post(path, headers=auth(http, 'one'), json={'duty': True})
    unauth = http.post(path, json={'duty': True})
    with factory() as db:
        foreign_org = db.get(User, seeded['users']['foreign']).org_id
    foreign_app = create_app(Settings(seeded['urls']['app'], foreign_org))
    try:
        with TestClient(foreign_app, base_url='https://testserver') as other:
            foreign = other.post(path, headers=auth(other, 'foreign'), json={'duty': True})
    finally:
        foreign_app.state.engine.dispose()
    assert denied.status_code == 403 and foreign.status_code == 404
    assert unauth.status_code == 401
    assert snapshot() == before
    marked = http.post(path, headers=admin, json={'duty': True})
    repeated = http.post(path, headers=admin, json={'duty': True})
    blocked_rollback = http.post(path, headers=auth(http, 'one'), json={'duty': False})
    assert marked.status_code == repeated.status_code == 200
    assert marked.json() == {'id': sid, 'duty': True, 'changed': True}
    assert repeated.json() == {'id': sid, 'duty': True, 'changed': False}
    assert blocked_rollback.status_code == 403
    assert snapshot() == {**before, 'duty': True}
    reverted = http.post(path, headers=admin, json={'duty': False})
    already = http.post(path, headers=admin, json={'duty': False})
    assert reverted.json() == {'id': sid, 'duty': False, 'changed': True}
    assert already.json() == {'id': sid, 'duty': False, 'changed': False}
    assert snapshot() == before
    with factory() as db:
        audits = db.scalars(select(AuditEvent).where(AuditEvent.code == 'SCHEDULE_SLOT_UPDATED',
                            AuditEvent.data['slot_id'].astext == sid)).all()
        assert len(audits) == 2 and {e.user_id for e in audits} == {seeded['users']['admin']}
    assert http.post(path, headers=admin, json={'duty': True}).status_code == 200
    with factory.begin() as db:
        row = db.get(ScheduleSlot, UUID(sid))
        row.run_state, row.run_at, row.run_id = 'STARTED', AT, uuid4()
    live = http.post(path, headers=admin, json={'duty': False})
    assert live.status_code == 409 and live.json()['error']['code'] == 'SCHEDULE_SLOT_RUN'
    assert snapshot()['duty'] is True
    print('mark: no auth 401, operator 403, other-org admin 404, admin true/false 200, repeat no-op, two audits, started rollback 409')
