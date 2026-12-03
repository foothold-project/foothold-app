"""Codex 9 차 반려 재현 (12/03) 을 고친 뒤 기대로: 잠긴 충전 칸이 틱 전체를 막지 않고, 시작 직후 붙기 전 순찰은 붙으면 시작한다."""
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event

from sqlalchemy import select, text
from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Organization, ScheduleSlot
from apps.server.tests.test_lease_return_to_run import _pump_until
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import (
    FakeAgent, add_slot, agent_ws, app_token, demo, run_ticks, screen, slot_row,
)
from apps.server.tests.test_realtime import hello, reply, send
from apps.server.tests.test_shift_rotation import Worker, set_robots, kst


def test_locked_charge_row_does_not_hold_the_tick(demo, seeded, monkeypatch):
    client, sched, clock = demo
    mine = seeded['robots']['mine']
    due = kst(3, 10, 50)
    clock[0] = due
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one']))
    charge = add_slot(seeded, kind='BATTERY_SWAP', start=due - timedelta(minutes=10))
    good = synthetic_assignment(seeded)
    other = add_slot(seeded, good, robot='theirs', start=due, assignment=False, minutes=1)
    mine_patrol = add_slot(seeded, good, start=due, minutes=2)
    with sched.factory.begin() as db:
        db.get(Organization, seeded['org']).settings = {'shift_change_times': ['07:00', '19:00']}
    entered_end, entered_claim, entered_recharge = Event(), Event(), Event()
    original_end, original_claim, original_recharge = shift.end_charge, scheduler.claim_due, shift.recharge

    def observe_end(*args, **kwargs):
        entered_end.set()
        return original_end(*args, **kwargs)

    def observe_claim(*args, **kwargs):
        entered_claim.set()
        return original_claim(*args, **kwargs)

    async def observe_recharge(*args, **kwargs):
        entered_recharge.set()
        return await original_recharge(*args, **kwargs)

    monkeypatch.setattr(shift, 'end_charge', observe_end)
    monkeypatch.setattr(scheduler, 'claim_due', observe_claim)
    monkeypatch.setattr(shift, 'recharge', observe_recharge)
    with agent_ws(client, seeded, 'mine') as ws, agent_ws(client, seeded, 'theirs') as other_ws, \
            screen(client, app_token(client)) as sc, ThreadPoolExecutor(1) as worker:
        ws.send_json(hello()); other_ws.send_json(hello())
        worker_agent = Worker(ws, soc=60.)
        other_agent = Worker(other_ws, soc=25.)
        theirs = str(seeded['robots']['theirs'])
        assert _pump_until(worker_agent, lambda: str(mine) in sched.rt.agents and sched.rt.agents[str(mine)].state.get('battery', {}).get('soc') == 60.)
        assert _pump_until(other_agent, lambda: theirs in sched.rt.agents and sched.rt.agents[theirs].state.get('battery', {}).get('soc') == 25.)
        assert reply(sc, send(sc, 'lease.take', str(mine)))['ok']
        assert sched.user_holds(str(mine))
        with sched.factory.begin() as holder:
            assert holder.scalar(select(ScheduleSlot.id).where(ScheduleSlot.id == charge).with_for_update()) == charge
            # 고친 뒤: 잠긴 충전 칸을 기다리지 않는다. 틱이 끝나고 다른 로봇의 순찰 · 자동 충전이 이 틱에 처리된다.
            worker.submit(client.portal.call, sched.tick).result(5)
            other_agent.pump()
            before, own = slot_row(seeded, other), slot_row(seeded, mine_patrol)
            charging = any(f['on'] for f in other_agent.seen if f['t'] == 'sim.charge')
            with sched.factory() as db:
                still = db.scalar(select(ScheduleSlot.end_at).where(ScheduleSlot.id == charge))
            print(f'locked: claim={entered_claim.is_set()} recharge={entered_recharge.is_set()} other={before} '
                  f'own={own} other_charging={charging} charge_end_unchanged={still != due}')
            assert entered_claim.is_set() and entered_recharge.is_set()
            assert before['code'] == 'NO_ASSIGNMENT' and charging
            assert own['state'] is None  # 잠긴 칸의 로봇 순찰만 미룸
        clock[0] = due + timedelta(seconds=1)
        client.portal.call(sched.tick)
        with sched.factory() as db:
            charge_end = db.scalar(select(ScheduleSlot.end_at).where(ScheduleSlot.id == charge))
        own = slot_row(seeded, mine_patrol)
        print(f'released: own={own} charge_ended_next_tick={charge_end == clock[0]}')
        assert charge_end == clock[0] and own['code'] != 'CHARGING'


def test_claim_retries_while_locked_and_terminates_at_window_end(demo, seeded):
    _, sched, _ = demo
    mine = seeded['robots']['mine']
    due = kst(3, 10, 50)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one']))
    charge = add_slot(seeded, kind='BATTERY_SWAP', start=due - timedelta(minutes=10))
    good = synthetic_assignment(seeded)
    first = add_slot(seeded, good, start=due, minutes=1)
    other = add_slot(seeded, good, robot='theirs', start=due, assignment=False, minutes=1)
    with sched.factory.begin() as holder:
        assert holder.scalar(select(ScheduleSlot.id).where(ScheduleSlot.id == charge).with_for_update()) == charge
        skipped = []
        for seconds in (0, 1, 59, 60):
            assert scheduler.claim_due(sched.factory, seeded['org'], due + timedelta(seconds=seconds),
                                       user_holds=lambda rid: rid == str(mine), skipped=skipped) == []
            row = slot_row(seeded, first)
            print(f'claim +{seconds}s: own={row["state"]}/{row["code"]}, other={slot_row(seeded, other)["code"]}')
            if seconds < 60:
                assert row == dict(state=None, run_id=None, code=None)
            else:
                assert row['state'] == 'MISSED' and row['code'] == 'WINDOW_PASSED'
            assert slot_row(seeded, other)['code'] == 'NO_ASSIGNMENT'
        assert skipped == []


def test_startup_due_patrol_starts_once_sim_connects(demo, seeded):
    client, sched, clock = demo
    due = kst(3, 10, 50)
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY',
                                shift_group='ON_DUTY'))
    slot = add_slot(seeded, good, start=due, minutes=30)
    with sched.factory.begin() as db:
        db.get(ScheduleSlot, slot).duty = True
    clock[0] = due
    client.portal.call(sched.tick)
    offline = slot_row(seeded, slot)
    assert offline == dict(state=None, run_id=None, code=None)  # 고친 뒤: 붙기 전에는 잡지 않는다
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        robot = str(seeded['robots']['mine'])
        body = Worker(ws, soc=60., floor=(good['floor_id'], good['map_version_id']))
        assert _pump_until(body, lambda: robot in sched.rt.agents
                           and sched.rt.agents[robot].state.get('battery', {}).get('soc') == 60.)
        for _ in range(10):  # 잡은 뒤 시작 기계 (GRANT -> START) 가 몇 틱에 걸쳐 run.start 를 보낸다
            clock[0] += timedelta(seconds=2)
            client.portal.call(sched.tick)
            body.pump()
            if 'run.start' in body.kinds():
                break
        online = slot_row(seeded, slot)
        print(f'cold start: before_connected={offline["state"]}/{offline["code"]}, '
              f'after_connected={online["state"]}/{online["code"]}, run_start={"run.start" in body.kinds()}')
        assert online['state'] in ('STARTING', 'STARTED') and 'run.start' in body.kinds()




def test_startup_grace_ends_with_robot_offline(demo, seeded):
    """붙지 않은 채 STARTUP_GRACE 가 지나면 예전처럼 MISSED ROBOT_OFFLINE."""
    client, sched, clock = demo
    due = kst(3, 10, 50)
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'))
    slot = add_slot(seeded, good, start=due, minutes=30)
    clock[0] = due
    client.portal.call(sched.tick)
    assert slot_row(seeded, slot)['state'] is None
    clock[0] = due + scheduler.STARTUP_GRACE
    client.portal.call(sched.tick)
    assert (slot_row(seeded, slot)['state'], slot_row(seeded, slot)['code']) == ('MISSED', 'ROBOT_OFFLINE')

