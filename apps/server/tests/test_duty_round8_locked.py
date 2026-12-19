"""Codex 8 차 반려 재현 (12/03): 다른 트랜잭션이 충전 칸을 잠근 사이에도 순찰을 CHARGING 으로 확정하지 않는다."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from datetime import timedelta
from threading import Event
from uuid import UUID

import pytest
from sqlalchemy import select

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from apps.server.tests.conftest import client, migrated, postgres, seeded
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until
from apps.server.tests.test_maps import auth
from apps.server.tests.test_mission_handover import tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import agent_ws, app_token, demo, screen, slot_row
from apps.server.tests.test_shift_rotation import Worker, kst, set_robots


@pytest.mark.parametrize("lock_charge", [False, True], ids=["no-row-lock", "concurrent-row-lock"])
def test_charge_off_while_charge_row_is_locked(demo, seeded, monkeypatch, lock_charge):
    client, sched, clock = demo
    ready = synthetic_assignment(seeded)
    where = ready['floor_id'], ready['map_version_id']
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    due = kst(3, 10, 50)
    created = client.post('/api/v1/schedule/duty-slots', headers=auth(client), json=dict(
        robot_id=rid, kind='CONFIRMED', start=due.isoformat(),
        end=(due + timedelta(minutes=30)).isoformat(),
        **{key: ready[key] for key in ('scenario_id', 'scenario_version', 'assignment_id')}))
    assert created.status_code == 201
    patrol_id = UUID(created.json()['id'])
    clock[0] = kst(3, 10, 0)

    claim_waiting, resume_claim, claim_finished, end_waiting = (Event(), Event(), Event(), Event())
    actual_claim, actual_end = scheduler.claim_due, shift.end_charge

    def claim_gate(factory, org_id, at, **kw):
        if at != due:
            return actual_claim(factory, org_id, at, **kw)
        claim_waiting.set()
        try:
            assert resume_claim.wait(10)
            return actual_claim(factory, org_id, at, **kw)
        finally:
            claim_finished.set()

    def end_gate(*args):
        end_waiting.set()
        assert claim_finished.wait(10)
        return actual_end(*args)

    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=25., floor=where)
        tick(client, sched, a, n=3)
        assert [f['on'] for f in a.seen if f['t'] == 'sim.charge'][-1] is True
        clock[0] = due - timedelta(seconds=2)
        a.soc = 60.
        assert _pump_until(a, lambda: sched.rt.agents[rid].state['battery']['soc'] == 60.)
        tick(client, sched, a)
        assert not sched.user_holds(rid)
        monkeypatch.setattr(scheduler, 'claim_due', claim_gate)
        monkeypatch.setattr(shift, 'end_charge', end_gate)
        with screen(client, app_token(client)) as sc, ThreadPoolExecutor(1) as worker, ExitStack() as competing:
            if lock_charge:
                holder = competing.enter_context(sched.factory.begin())
                lock_id = holder.scalar(select(ScheduleSlot.id).where(
                    ScheduleSlot.robot_id == seeded['robots']['mine'],
                    ScheduleSlot.kind == 'BATTERY_SWAP').with_for_update())
                assert lock_id is not None
            clock[0] = due
            pending = worker.submit(client.portal.call, sched.tick)
            try:
                assert claim_waiting.wait(5)
                assert reply(sc, send(sc, 'lease.take', rid))['ok']
                assert _pump_until(a, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
                lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
                assert reply(sc, send(sc, 'cmd', rid, lease_id=lease, seq=1, axes=[.5, 0, 0]))['ok']
                a.pump()
                cmd_idx = next(i for i, f in enumerate(a.seen) if f['t'] == 'cmd' and f['axes'][0] != 0)
                assert [f['on'] for f in a.seen[:cmd_idx] if f['t'] == 'sim.charge'][-1] is False
                assert end_waiting.wait(5)
            finally:
                resume_claim.set()
                # A finite contention window. Waiting for the row would let it clear here.
                if lock_charge:
                    finished_with_row_locked = claim_finished.wait(2)
                competing.close()
            pending.result(timeout=12)
            patrol = slot_row(seeded, patrol_id)
            with sched.factory() as db:
                charge_end = db.scalar(select(ScheduleSlot.end_at).where(
                    ScheduleSlot.robot_id == seeded['robots']['mine'], ScheduleSlot.kind == 'BATTERY_SWAP'))
            print(f'concurrent_charge_row_lock={lock_charge} '
                  f'claim_finished_while_locked={finished_with_row_locked if lock_charge else None} '
                  f'OFF_before_cmd=true SoC={a.soc} asynchronous_end_waiting=true '
                  f'charge_ended_at_due={charge_end == due} '
                  f'patrol_state={patrol["state"]} patrol_code={patrol["code"]}')
            assert patrol['code'] != 'CHARGING'
            # 미룬 순찰은 다음 틱에 다시 본다: 잠금이 풀린 뒤 시작한다 (12/03 8 차, 저장소 추가 단언)
            clock[0] = due + timedelta(seconds=1)
            tick(client, sched, a)
            later = slot_row(seeded, patrol_id)
            print(f'next_tick patrol_state={later["state"]} patrol_code={later["code"]}')
            assert later['state'] in ('STARTING', 'STARTED') and later['code'] != 'CHARGING'
