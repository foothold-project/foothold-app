"""Codex 6 차 반려 1 재현 (12/03): 사람 명령 전 충전 OFF 뒤 남은 충전 칸 행이 예정 순찰을 SKIPPED / CHARGING 으로 만들지 않는다."""
from datetime import timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select

from apps.server.fh_server import shift
from apps.server.fh_server.models import ScheduleSlot
from apps.server.tests.conftest import client, migrated, postgres, seeded
from apps.server.tests.test_lease_return_to_run import _holder, _pump_until
from apps.server.tests.test_maps import auth
from apps.server.tests.test_mission_handover import tick
from apps.server.tests.test_realtime import hello, receive, reply, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import agent_ws, app_token, demo, screen, slot_row
from apps.server.tests.test_shift_rotation import Worker, kst, set_robots
from apps.server.tests.test_duty_slots import duty, maps, scenario  # noqa: F401 (픽스처)


@pytest.mark.parametrize('close_row_early', [False, True], ids=['normal', 'row-closed-before-claim'])
def test_off_before_due_patrol_must_not_skip_due_to_charge_row(demo, seeded, close_row_early):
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

    def current_charge_end():
        with sched.factory() as db:
            return db.scalar(select(ScheduleSlot.end_at).where(
                ScheduleSlot.robot_id == seeded['robots']['mine'], ScheduleSlot.kind == 'BATTERY_SWAP'))

    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=10., floor=where)   # 80 %/h: 10 % 에서 80 % 는 10:52 = 10:50 칸 뒤라 충전 칸이 그 칸을 덮음
        tick(client, sched, a, n=3)
        assert [f['on'] for f in a.seen if f['t'] == 'sim.charge'][-1]
        initial_end = current_charge_end()
        assert initial_end > due
        assert slot_row(seeded, patrol_id)['state'] is None
        # At 80 pp/h the fixture has enough charging time to reach 60%.
        clock[0] = due - timedelta(seconds=2)
        a.soc = 60.
        assert _pump_until(a, lambda: sched.rt.agents[rid].state['battery']['soc'] == 60.)
        tick(client, sched, a)
        assert [f['on'] for f in a.seen if f['t'] == 'sim.charge'][-1]
        clock[0] = due - timedelta(seconds=1)
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            assert _pump_until(a, lambda: getattr(_holder(sched.rt, rid), 'holder_type', None) == 'USER')
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            assert reply(sc, send(sc, 'cmd', rid, lease_id=lease, seq=1, axes=[.5, 0, 0]))['ok']
            a.pump()
            cmd_index = next(i for i, f in enumerate(a.seen) if f['t'] == 'cmd' and f['axes'][0] != 0)
            assert [f['on'] for f in a.seen[:cmd_index] if f['t'] == 'sim.charge'][-1] is False
            if close_row_early:
                shift.end_charge(sched.factory, seeded['org'], {rid}, clock[0])
            availability = client.get('/api/v1/robots/availability', headers=auth(client), params=dict(
                start=clock[0].isoformat(), end=due.isoformat()))
            assert availability.status_code == 200
            state = next(r['state'] for r in availability.json()['items'] if r['robot_id'] == rid)
            prior_end = current_charge_end()
            assert _holder(sched.rt, rid).holder_type == 'USER'
            clock[0] = due
            tick(client, sched, a, n=6)
            final_end = current_charge_end()
            patrol = slot_row(seeded, patrol_id)
            initial, before, after = (
                moment.astimezone(ZoneInfo('Asia/Seoul')).strftime('%H:%M:%S')
                for moment in (initial_end, prior_end, final_end))
            print(f'close_row_early={close_row_early} charge_off_before_cmd=True SoC={a.soc} '
                  f'availability_before_tick={state} initial_end_KST={initial} '
                  f'end_before_tick_KST={before} end_after_tick_KST={after} '
                  f'patrol_state={patrol["state"]} patrol_code={patrol["code"]}')
            assert patrol['code'] != 'CHARGING'
            if close_row_early:
                assert patrol['state'] == 'STARTED'



def test_admin_reads_duty_mark_before_changing_it(duty, seeded):
    """6 차 반려 2: 편성 도구가 이미 true 인 칸을 다시 표지하지 않도록 관리자 전용 읽기 길이 지금 값을 돌려준다."""
    from apps.server.tests.test_duty_slots import AT
    http, admin, _factory, body = duty
    plain = http.post('/api/v1/schedule/slots', headers=admin, json=body(memo='plain')).json()['id']
    marked = http.post('/api/v1/schedule/duty-slots', headers=admin,
                       json=body(start=AT + timedelta(hours=1), memo='duty')).json()['id']
    read = lambda sid, h=admin: http.get(f'/api/v1/schedule/duty-slots/{sid}/duty', headers=h)
    assert (read(plain).json()['duty'], read(marked).json()['duty']) == (False, True)
    assert read(marked, auth(http, 'one')).status_code == 403
    assert http.get(f'/api/v1/schedule/duty-slots/{marked}/duty').status_code == 401
