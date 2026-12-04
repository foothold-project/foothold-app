"""팀장 12/04 03:14: 실행 (순찰 · 임무 · 복귀) 이 도는 로봇의 충전 · 점검 칸은 실행이 끝난 뒤에 시작한다.

8830 03:02: K-15 가 순찰 13/13 이동 중 02:40 점검 칸으로 「점검 중」, K-11 순찰 6/13 중 충전 칸, K-16 순찰 중 배터리 교체 칸의
충전 ON 으로 시뮬이 움직임을 막아 NAV_TIMEOUT. 실행 중에는 상태 (가용성) 도 충전 ON 도 바뀌지 않고, 미룬 것은
SLOT_DEFERRED_BY_RUN 으로 한 번 남으며, 실행이 끝나면 다음 틱에 그 칸이 선다.
"""
from datetime import timedelta

import pytest

from apps.server.fh_server import scheduler as S, shift
from apps.server.fh_server.models import ScheduleSlot
from .test_maps import auth
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import add_slot, agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, kst, set_robots


def state_of(client, rid, at):
    got = client.get('/api/v1/robots/availability', headers=auth(client),
                     params=dict(start=at.isoformat(), end=(at + timedelta(minutes=1)).isoformat()))
    assert got.status_code == 200
    return next(r['state'] for r in got.json()['items'] if r['robot_id'] == rid)


@pytest.mark.parametrize('case', ['maintenance', 'charge', 'return', 'maintenance_expired', 'charge_expired'])
def test_service_slot_waits_for_the_running_patrol(demo, seeded, case):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    good = synthetic_assignment(seeded)
    where = (good['floor_id'], good['map_version_id'])
    # return: 순찰 칸은 10:05 에 끝났지만 실행은 아직 (마지막 지점 · 복귀 이동, K-15 13/13) · 그 뒤 칸이 걸린다
    patrol = add_slot(seeded, good, start=kst(3, 10, 0), minutes=5 if case == 'return' else 30)
    kind = 'MAINTENANCE' if case.startswith('maintenance') else 'BATTERY_SWAP'
    expired = case.endswith('_expired')  # Codex SLOT 검증: 실행 중에 칸 끝이 지나 버린 칸 (실행 뒤 한 번도 안 열림)
    minutes = 1 if expired else 30
    service = add_slot(seeded, None, kind=kind, start=kst(3, 10, 5), minutes=minutes)
    clock[0] = kst(3, 9, 59)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70.0, floor=where)
        tick(client, sched, a, n=2)
        clock[0] = kst(3, 10, 0, 1)
        for _ in range(40):
            tick(client, sched, a)
            if slot_row(seeded, patrol)['state'] == 'STARTED':
                break
        assert slot_row(seeded, patrol)['state'] == 'STARTED'
        a.run = {**a.run, 'status': 'MOVING', 'step': 1, 'progress': {'done': 1, 'total': 3}}
        a.state(); a.pump()
        mark = len(a.seen)
        for i in range(6):  # 칸이 걸린 뒤 순찰은 계속 간다
            clock[0] = kst(3, 10, 5, 10 + i * 5)
            tick(client, sched, a)
            assert state_of(client, rid, clock[0]) not in ('MAINTENANCE', 'CHARGING'), i
        if expired:
            for i in range(3):  # 칸 끝 (10:06) 이 지나도 실행은 계속
                clock[0] = kst(3, 10, 6, 10 + i * 10)
                tick(client, sched, a)
        # 실행 중에는 충전 ON 이 나가지 않는다 (시뮬이 움직임을 막아 NAV_TIMEOUT 이 나던 길)
        assert not [f for f in a.seen[mark:] if f.get('t') == 'sim.charge' and f.get('on')]
        assert slot_row(seeded, patrol)['code'] is None and a.run['status'] == 'MOVING'
        noted = events(seeded, 'SLOT_DEFERRED_BY_RUN')
        assert len(noted) == 1 and noted[0][2]['slot_id'] == str(service) and noted[0][2]['kind'] == kind, noted
        # 실행이 끝나면 바로 그 칸이 선다
        a.run = {**a.run, 'status': 'COMPLETED', 'progress': {'done': 3, 'total': 3}}
        a.state(); a.pump()
        for i in range(10):
            clock[0] = kst(3, 10, 7, i)
            tick(client, sched, a)
            if slot_row(seeded, patrol)['state'] == 'DONE':
                break
        assert slot_row(seeded, patrol)['state'] == 'DONE'
        tick(client, sched, a, n=2)
        want = 'MAINTENANCE' if kind == 'MAINTENANCE' else 'CHARGING'
        assert state_of(client, rid, clock[0]) == want
        # 실행이 끝난 뒤 지금부터 다시 연다: 점검은 원래 길이, 충전은 다 찰 때까지 (shift.charge_minutes, 최소 10 분)
        with sched.factory() as db:
            row = db.get(ScheduleSlot, service)
        assert kst(3, 10, 7) <= row.start_at <= clock[0]
        length = timedelta(minutes=minutes) if kind == 'MAINTENANCE' else shift.charge_minutes(70.0)
        assert row.end_at - row.start_at == length
        if kind == 'BATTERY_SWAP':
            assert [f['on'] for f in a.seen if f.get('t') == 'sim.charge'][-1] is True
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1


def test_a_report_lost_slot_is_not_a_running_patrol(demo, seeded):
    """Codex SLOT 검증 추가 지적: 늦은 보고를 기다리는 RUN_REPORT_LOST 칸만 남은 로봇은 실행 중이 아니다. 점검 칸을 미루지 않는다."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    good = synthetic_assignment(seeded)
    lost = add_slot(seeded, good, start=kst(3, 9, 0), minutes=30)
    with sched.factory() as db, db.begin():
        row = db.get(ScheduleSlot, lost)
        row.run_state, row.run_code, row.run_id, row.run_at = 'FAILED', 'RUN_REPORT_LOST', S.run_id_for(lost), kst(3, 9, 0)
    add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 0), minutes=30)
    clock[0] = kst(3, 10, 1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70.0, floor=(good['floor_id'], good['map_version_id']))
        tick(client, sched, a, n=3)
        assert not sched.running(rid)
        assert state_of(client, rid, clock[0]) == 'MAINTENANCE'
        assert not events(seeded, 'SLOT_DEFERRED_BY_RUN')
