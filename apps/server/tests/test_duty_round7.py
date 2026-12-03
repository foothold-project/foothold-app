"""Codex 7 차 반려 재현 (12/03): 틱 앞 정리와 claim 사이에 조종권을 받아도 예정 순찰이 SKIPPED / CHARGING 이 되지 않는다 · 표지 롤백은 내 요청이 바꾼 것만."""
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event
from uuid import UUID

from sqlalchemy import select

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from apps.server.tests.test_duty_slots import duty, maps, scenario  # noqa: F401 (픽스처)
from apps.server.tests.conftest import client, migrated, postgres, seeded
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until
from apps.server.tests.test_maps import auth
from apps.server.tests.test_mission_handover import tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import agent_ws, app_token, demo, screen, slot_row
from apps.server.tests.test_shift_rotation import Worker, kst, set_robots


def test_charge_off_while_claim_due_waits(demo, seeded, monkeypatch):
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
        with screen(client, app_token(client)) as sc, ThreadPoolExecutor(1) as worker:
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
            pending.result(timeout=12)
            patrol = slot_row(seeded, patrol_id)
            with sched.factory() as db:
                charge_end = db.scalar(select(ScheduleSlot.end_at).where(
                    ScheduleSlot.robot_id == seeded['robots']['mine'], ScheduleSlot.kind == 'BATTERY_SWAP'))
            print(f'claim_waiting=true OFF_before_cmd=true SoC={a.soc} asynchronous_end_waiting=true '
                  f'charge_ended_at_due={charge_end == due} '
                  f'patrol_state={patrol["state"]} patrol_code={patrol["code"]}')
            assert patrol['code'] != 'CHARGING'


def test_undo_reverts_only_my_mark(duty):
    """7 차 반려 2: undo 는 그 request_id 의 요청이 마지막 표지 변경일 때만 false 로 되돌린다."""
    from uuid import uuid4
    http, admin, _factory, body = duty
    sid = http.post('/api/v1/schedule/slots', headers=admin, json=body(memo='mine')).json()['id']
    path = f'/api/v1/schedule/duty-slots/{sid}/duty'
    mine, other = str(uuid4()), str(uuid4())
    assert http.post(path, headers=admin, json={'duty': True, 'request_id': mine}).json()['changed'] is True
    # 다른 관리자 (다른 요청) 가 끄고 다시 켰다: 마지막 변경은 내 것이 아니다
    assert http.post(path, headers=admin, json={'duty': False}).json()['changed'] is True
    assert http.post(path, headers=admin, json={'duty': True, 'request_id': other}).json()['changed'] is True
    kept = http.post(path, headers=admin, json={'duty': False, 'undo': mine}).json()
    assert kept == {'id': sid, 'duty': True, 'changed': False}
    undone = http.post(path, headers=admin, json={'duty': False, 'undo': other}).json()
    assert undone == {'id': sid, 'duty': False, 'changed': True}
    assert http.post(path, headers=admin, json={'duty': True, 'undo': other}).status_code == 422
