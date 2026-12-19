"""Codex 10 차 반려 재현 (12/03) 을 고친 뒤 기대로: 잠금 중 조종권을 돌려줘도 충전이 다시 켜지지 않고, 첫 state 전 순찰은 미룬다."""
import asyncio
from datetime import timedelta
from threading import Event

from sqlalchemy import select

from apps.server.fh_server import shift
from apps.server.fh_server.models import ScheduleSlot
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until
from apps.server.tests.test_mission_handover import tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import add_slot, agent_ws, app_token, demo, screen
from apps.server.tests.test_shift_rotation import Worker, kst, set_robots


from apps.server.fh_server import scheduler
from apps.server.fh_server.models import Assignment, Organization
from apps.server.tests.test_run_scheduler import run_ticks, slot_row

def duty_setup(seeded, sched, at, *, minutes=30):
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
                theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    slot = add_slot(seeded, good, start=at, minutes=minutes)
    with sched.factory.begin() as db:
        db.get(ScheduleSlot, slot).duty = True
        source = db.get(Assignment, db.get(ScheduleSlot, slot).assignment_id)
        db.add(Assignment(org_id=source.org_id, scenario_version_id=source.scenario_version_id,
                          robot_id=seeded['robots']['theirs'], status='ACTIVE',
                          memo='', created_by=seeded['users']['admin']))
    return slot, good




def test_manual_charge_cancel_when_lock_survives_lease(demo, seeded, monkeypatch):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    start = kst(3, 10, 0)
    sid = add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=30)
    clock[0] = start + timedelta(minutes=1)
    entered, finished = Event(), Event()
    actual_end = shift.end_charge

    def observe_end(*args, **kwargs):
        entered.set()
        try:
            return actual_end(*args, **kwargs)
        finally:
            finished.set()

    monkeypatch.setattr(shift, 'end_charge', observe_end)
    with agent_ws(client, seeded, 'mine') as ws, screen(client, app_token(client)) as sc:
        ws.send_json(hello())
        agent = Worker(ws, soc=80., floor=(good['floor_id'], good['map_version_id']))
        tick(client, sched, agent, n=3)
        assert [f['on'] for f in agent.seen if f['t'] == 'sim.charge'][-1] is True
        with sched.factory.begin() as lock:
            assert lock.scalar(select(ScheduleSlot.id).where(ScheduleSlot.id == sid).with_for_update()) == sid
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            assert _pump_until(agent, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            assert reply(sc, send(sc, 'cmd', rid, lease_id=lease, seq=1, axes=[.5, 0, 0]))['ok']
            agent.pump()
            cmd_idx = next(i for i, f in enumerate(agent.seen) if f['t'] == 'cmd' and f['axes'][0] != 0)
            assert [f['on'] for f in agent.seen[:cmd_idx] if f['t'] == 'sim.charge'][-1] is False
            assert entered.wait(5)
            returned_while_locked = finished.wait(.5)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            assert _pump_until(agent, lambda: not sched.user_holds(rid))
        assert finished.wait(5)
        async def drain():
            await asyncio.gather(*tuple(sched.charge_end_tasks))
        client.portal.call(drain)
        with sched.factory() as db:
            end = db.get(ScheduleSlot, sid).end_at
        ended_at_manual_start = end == clock[0]
        clock[0] += timedelta(seconds=1)
        tick(client, sched, agent, n=2)
        last_charge_on = [f['on'] for f in agent.seen if f['t'] == 'sim.charge'][-1]
        print(f'OFF_before_cmd=True end_returned_while_locked={returned_while_locked} '
              f'lease_released_before_unlock=True ended_at_manual_start={ended_at_manual_start} '
              f'next_tick_charge_on={last_charge_on}')
        # 고친 뒤: 잠긴 채 끝내기는 반환하지만 요청은 남아, 잠금이 풀린 다음 틱에 칸을 끝내고 충전은 다시 켜지지 않는다
        with sched.factory() as db:
            end = db.get(ScheduleSlot, sid).end_at
        print(f'after_unlock: charge_row_ended={end <= clock[0]} wanted_left={sorted(sched.charge_end_wanted)}')
        assert last_charge_on is False and end <= clock[0] and not sched.charge_end_wanted



def test_hello_without_first_state_keeps_duty_patrol_pending(demo, seeded):
    client, sched, clock = demo
    due = kst(3, 10, 50)
    slot, good = duty_setup(seeded, sched, due)
    clock[0] = due
    client.portal.call(sched.tick)
    assert slot_row(seeded, slot)['state'] is None
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        receive(ws, 'stop', predicate=lambda frame: frame.get('cause') == 'agent_connected')
        robot = str(seeded['robots']['mine'])
        peer = sched.rt.agents[robot]
        assert peer.state_received_at == float('-inf')
        assert 0 <= sched.rt.clock() - peer.auth_checked <= 0.5
        clock[0] += timedelta(seconds=1)
        client.portal.call(sched.tick)
        at_hello = slot_row(seeded, slot)
        assert at_hello['state'] is None  # 고친 뒤: 첫 state 전에는 붙지 않은 것으로 보고 미룬다
        body = Worker(ws, soc=60., floor=(good['floor_id'], good['map_version_id']))
        assert _pump_until(body, lambda: peer.state.get('battery', {}).get('soc') == 60.)
        for _ in range(10):
            clock[0] += timedelta(seconds=1)
            run_ticks(client, sched, body, 1)
            if 'run.start' in body.kinds():
                break
        after = slot_row(seeded, slot)
        print(f'hello-only: state={at_hello["state"]}; after first state: {after["state"]}/{after["code"]} run.start={"run.start" in body.kinds()}')
        assert after['state'] in ('STARTING', 'STARTED') and 'run.start' in body.kinds()


