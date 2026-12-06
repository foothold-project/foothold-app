"""TABFIX-1132 · Codex 재현 (VERIFY-TABFIX-CODEX 막음 2): 끝난 · 영구 삭제된 실행을 에이전트가 늦게 올려도 실제 이름."""
from uuid import UUID

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Assignment, Run, Scenario, ScenarioVersion, now
from apps.server.tests.test_current_run_ids import add_active_run, current
from apps.server.tests.test_direct_server import real_ping, real_robot, wait_detail
from apps.server.tests.test_realtime import app_token, hello, receive, rt, state  # noqa: F401
from apps.server.tests.test_run_relay import synthetic_assignment

WAITING = '시나리오 이름 수신 대기'

@pytest.mark.parametrize('kind', ['simulation', 'physical-contract'])
@pytest.mark.parametrize('after_purge', [False, True], ids=['versions-retained', 'version-purged'])
def test_reported_history_name_in_run_sequence(client, seeded, rt, kind, after_purge):
    rid = real_robot(client, seeded) if kind == 'physical-contract' else seeded['robots']['mine']
    admin = app_token(client, 'admin')
    assert current(client, rid, admin) == (None, None)

    engine = create_engine(seeded['urls']['migrate'])
    def add_run(name, status, *, snapshot_only=False):
        run_id, assignment_id, version_id, scenario_id, _ = add_active_run(seeded, synthetic_assignment(seeded))
        with Session(engine) as db:
            row = db.get(Run, UUID(run_id))
            row.simulation = kind == 'simulation'
            row.status = status
            db.get(ScenarioVersion, UUID(version_id)).name = name
            if snapshot_only:
                assignment = db.get(Assignment, UUID(assignment_id))
                assignment.status = 'REMOVED'
                assignment.removed_at = now()
                db.get(Scenario, UUID(scenario_id)).archived_at = now()
                db.flush()
                db.execute(text("SELECT fh_purge_resource(:org, 'scenario', :id)"),
                           {'org': seeded['org'], 'id': UUID(scenario_id)})
                db.refresh(row)
                assert row.scenario_version_id is None and row.scenario_name_snapshot == name
            db.commit()
        return run_id

    older = add_run('older-run', 'COMPLETED')
    last = add_run('last-run', 'FAILED')
    active = add_run('active-run', 'MOVING')

    with client.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as agent:
        agent.send_json(hello())
        if kind == "simulation":
            receive(agent, "ping")
        else:
            real_ping(agent)
        payload = state()
        payload.update(latched=False, mode='RUN', reported_run=dict(
            status='MOVING', step=1, progress={'done': 1, 'total': 3}, wait_reason=None, fail_code=None))

        def report(run_id, expected, assignment):
            payload['reported_run']['run_id'] = run_id
            agent.send_json(payload)
            wait_detail(client, rid, admin, lambda row:
                        (row['current_run'] or {}).get('id') == run_id
                        and (row['current_run'] or {}).get('progress') == {'done': 1, 'total': 3})
            assert [(r['scenario_name'], r['assignment_id'] is not None) for r in current(client, rid, admin)] == [
                (expected, assignment), (expected, assignment)]

        report(older, 'older-run', False)
        report(last, 'last-run', False)
        report(active, 'active-run', True)
        if after_purge:
            with Session(engine) as db:
                row = db.get(Run, UUID(active))
                row.status = 'FAILED'
                db.commit()
            snapshot = add_run('retained-name', 'ABORTED', snapshot_only=True)
            report(snapshot, 'retained-name', False)
    engine.dispose()

