# Codex 10 차 12/06 재현 (VERIFY-HOUSEWALK10-CODEX.md, test_housewalk10_relink.py 그대로): 다시 붙어 이어 가는 고정 시뮬 걷기도
# 사용자 칸에 finish 로 비켜 준다 (scheduler.relink 가 고정 표지를 지우던 것).
from datetime import timedelta
from uuid import UUID

import pytest

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from .test_fixed_walk_rest_db4 import configure_fixed, migrate_db
from .test_realtime import app_token, hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, run_ticks, slot_row


@pytest.mark.parametrize('reconnect', [False, True], ids=['continuous', 'relinked'])
def test_fixed_walk_yields_to_a_user_after_a_reconnect(demo, seeded, reconnect):
    client, sched, clock = demo
    configure_fixed(seeded, 'mine')
    rid, rt = str(seeded['robots']['mine']), sched.rt
    good = synthetic_assignment(seeded, robot='mine')
    start = T0 + timedelta(minutes=2)
    due = start + timedelta(minutes=80)
    fixed = add_slot(seeded, good, start=start, minutes=80)
    with migrate_db(seeded) as db:
        db.get(ScheduleSlot, fixed).memo = shift.FIXED_MEMO
    clock[0] = start + timedelta(seconds=1)

    def add_user():
        response = client.post('/api/v1/schedule/slots', headers=app_token(client),
            json={'robot_id':rid, 'start':due.isoformat(), 'end':(due+timedelta(minutes=30)).isoformat(),
                  'kind':'CONFIRMED', 'assignment_id':good['assignment_id'],
                  'scenario_id':good['scenario_id'], 'scenario_version':good['scenario_version']})
        assert response.status_code == 201, response.text
        return UUID(response.json()['id'])

    def check_yield(agent, user):
        index = len(agent.seen)
        clock[0] = due
        run_ticks(client,sched,agent,4)
        row = slot_row(seeded,user)
        controls = [f.get('op') for f in agent.seen[index:] if f['t'] == 'run.control']
        print('USER_DUE', reconnect, row, 'controls', controls, 'fixed', slot_row(seeded,fixed),
              'fixed_metadata', rt.scheduled_runs.get(rid), 'agent_status', agent.run['status'])
        assert row['state'] == 'STARTING' and controls == ['finish'], (row, controls)

    with agent_ws(client,seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        assert run_ticks(client,sched,agent,40,until=lambda:slot_row(seeded,fixed)['state']=='STARTED')
        run = dict(agent.run)
        before = dict(rt.scheduled_runs[rid])
        assert before['fixed'] is True
        user = add_user()
        if not reconnect:
            check_yield(agent,user)
            return
    assert rt.arbiter.robot(rid).holder is None
    with agent_ws(client,seeded) as ws:
        paused = {**run, 'status':'PAUSED', 'wait_reason':'LINK_LOST'}
        ws.send_json({**hello(), 'latched':False, 'run':paused})
        agent = FakeAgent(ws)
        agent.run = paused
        assert run_ticks(client,sched,agent,40,until=lambda:agent.run['status']=='MOVING')
        resume = [f for f in agent.seen if f['t']=='run.control' and f['op']=='resume']
        assert len(resume) == 1 and resume[0]['run_id'] == run['run_id']
        assert rt.arbiter.robot(rid).holder.holder_type == 'RUN'
        print('RELINK_FIXED_METADATA', before, rt.scheduled_runs[rid], 'run', run['run_id'])
        check_yield(agent,user)
