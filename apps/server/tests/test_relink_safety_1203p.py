"""Reconnection safety gates exercised on the actual WebSocket endpoint."""
from datetime import timedelta

import pytest
from apps.server.tests.test_realtime import app_token, hello, reply, screen, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import (
    FakeAgent, T0, add_slot, agent_ws, demo, run_ticks, sent, slot_row,
)

@pytest.mark.parametrize('case', ['person_stop', 'fall_latched', 'fall_reported_unlatched', 'person_lease', 'handed_over'])
def test_no_reconnect_resume_after_safety_or_transfer(demo, seeded, case):
    client, sched, clock = demo
    rt = client.app.state.realtime
    rid = str(seeded['robots']['mine'])
    slot_id = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=2, seconds=1)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        single = FakeAgent(ws)
        single.pump()
        assert run_ticks(client, sched, single, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run = single.run.copy()
    assert rt.arbiter.robot(rid).holder is None
    latch = case in ('person_stop', 'fall_latched')
    reason = 'STOPPED_BY_USER' if case == 'person_stop' else 'LINK_LOST'
    extra = {}
    if case == 'person_stop':
        extra = dict(latch_cause='user_stop')
    if case.startswith('fall_'):
        extra = dict(robot_info=dict(
            source='GO2_DDS', attitude=dict(roll=1.4, pitch=0.), error_code=None,
            fallen=True, fallen_source='imu_tilt_estimate'))
        if latch:
            extra['latch_cause'] = 'fall'
    paused = dict(run, status='PAUSED', wait_reason=reason)
    if case == 'handed_over':
        rt.__dict__.setdefault('handed_over_runs', set()).add(run['run_id'])
    with agent_ws(client, seeded) as ws:
        ws.send_json(dict(hello(), latched=latch, run=paused))
        single = FakeAgent(ws, latched=latch, extra=extra)
        single.run = paused
        with screen(client, app_token(client)) as sc:
            if case == 'person_lease':
                for _ in range(4):
                    single.pump()
                granted = reply(sc, send(sc, 'lease.take', rid))
                assert granted['ok'], granted
                for _ in range(10):
                    single.pump()
                    holder = rt.arbiter.robot(rid).holder
                    if holder and holder.holder_type == 'USER':
                        break
                assert holder and holder.holder_type == 'USER'
            run_ticks(client, sched, single, 10)
            seen = sent(single, 'run.control', 'unlock')
            state = rt.agents[rid].state
            print(case, 'latched', state.get('latched'), 'fallen', (state.get('robot_info') or {}).get('fallen'),
                  'holder', getattr(rt.arbiter.robot(rid).holder, 'holder_type', None), 'sent',
                  [(f['t'], f.get('op')) for f in seen], 'status', single.run['status'])
            assert (state.get('robot_info') or {}).get('fallen') is True if case.startswith('fall_') else True
            assert seen == []
