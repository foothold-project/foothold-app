"""인계 · 복귀 실행은 화면에 「복귀 중」 (임무 진척 아님) · 넘긴 지점은 완료로 세지 않는다 (조정 12/04 04:30, 운영 데모 K-03).

K-03 이 관절 60 °C 로 SHIFT_SUBSTITUTED 된 뒤 원 실행이 복귀로 바뀌고 에이전트가 남은 지점을 RUN_WAYPOINT_SKIPPED
(OPERATOR_RETURN) 로 보내 progress.done = 13 (executor/scenario_run.py). 서버 목록 current_run 이 그대로 13/13 을 내
웹이 「임무 중 · 할 일 13/13」 을 그렸다. 서버는 current_run.returning = true 와, 복귀로 넘긴 지점을 뺀 진행도를 낸다.
"""
from uuid import UUID, uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import shift
from apps.server.fh_server.models import Assignment, Run, RunStep
from .test_current_run_ids import current
from .test_realtime import app_token
from .test_run_relay import synthetic_assignment
from .test_realtime import rt  # noqa: F401  (fixture)


def add_run(seeded, good, steps, progress):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        assignment = db.get(Assignment, UUID(good['assignment_id']))
        row = Run(id=uuid4(), org_id=seeded['org'], robot_id=seeded['robots']['mine'], simulation=True,
            assignment_id=assignment.id, scenario_version_id=assignment.scenario_version_id,
            floor_id=UUID(good['floor_id']), map_version_id=UUID(good['map_version_id']),
            started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
            agent_instance_id=uuid4(), status='MOVING', step=len(steps), progress=progress, plan={})
        db.add(row); db.flush()
        for idx, (status, reason) in enumerate(steps):
            db.add(RunStep(org_id=seeded['org'], run_id=row.id, idx=idx, status=status,
                           results={'mode': 'SKIPPED', 'reason': reason} if reason else {}))
        db.commit()
        run_id = row.id
        confirmed = shift.confirmed_done(db, seeded['org'], run_id)
    engine.dispose()
    return str(run_id), confirmed


def test_returning_run_shows_return_and_counts_only_finished_points(client, seeded):
    admin = app_token(client, 'admin')
    # 1 지점 끝냄 · 인계 뒤 복귀로 나머지 둘을 넘김 · 에이전트 progress 는 3/3
    run_id, confirmed = add_run(seeded, synthetic_assignment(seeded),
        [('DONE', None), ('SKIPPED', 'OPERATOR_RETURN'), ('SKIPPED', 'OPERATOR_RETURN')], {'done': 3, 'total': 3})
    assert confirmed == (1, True)  # 대신 맡기 start_from 도 넘긴 지점을 세지 않는다
    for run in current(client, seeded['robots']['mine'], admin):
        assert run['id'] == run_id
        assert run.get('returning') is True, run
        assert run['progress'] == {'done': 1, 'total': 3}, run


def test_ordinary_run_has_no_return_mark(client, seeded):
    admin = app_token(client, 'admin')
    # 재개 때 넘긴 지점 (사람이 고름) 은 끝낸 것으로 센다 · 복귀 표시 없음
    run_id, confirmed = add_run(seeded, synthetic_assignment(seeded),
        [('DONE', None), ('SKIPPED', 'RESUME'), ('PENDING', None)], {'done': 2, 'total': 3})
    assert confirmed == (2, False)
    for run in current(client, seeded['robots']['mine'], admin):
        assert run['id'] == run_id and run.get('returning') in (None, False), run
        assert run['progress'] == {'done': 2, 'total': 3}


def test_screen_state_run_shows_return_without_waiting_for_the_list(client, seeded, rt):
    """화면 state.run 도 「복귀 중」: 기록된 RUN_WAYPOINT_SKIPPED (OPERATOR_RETURN) 다음 첫 state 부터 (조정 04:36)."""
    import time
    from apps.contracts import models as C
    from apps.server.fh_server.realtime import Realtime
    from .test_realtime import hello, state
    realtime = client.app.state.realtime
    rid = str(seeded['robots']['mine'])
    run_id = str(uuid4())
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello())
        payload = state()
        payload.update(reported_run=dict(run_id=run_id, status='MOVING', step=13, progress={'done': 13, 'total': 13},
                                         wait_reason=None, fail_code=None))
        ag.send_json(payload)
        deadline = time.monotonic() + 2
        while (realtime.screen_state(rid)['run'] is None) and time.monotonic() < deadline:
            time.sleep(.02)
        assert 'returning' not in realtime.screen_state(rid)['run']  # 복귀 기록 전: 보통 임무
        from types import SimpleNamespace
        def skipped(run, idx, reason):  # 기록 (runs.record) 을 지난 AgentEvent 의 칸만
            return SimpleNamespace(t='event', code='RUN_WAYPOINT_SKIPPED', data=dict(run_id=run, idx=idx, reason=reason))
        for idx in (5, 4, 6):  # 에이전트가 첫 미완 지점부터 차례로 넘김 (차례가 섞여도 첫 지점을 씀)
            Realtime.note_return(realtime, skipped(run_id, idx, 'OPERATOR_RETURN'))
        Realtime.note_return(realtime, skipped(str(uuid4()), 0, 'RESUME'))  # 복귀 아님: 무시
        run = realtime.screen_state(rid)['run']
        assert run['returning'] is True and run['progress'] == {'done': 4, 'total': 13}, run
        assert C.ScreenState.model_validate(realtime.screen_state(rid)).run.returning is True  # 계약대로 화면에 간다


def test_restarted_server_restores_return_view_from_db(seeded):
    """Codex 1203p 8 차: 건너뜀 보고가 이미 ACK 된 뒤 API 만 다시 켜면 화면 state.run 이 복귀 표시와 1/12 를 잃고
    「할 일 12/12」 막대가 돌아왔다. 켜질 때 DB 의 OPERATOR_RETURN 건너뜀 단계에서 되살린다."""
    import time
    from fastapi.testclient import TestClient
    from apps.server.fh_server.api import Settings, create_app
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.security import digest
    from .test_realtime import hello, state
    rid = str(seeded['robots']['mine'])
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Robot, seeded['robots']['mine'])
        row.agent_token_hash, row.simulation = digest('fake-test-' + rid), True
        db.commit()
    engine.dispose()
    # 재시작 전 (앞 프로세스) 에 기록된 것: 1 지점 끝냄 · 복귀로 11 지점 넘김 · 에이전트 progress 12/12
    run_id, confirmed = add_run(seeded, synthetic_assignment(seeded),
        [('DONE', None)] + [('SKIPPED', 'OPERATOR_RETURN')] * 11, {'done': 12, 'total': 12})
    assert confirmed == (1, True)
    app = create_app(Settings(seeded['urls']['app'], seeded['org']))  # 다시 켠 서버: 메모리는 비어 있다
    with TestClient(app, base_url='https://testserver') as client:
        realtime = client.app.state.realtime
        with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + rid}) as ag:
            ag.send_json(hello())
            payload = state()
            payload.update(reported_run=dict(run_id=run_id, status='PAUSED', step=12, progress={'done': 12, 'total': 12},
                                             wait_reason='LINK_LOST', fail_code=None))
            ag.send_json(payload)
            deadline = time.monotonic() + 2
            while realtime.screen_state(rid)['run'] is None and time.monotonic() < deadline:
                time.sleep(.02)
            run = realtime.screen_state(rid)['run']
            assert run['run_id'] == run_id and run.get('returning') is True, run
            assert run['progress'] == {'done': 1, 'total': 12}, run
    app.state.engine.dispose()
