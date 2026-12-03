"""팀장 12/04 03:14: 실행 (순찰 · 임무 · 복귀) 이 도는 로봇의 충전 · 점검 칸은 실행이 끝난 뒤에 시작한다.

8830 03:02: K-15 가 순찰 13/13 이동 중 02:40 점검 칸으로 「점검 중」, K-11 순찰 6/13 중 충전 칸, K-16 순찰 중 배터리 교체 칸의
충전 ON 으로 시뮬이 움직임을 막아 NAV_TIMEOUT. 실행 중에는 상태 (가용성) 도 충전 ON 도 바뀌지 않고, 미룬 것은
SLOT_DEFERRED_BY_RUN 으로 한 번 남으며, 실행이 끝나면 다음 틱에 그 칸이 선다.
"""
from datetime import timedelta

import pytest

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


@pytest.mark.parametrize('case', ['maintenance', 'charge', 'return'])
def test_service_slot_waits_for_the_running_patrol(demo, seeded, case):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    good = synthetic_assignment(seeded)
    where = (good['floor_id'], good['map_version_id'])
    # return: 순찰 칸은 10:05 에 끝났지만 실행은 아직 (마지막 지점 · 복귀 이동, K-15 13/13) · 그 뒤 칸이 걸린다
    patrol = add_slot(seeded, good, start=kst(3, 10, 0), minutes=5 if case == 'return' else 30)
    kind = 'MAINTENANCE' if case == 'maintenance' else 'BATTERY_SWAP'
    service = add_slot(seeded, None, kind=kind, start=kst(3, 10, 5), minutes=30)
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
            clock[0] = kst(3, 10, 6, i * 5)
            tick(client, sched, a)
            assert state_of(client, rid, clock[0]) not in ('MAINTENANCE', 'CHARGING'), i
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
        want = 'MAINTENANCE' if case == 'maintenance' else 'CHARGING'
        assert state_of(client, rid, clock[0]) == want
        if case != 'maintenance':
            assert [f['on'] for f in a.seen if f.get('t') == 'sim.charge'][-1] is True
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
