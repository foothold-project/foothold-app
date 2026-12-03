from datetime import timedelta
from uuid import UUID
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from apps.server.fh_server.models import Run
from apps.server.tests.test_realtime import app_token, hello, reply, screen, send
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, run_ticks, sent, slot_row

def test_transient_run_without_db_report_keeps_existing_user_on_agent_reconnect(demo, seeded):
    client, scheduler, clock = demo
    rid = str(seeded['robots']['mine'])
    engine = create_engine(seeded['urls']['migrate'])
    slot = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=2, seconds=1)
    rt = client.app.state.realtime
    try:
        with screen(client, app_token(client)) as operator:
            with agent_ws(client, seeded) as ws:
                ws.send_json(hello())
                agent = FakeAgent(ws)
                agent.pump()
                assert run_ticks(client, scheduler, agent, 40, until=lambda: slot_row(seeded, slot)['state'] == 'STARTED')
                run = dict(agent.run)
                with Session(engine) as db:
                    assert db.get(Run, UUID(run['run_id'])) is None
                assert reply(operator, send(operator, 'lease.take', rid))['ok']
                record = rt.arbiter.robot(rid)
                for _ in range(10):
                    agent.pump()
                    if record.holder and record.holder.holder_type == 'USER':
                        break
                assert record.holder and record.holder.holder_type == 'USER'
                user_lease = record.holder.lease_id
            assert record.holder and record.holder.lease_id == user_lease, 'fixture lost operator lease'
            with agent_ws(client, seeded) as ws:
                paused = dict(run, status='PAUSED', wait_reason='LINK_LOST')
                ws.send_json(dict(hello(), latched=False, run=paused))
                agent = FakeAgent(ws)
                agent.run = paused
                run_ticks(client, scheduler, agent, 12)
                holders = [f.get('holder_type') for f in agent.seen if f.get('t') == 'lease']
                action = [(f['t'], f.get('op')) for f in sent(agent, 'run.control', 'unlock')]
                print(dict(after=holders, actions=action, holder=record.holder.holder_type, has_db_run=False))
                assert record.holder.holder_type == 'USER' and record.holder.lease_id == user_lease
                assert action == []
    finally:
        engine.dispose()
