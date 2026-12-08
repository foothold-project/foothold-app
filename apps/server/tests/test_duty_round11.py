"""Codex 11 차 재현 (12/03) 을 고친 뒤 기대로: 틱 후반에 끝낸 충전은 그 틱에 다시 켜지지 않고, 유예 중 준비는 지금 연결의 신선한 state 로."""
import asyncio
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
import pytest

from sqlalchemy import select

from apps.server.fh_server import scheduler
from apps.server.fh_server.models import ScheduleSlot
from apps.server.tests.test_duty_round10 import duty_setup
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until
from apps.server.tests.test_maps import auth
from apps.server.tests.test_mission_handover import tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import (
    add_slot, agent_ws, app_token, demo, run_ticks, screen, slot_row,
)
from apps.server.tests.test_shift_rotation import Worker, kst, set_robots


def test_tail_unlock_reactivates_already_ended_charge(demo, seeded, monkeypatch):
    client, sched, clock = demo
    db_id = seeded['robots']['mine']
    rid = str(db_id)
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    start = kst(3, 10, 0)
    due = start + timedelta(minutes=2)
    sid = add_slot(seeded, kind='BATTERY_SWAP', start=start, minutes=30)
    patrol = add_slot(seeded, good, start=due)
    clock[0] = start + timedelta(minutes=1)

    with agent_ws(client, seeded, 'mine') as ws, screen(client, app_token(client)) as sc, \
            ThreadPoolExecutor(1) as runner:
        ws.send_json(hello())
        agent = Worker(ws, soc=80., floor=(good['floor_id'], good['map_version_id']))
        tick(client, sched, agent, n=3)
        assert [f['on'] for f in agent.seen if f['t'] == 'sim.charge'][-1] is True

        tail_sampled, resume_tail = Event(), Event()
        actual_charging = scheduler.charging
        observations = []

        def sample_then_pause(factory, org_id, at, ids=None):
            charge_slots = actual_charging(factory, org_id, at, ids)
            if at == due + timedelta(seconds=1):
                observations.append(charge_slots[rid])
                if len(observations) == 2:
                    tail_sampled.set()
                    assert resume_tail.wait(8)
            return charge_slots

        monkeypatch.setattr(scheduler, 'charging', sample_then_pause)
        try:
            with sched.factory.begin() as locker:
                assert locker.scalar(select(ScheduleSlot.id).where(ScheduleSlot.id == sid).with_for_update()) == sid
                assert reply(sc, send(sc, 'lease.take', rid))['ok']
                assert _pump_until(agent, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
                lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
                assert reply(sc, send(sc, 'cmd', rid, lease_id=lease, seq=1, axes=[.5, 0, 0]))['ok']
                agent.pump()
                command = next(i for i, f in enumerate(agent.seen) if f['t'] == 'cmd' and f['axes'][0] != 0)
                assert [f['on'] for f in agent.seen[:command] if f['t'] == 'sim.charge'][-1] is False

                async def drain():
                    await asyncio.gather(*tuple(sched.charge_end_tasks))

                client.portal.call(drain)
                assert reply(sc, send(sc, 'lease.release', rid))['ok']
                assert _pump_until(agent, lambda: not sched.user_holds(rid))
                assert rid in sched.charge_end_wanted
                clock[0] = due
                tick(client, sched, agent)
                assert rid in sched.charge_end_wanted
                assert slot_row(seeded, patrol)['state'] is None
                assert [f['on'] for f in agent.seen if f['t'] == 'sim.charge'][-1] is False
                print('while locked: cancellation stored, charge OFF, patrol pending')

                clock[0] += timedelta(seconds=1)
                pending = runner.submit(client.portal.call, sched.tick)
                assert tail_sampled.wait(5)
                assert not pending.done()
                assert observations == [start + timedelta(minutes=30)] * 2
                assert rid in sched.charge_end_wanted
                assert slot_row(seeded, patrol)['state'] is None
            # Release only after the tail reads the original charge end and before it ends the row.
        finally:
            resume_tail.set()

        pending.result(8)
        agent.pump()
        with sched.factory() as db:
            closed_at = db.get(ScheduleSlot, sid).end_at
        last_charge = [f for f in agent.seen if f['t'] == 'sim.charge'][-1]
        assert closed_at == clock[0] and rid not in sched.charge_end_wanted
        assert last_charge['on'] is False  # 고친 뒤: 이번 틱에 끝낸 칸으로 ON 이 나가지 않는다
        print(f'tail unlock: closed_at={closed_at.isoformat()} wanted=False '
              f'ON={last_charge["on"]} stale_until={last_charge["until"]} patrol={slot_row(seeded, patrol)["state"]}')
        clock[0] += timedelta(seconds=1)
        tick(client, sched, agent)
        assert [f['on'] for f in agent.seen if f['t'] == 'sim.charge'][-1] is False
        print('next tick: charge OFF again')


def test_second_connection_hello_without_state_during_grace(demo, seeded):
    client, sched, clock = demo
    due = kst(3, 10, 50)
    slot, good = duty_setup(seeded, sched, due)
    rid = str(seeded['robots']['mine'])
    clock[0] = due - timedelta(seconds=10)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=60., floor=(good['floor_id'], good['map_version_id']))
        assert _pump_until(agent, lambda: rid in sched.rt.agents
                           and sched.rt.agents[rid].state.get('battery', {}).get('soc') == 60.)
        first_peer = sched.rt.agents[rid]
        tick(client, sched, agent)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        receive(ws, 'stop', predicate=lambda frame: frame.get('cause') == 'agent_connected')
        second_peer = sched.rt.agents[rid]
        assert second_peer is not first_peer and second_peer.state_received_at == float('-inf')
        clock[0] = due
        client.portal.call(sched.tick)
        during = slot_row(seeded, slot)
        assert during['state'] is None  # 고친 뒤: 새 연결의 첫 state 전에는 미룬다
        agent = Worker(ws, soc=60., floor=(good['floor_id'], good['map_version_id']))
        assert _pump_until(agent, lambda: second_peer.state.get('battery', {}).get('soc') == 60.)
        for _ in range(10):
            clock[0] += timedelta(seconds=1)
            run_ticks(client, sched, agent, 1)
            if 'run.start' in agent.kinds():
                break
        after = slot_row(seeded, slot)
        print(f'second connection: hello-only {during["state"]}; after first state {after["state"]} run.start={"run.start" in agent.kinds()}')
        assert after['state'] in ('STARTING', 'STARTED') and 'run.start' in agent.kinds()


def test_hello_only_at_grace_deadline_closes_slot_and_late_patch_is_refused(demo, seeded):
    client, sched, clock = demo
    due = kst(3, 10, 50)
    slot, _ = duty_setup(seeded, sched, due)
    headers = auth(client)
    clock[0] = due
    client.portal.call(sched.tick)
    assert slot_row(seeded, slot)['state'] is None
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        receive(ws, 'stop', predicate=lambda frame: frame.get('cause') == 'agent_connected')
        peer = sched.rt.agents[str(seeded['robots']['mine'])]
        assert peer.state_received_at == float('-inf')
        clock[0] = due + scheduler.STARTUP_GRACE - timedelta(seconds=1)
        client.portal.call(sched.tick)
        assert slot_row(seeded, slot)['state'] is None
        clock[0] += timedelta(seconds=1)
        client.portal.call(sched.tick)
        row = slot_row(seeded, slot)
        assert (row['state'], row['code']) == ('SKIPPED', 'STOP_LATCHED')
        moved = client.patch(f'/api/v1/schedule/slots/{slot}', headers=headers,
                             json={'start': (due + timedelta(hours=1)).isoformat(),
                                   'end': (due + timedelta(hours=2)).isoformat()})
        error = moved.json().get('error', {}).get('code')
        print(f'+179s pending; +180s hello only: {row["state"]}/{row["code"]}; late PATCH={moved.status_code}/{error}')
        assert moved.status_code == 409


@pytest.mark.parametrize('mark_first', [False, True], ids=['unmarked', 'marked_before_start'])
def test_first_existing_slot_frames(demo, seeded, mark_first):
    client, sched, clock = demo
    at = kst(3, 10, 50)
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'))
    slot = add_slot(seeded, good, start=at)
    with sched.factory() as db:
        assert db.get(ScheduleSlot, slot).duty is False
    if mark_first:
        marked = client.post(f'/api/v1/schedule/duty-slots/{slot}/duty',
                             headers=auth(client), json={'duty': True})
        assert marked.status_code == 200 and marked.json()['changed'] is True
    clock[0] = at
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=80., floor=(good['floor_id'], good['map_version_id']))
        for _ in range(12):
            run_ticks(client, sched, agent)
            clock[0] += timedelta(seconds=1)
            if slot_row(seeded, slot)['state'] == 'STARTED':
                break
        frame = next(f for f in agent.seen if f['t'] == 'run.start')
        assert slot_row(seeded, slot)['state'] == 'STARTED'
        assert ('unattended' in frame) is mark_first and frame.get('unattended') is (True if mark_first else None)
        print(f'first existing slot: marked_before_start={mark_first}; '
              f'run.start unattended={frame.get("unattended")} state=STARTED')


@pytest.mark.parametrize('group', ['STANDBY', 'ON_DUTY'])
def test_duty_slot_is_unattended_whatever_the_seat_group_at_start(demo, seeded, group):
    """12/07 14:30 K-04: 자리 배정기가 근무조 칸을 맡긴 로봇은 시작 순간 STANDBY 일 수 있다. 무인 표지는 칸 출처 (duty) 로
    정해져야 운영자 확인 무응답이 실행 전체 실패가 되지 않는다 (받는 쪽 unanswered_matches 와 같은 판정)."""
    client, sched, clock = demo
    at = kst(3, 10, 50)
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group=group))
    slot = add_slot(seeded, good, start=at)
    marked = client.post(f'/api/v1/schedule/duty-slots/{slot}/duty', headers=auth(client), json={'duty': True})
    assert marked.status_code == 200
    clock[0] = at
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=80., floor=(good['floor_id'], good['map_version_id']))
        for _ in range(12):
            run_ticks(client, sched, agent)
            clock[0] += timedelta(seconds=1)
            if slot_row(seeded, slot)['state'] == 'STARTED':
                break
        frame = next(f for f in agent.seen if f['t'] == 'run.start')
        assert frame.get('unattended') is True


def test_one_state_and_then_stale_same_connection(demo, seeded, monkeypatch):
    client, sched, clock = demo
    at = kst(3, 10, 50)
    slot, good = duty_setup(seeded, sched, at)
    rid = str(seeded['robots']['mine'])
    clock[0] = at - timedelta(seconds=1)
    client.portal.call(sched.tick)
    samples = []
    original_unready = sched.unready

    def check_ready(robot, preempt=False):
        peer = sched.rt.agents[robot]
        current = sched.rt.clock()
        samples.append((current - peer.state_received_at, current - peer.auth_checked))
        return original_unready(robot, preempt=preempt)

    monkeypatch.setattr(sched, 'unready', check_ready)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        receive(ws, 'stop', predicate=lambda frame: frame.get('cause') == 'agent_connected')
        agent = Worker(ws, soc=80., floor=(good['floor_id'], good['map_version_id']))
        assert _pump_until(agent, lambda: sched.rt.agents[rid].state.get('battery', {}).get('soc') == 80.)
        peer = sched.rt.agents[rid]
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            now = sched.rt.clock()
            if now - peer.state_received_at > .55 and now - peer.auth_checked < .2:
                break
            time.sleep(.01)
        else:
            raise AssertionError('the first state did not age while socket auth stayed fresh')
        clock[0] = at
        client.portal.call(sched.tick)
        row = slot_row(seeded, slot)
        # 고친 뒤에는 claim_due 가 미뤄 unready 를 부르지 않는다: 나이는 여기서 잰다
        state_age, auth_age = samples[0] if samples else (sched.rt.clock() - peer.state_received_at,
                                                          sched.rt.clock() - peer.auth_checked)
        print(f'first state already received, age={state_age:.3f}s auth_age={auth_age:.3f}s: '
              f'{row["state"]}/{row["code"]}')
        assert state_age > .5 and auth_age <= 1.
        assert row['state'] is None  # 고친 뒤: 유예 안 묵은 state 는 준비가 아니다 (미룸)

