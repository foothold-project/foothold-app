"""근무조 충전 · 대신 맡기 (Codex 12/03 4 차 반려 재현을 시험으로).

a. 충전 (자동 칸 · 예약 칸 · 도크) 중 사람이 조종권을 쥐면 충전을 끄고 충전 칸을 끝낸다. 자격 판단과 칸 쓰기 사이에
   조종권을 받아도 켜지 않는다.
b. 도크에 있어도 정비 중이면 충전하지 않는다.
c. 원래 로봇을 사람이 조종 중이면 대신 맡기를 열지 않는다. 대신 맡기가 시작된 순찰의 원래 실행은 resume 을 거절한다.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
from uuid import uuid4

import pytest

from apps.server.fh_server import scheduler, shift
from .test_lease_return_to_run import _holder, _pump_until, _take_during_run
from .test_mission_handover import store_run, tick
from .test_realtime import hello, receive, reply, send
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import add_slot, agent_ws, app_token, screen, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, kst, set_robots
from sqlalchemy import create_engine, text


def swaps(seeded, rid):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with engine.connect() as c:
            return list(c.execute(text("SELECT start_at, end_at FROM schedule_slots WHERE robot_id = :r "
                                       "AND kind = 'BATTERY_SWAP' ORDER BY start_at"), dict(r=rid)))
    finally:
        engine.dispose()


@pytest.mark.parametrize('origin', ['automatic', 'reservation', 'dock'])
def test_user_lease_ends_charge(demo, seeded, origin):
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
        before = [f for f in a.seen if f['t'] == 'sim.charge']
        assert before[-1]['on'] is True and before[-1]['until']
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            assert _pump_until(a, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            clock[0] += timedelta(minutes=1)
            tick(client, sched, a, n=3)
            after = [f for f in a.seen if f['t'] == 'sim.charge']
            assert _holder(sched.rt, rid).lease_id == lease
            assert after[-1]['on'] is False
            assert not any(f.get('on') for f in after[len(before):])
            if origin != 'dock':  # 충전 칸은 지금 끝났다 (가용성 CHARGING 아님 · 다음 틱에 다시 켜지지 않음)
                assert all(end <= clock[0] for _, end in swaps(seeded, rid))
            clock[0] += timedelta(minutes=2)
            tick(client, sched, a, n=3)
            assert not any(f.get('on') for f in [f for f in a.seen if f['t'] == 'sim.charge'][len(before):])


def test_charge_open_racing_user_lease_stays_off(demo, seeded, monkeypatch):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    clock[0] = kst(3, 10, 1)
    rid = str(seeded['robots']['mine'])
    in_open, continue_open = Event(), Event()
    original = shift.open_charge

    def gate(*args):
        in_open.set()
        assert continue_open.wait(5)
        return original(*args)

    monkeypatch.setattr(shift, 'open_charge', gate)
    with agent_ws(client, seeded, 'mine') as ws, screen(client, app_token(client)) as sc:
        ws.send_json(hello())
        a = Worker(ws, soc=25., floor=where)
        assert _pump_until(a, lambda: sched.rt.agents[rid].state.get('battery', {}).get('soc') == 25.)
        with ThreadPoolExecutor(1) as tasks:
            pending = tasks.submit(client.portal.call, sched.tick)
            try:
                assert in_open.wait(4)
                assert reply(sc, send(sc, 'lease.take', rid))['ok']
                assert _pump_until(a, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
            finally:
                continue_open.set()
            pending.result(timeout=7)
        a.pump()
        assert _holder(sched.rt, rid).holder_type == 'USER'
        assert not [f for f in a.seen if f['t'] == 'sim.charge' and f['on']]
        assert all(end <= clock[0] for _, end in swaps(seeded, rid))


def test_no_dock_charge_during_maintenance(demo, seeded):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY',
        charge_pose=dict(floor_id=where[0], map_version_id=where[1], x=1., y=2., yaw=0.)))
    start = kst(3, 10, 0)
    add_slot(seeded, kind='MAINTENANCE', start=start, minutes=30)
    clock[0] = start + timedelta(minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=25., floor=where)
        tick(client, sched, a, n=3)
        assert not [f for f in a.seen if f['t'] == 'sim.charge' and f['on']]
        clock[0] = start + timedelta(minutes=31)  # 정비가 끝나면 도크 충전이 다시 켜진다
        tick(client, sched, a, n=3)
        assert [f for f in a.seen if f['t'] == 'sim.charge' and f['on']]


def _started(client, sched, seeded, good, at):
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one']))
    sid = add_slot(seeded, good, start=at)
    return sid


def test_no_substitute_while_source_under_user_control(demo, seeded):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    at = kst(3, 10, 0)
    sid = _started(client, sched, seeded, good, at)
    clock[0] = at + timedelta(seconds=1)
    rid = str(seeded['robots']['mine'])
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=80., floor=where), Worker(wb, soc=80., floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, sid)['state'] == 'STARTED':
                break
        assert slot_row(seeded, sid)['state'] == 'STARTED'
        run = str(scheduler.run_id_for(sid))
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        store_run(seeded, good, run)
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(sched.rt, a, sc, rid)
            clock[0] = at + timedelta(minutes=2)
            a.joints = [45] * 11 + [63]
            tick(client, sched, a, b, n=14)
            assert not events(seeded, 'SHIFT_SUBSTITUTED')
            with pytest.raises(AttributeError):  # 대신 맡기 칸이 없다
                slot_row(seeded, shift.substitute_slot_id(sid))
            assert not [f for f in b.seen if f['t'] == 'run.start']
            a.joints = [45] * 12
            tick(client, sched, a, b)
            resume = reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run,
                                    screen_id=str(uuid4()), op='resume'))
            a.pump()
            assert resume['ok'] and a.run['status'] == 'MOVING' and (b.run or {}).get('status') != 'MOVING'


def test_handed_over_run_refuses_resume(demo, seeded):
    """대신 맡기가 시작된 뒤 사람이 원래 로봇의 조종권을 받아도 원래 실행은 다시 걷지 않는다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = good['floor_id'], good['map_version_id']
    at = kst(3, 10, 0)
    sid = _started(client, sched, seeded, good, at)
    clock[0] = at + timedelta(seconds=1)
    rid = str(seeded['robots']['mine'])
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=80., floor=where), Worker(wb, soc=80., floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, sid)['state'] == 'STARTED':
                break
        run = str(scheduler.run_id_for(sid))
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        store_run(seeded, good, run)
        clock[0] = at + timedelta(minutes=2)
        a.joints = [45] * 11 + [63]
        tick(client, sched, a, b, n=14)
        sub = shift.substitute_slot_id(sid)
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert run in sched.rt.handed_over_runs
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(sched.rt, a, sc, rid)
            a.joints = [45] * 12
            tick(client, sched, a, b)
            resume = reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run,
                                    screen_id=str(uuid4()), op='resume'))
            a.pump()
            assert not resume['ok'] and a.run['status'] != 'MOVING'
