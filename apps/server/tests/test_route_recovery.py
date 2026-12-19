"""Route recovery HTTP behavior with durable source rows and a fake agent socket."""
import asyncio
from datetime import timedelta
from types import SimpleNamespace as NS
from typing import Annotated
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.contracts import models as C
from apps.server.fh_server import precheck, realtime, route_recovery
from apps.server.fh_server.api import APIError, authorize, fail
from apps.server.fh_server.models import Assignment, Robot, Run, ScenarioVersion, User, now
from .test_real_mission import check, ready, relay  # noqa: F401
from .test_realtime import app_token
from .test_run_relay import synthetic_assignment


@pytest.fixture
def recovery(seeded, relay):
    rt, _, agent, actor, request = ready(relay)
    robot_id, source = seeded['robots']['mine'], uuid4()
    scope = synthetic_assignment(seeded)
    approved = {scope['assignment_id']}
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        assignment = db.get(Assignment, UUID(scope['assignment_id']))
        db.get(ScenarioVersion, assignment.scenario_version_id).waypoints = [{}, {}, {}]
        db.add(Run(id=source, org_id=seeded['org'], robot_id=robot_id,
            scenario_version_id=assignment.scenario_version_id, floor_id=UUID(scope['floor_id']),
            map_version_id=UUID(scope['map_version_id']), started_by=seeded['users']['one'],
            device_id=uuid4(), screen_id=request.screen_id, agent_instance_id=uuid4(), simulation=True,
            surface='pc', status='FAILED', step=1, fail_code='NAV_ROUTE_FAILED', ended_at=now(),
            plan={'segments': [{'goals': [{}, {}, {}]}]}))
        db.commit()
    old_rid, rid = next(iter(rt.agents)), str(robot_id)
    rt.agents[rid] = rt.agents.pop(old_rid)
    row = rt.arbiter.robots[rid] = rt.arbiter.robots.pop(old_rid)
    row.latched = False
    row.holder.actor = actor = type(actor)(str(seeded['users']['one']), actor.session, actor.connection)
    rt.settings.org_id = seeded['org']
    rt.runs, rt.scheduled_runs = {}, {}
    rt.deleted_robots, rt.robot_changed_at = set(), {}
    rt.api_error = APIError
    policy = realtime.Policy({rid: frozenset({'O_OWN'})}, C.OrgSettings(), now() + timedelta(minutes=1), rt.clock())
    rt.screens[actor.connection] = realtime.Peer(socket=None, actor=actor, policy=policy)
    agent.simulation = True
    agent.state['reported_run'] = dict(run_id=str(source), status='FAILED', fail_code='NAV_ROUTE_FAILED', step=1)
    agent.state['location'].update(floor_id=scope['floor_id'], map_version_id=scope['map_version_id'])
    sent = []

    async def send(body):
        sent.append(body)

    async def read(fn, *args):
        if fn is precheck.run_precheck:
            return check(agent)
        assert fn in (realtime.run_assignment_valid, realtime.run_rehearsal_start_blocker)
        assert str(args[-1].assignment_id) in approved
        return True if fn is realtime.run_assignment_valid else None

    agent.socket = NS(send_json=send)
    rt.read = read
    app = FastAPI()
    app.state.realtime = rt
    app.state.scheduler = NS(real_enabled=True)

    @app.exception_handler(APIError)
    async def api_error(_request, exc):
        return JSONResponse(status_code=exc.status, content={'error': {'code': exc.code}})

    def db_dep():
        with Session(engine) as db:
            yield db

    DB = Annotated[Session, Depends(db_dep)]

    def auth(db: DB, username: str = 'one', session_id: UUID | None = None):
        return db.get(User, seeded['users'][username]), NS(id=session_id or UUID(actor.session))

    route_recovery.install(app, DB, Annotated[tuple, Depends(auth)], fail, authorize)
    body = dict(action='retry', expected_step=1, lease_id=str(request.lease_id), screen_id=str(request.screen_id))
    yield NS(app=app, path=f'/api/v1/runs/{source}/route-recovery', body=body,
             source=source, sent=sent, rt=rt, agent=agent, row=row, rid=rid, engine=engine,
             assignment_id=UUID(scope['assignment_id']), approved=approved)
    engine.dispose()


async def submit(r, **changes):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=r.app), base_url='https://testserver') as client:
        return await client.post(r.path, json={**r.body, **changes})


def test_route_uses_application_authentication(client):
    path = f'/api/v1/runs/{uuid4()}/route-recovery'
    body = dict(action='retry', expected_step=0, lease_id=str(uuid4()), screen_id=str(uuid4()))
    assert client.post(path, json=body).status_code == 401
    response = client.post(path, headers=app_token(client), json=body)
    assert response.status_code == 404 and response.json()['error']['code'] == 'RUN_NOT_FOUND'


@pytest.mark.parametrize(('action', 'start'), [('retry', 1), ('skip', 2)])
def test_recovers_from_requested_waypoint(recovery, action, start):
    r = recovery
    response = asyncio.run(submit(r, action=action))
    assert response.status_code == 202, response.text
    result = response.json()
    assert result['start_step'] == start and result['source_run_id'] == str(r.source)
    [frame] = r.sent
    assert frame['start_from'] == start and frame['start_reason'] == 'ROUTE_RECOVERY'
    assert frame['run_id'] == result['run_id'] != str(r.source)
    assert frame['request_id'] == result['request_id']
    with Session(r.engine) as db:
        source = db.get(Run, r.source)
        assert (source.status, source.step, source.fail_code) == ('FAILED', 1, 'NAV_ROUTE_FAILED')


@pytest.mark.parametrize(('status', 'cause', 'step', 'action', 'expected', 'code'), [
    ('FAILED', 'NAV_ROUTE_FAILED', 2, 'skip', 2, 'NO_NEXT_WAYPOINT'),
    ('FAILED', 'STOPPED_BY_USER', 1, 'retry', 1, 'RUN_STATE_CONFLICT'),
    ('FAILED', 'NAV_GOAL_REJECTED', 1, 'retry', 1, 'RUN_STATE_CONFLICT'),
    ('FAILED', 'NAV_TIMEOUT', 1, 'retry', 1, 'RUN_STATE_CONFLICT'),
    ('PAUSED', 'NAV_ROUTE_FAILED', 1, 'retry', 1, 'RUN_STATE_CONFLICT'),
    ('FAILED', 'NAV_ROUTE_FAILED', 1, 'retry', 0, 'RUN_STATE_CONFLICT'),
    ('FAILED', 'NAV_ROUTE_FAILED', 3, 'retry', 3, 'NO_NEXT_WAYPOINT'),
])
def test_rejects_ineligible_source(recovery, status, cause, step, action, expected, code):
    r = recovery
    with Session(r.engine) as db:
        source = db.get(Run, r.source)
        source.status, source.fail_code, source.step = status, cause, step
        db.commit()
    # Isolate the durable source checks from the independent agent report.
    r.agent.state['reported_run']['step'] = expected
    response = asyncio.run(submit(r, action=action, expected_step=expected))
    assert response.status_code == 409 and response.json()['error']['code'] == code
    assert not r.sent


def test_rejects_another_operators_robot(recovery):
    r = recovery
    r.path += '?username=two'
    response = asyncio.run(submit(r))
    assert response.status_code == 403 and response.json()['error']['code'] == 'NOT_ROBOT_OWNER'
    assert not r.sent


def assert_rejected(r, response, status, code):
    assert response.status_code == status, response.text
    assert response.json()['error']['code'] == code
    assert not r.sent


def test_rejects_source_run_from_another_organization(recovery):
    r = recovery
    r.path += '?username=foreign'
    assert_rejected(r, asyncio.run(submit(r)), 404, 'RUN_NOT_FOUND')


def test_rejects_same_user_in_a_different_session(recovery):
    r = recovery
    r.path += f'?session_id={uuid4()}'
    assert_rejected(r, asyncio.run(submit(r)), 403, 'LEASE_MISMATCH')


@pytest.mark.parametrize(('status', 'age'), [('COMPLETED', 1), ('MOVING', -1)],
                         ids=['newer-completed', 'earlier-active'])
def test_rejects_if_another_run_is_newer_or_active(recovery, status, age):
    r = recovery
    with Session(r.engine) as db:
        source = db.get(Run, r.source)
        db.add(Run(id=uuid4(), org_id=source.org_id, robot_id=source.robot_id,
                   started_by=source.started_by, device_id=source.device_id,
                   screen_id=source.screen_id, agent_instance_id=source.agent_instance_id,
                   simulation=True, surface='pc', status=status, plan=source.plan,
                   started_at=source.started_at + timedelta(seconds=age),
                   ended_at=now() if status == 'COMPLETED' else None))
        db.commit()
    assert_rejected(r, asyncio.run(submit(r)), 409, 'RUN_STATE_CONFLICT')


def test_rejects_emergency_stopped_run(recovery):
    r = recovery
    with Session(r.engine) as db:
        db.get(Run, r.source).emergency = True
        db.commit()
    assert_rejected(r, asyncio.run(submit(r)), 409, 'RUN_STATE_CONFLICT')


@pytest.mark.parametrize(('field', 'value'), [
    ('run_id', None), ('status', 'PAUSED'), ('fail_code', 'NAV_TIMEOUT'), ('step', 0),
])
def test_rejects_when_agent_report_disagrees_with_source(recovery, field, value):
    r = recovery
    r.agent.state['reported_run'][field] = str(uuid4()) if field == 'run_id' else value
    assert_rejected(r, asyncio.run(submit(r)), 409, 'RUN_STATE_CONFLICT')


def test_rejects_scheduled_run(recovery):
    r = recovery
    r.rt.scheduled_runs[r.rid] = {'run_id': str(uuid4())}
    assert_rejected(r, asyncio.run(submit(r)), 409, 'RUN_STATE_CONFLICT')


def test_rejects_history_only_robot(recovery):
    r = recovery
    with Session(r.engine) as db:
        robot = db.get(Robot, UUID(r.rid))
        robot.history_only = robot.simulation = True
        robot.archived_at = now()
        robot.sim_state = 'IDLE'
        db.commit()
    assert_rejected(r, asyncio.run(submit(r)), 404, 'RUN_NOT_FOUND')


def test_history_only_guard_does_not_depend_on_archive_marker(recovery):
    r = recovery
    with Session(r.engine, autoflush=False) as db:
        source = db.get(Run, r.source)
        user = db.get(User, source.started_by)
        robot = db.get(Robot, source.robot_id)
        # Persisted history-only rows are always archived. Set only the
        # history flag in memory to exercise that check independently.
        robot.history_only = True
        body = C.RouteRecoveryRequest.model_validate(r.body)
        with pytest.raises(APIError) as rejected:
            route_recovery.source_start(db, user, r.source, body, fail, authorize)
    assert (rejected.value.status, rejected.value.code) == (404, 'RUN_NOT_FOUND')


@pytest.mark.parametrize('replacement', [False, True], ids=['pending-only', 'different-active'])
def test_requires_approved_assignment_for_source_run(recovery, replacement):
    r = recovery
    with Session(r.engine) as db:
        assignment = db.get(Assignment, r.assignment_id)
        if replacement:
            db.get(Run, r.source).assignment_id = assignment.id
            assignment.status, assignment.removed_at = 'REMOVED', now()
            db.flush()
            # The downstream checks should accept the new active assignment if it gets there.
            replacement_id = uuid4()
            r.approved.add(str(replacement_id))
            db.add(Assignment(id=replacement_id, org_id=assignment.org_id,
                              scenario_version_id=assignment.scenario_version_id,
                              robot_id=assignment.robot_id, status='ACTIVE', memo='',
                              created_by=assignment.created_by))
        else:
            assignment.status = 'PENDING'
        db.commit()
    assert_rejected(r, asyncio.run(submit(r)), 409, 'RUN_ASSIGNMENT_INVALID')


@pytest.mark.parametrize(('change', 'status', 'code'), [
    ('server-latch', 409, 'RUN_STOPPED'), ('agent-latch', 409, 'RUN_STOPPED'),
    ('stop-generation', 409, 'RUN_STOPPED'), ('stop-reference', 409, 'RUN_STOPPED'),
    ('observed-stop', 409, 'RUN_STOPPED'),
    ('safety-reason', 409, 'RUN_STOPPED'), ('applied', 409, 'RUN_MOVING'),
    ('server-drive', 409, 'RUN_MOVING'), ('different-lease', 403, 'LEASE_MISMATCH'),
])
def test_rechecks_recovery_guard_before_socket_send(recovery, monkeypatch, change, status, code):
    r = recovery
    recheck = r.rt.run_start_recheck

    async def after_assignment_check(peer, body, *, start_from_beginning=False):
        assert await recheck(peer, body, start_from_beginning=start_from_beginning) is None
        # Change one input after the ordinary start checks have already passed.
        if change == 'server-latch':
            r.row.latched = True
        elif change == 'agent-latch':
            peer.state['latched'] = True
        elif change == 'stop-generation':
            r.row.stop_gen += 1
        elif change == 'stop-reference':
            r.row.stop_ref += 1
            peer.state['stop_ref'] = r.row.stop_ref
        elif change == 'observed-stop':
            peer.state['stop_ref'] = r.row.stop_ref + 1
        elif change == 'safety-reason':
            peer.state['safety_reason'] = 'FALLEN'
        elif change == 'applied':
            peer.state['applied'] = [0.2, 0, 0]
        elif change == 'server-drive':
            peer.server_drive_axes = (0.2, 0, 0)
        elif change == 'different-lease':
            r.row.holder.lease_id = str(uuid4())

    monkeypatch.setattr(r.rt, 'run_start_recheck', after_assignment_check)
    assert_rejected(r, asyncio.run(submit(r)), status, code)


def test_two_presses_do_not_send_two_starts(recovery):
    r = recovery
    read = r.rt.read

    async def race():
        entered, release = asyncio.Event(), asyncio.Event()

        async def delayed(fn, *args):
            if not entered.is_set():
                entered.set()
                await release.wait()
            return await read(fn, *args)

        r.rt.read = delayed
        first = asyncio.create_task(submit(r))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            second = await asyncio.wait_for(submit(r, action='skip'), 2)
        finally:
            release.set()
            first_response = await asyncio.wait_for(first, 2)
        last = await asyncio.wait_for(submit(r), 2)
        return first_response, second, last

    first, second, third = asyncio.run(race())
    assert (first.status_code, second.status_code, third.status_code) == (202, 409, 409)
    assert second.json() == third.json() == {'error': {'code': 'RUN_STATE_CONFLICT'}}
    assert len(r.sent) == 1


def test_agent_rejection_reopens_the_same_failed_step(recovery):
    r = recovery

    async def exercise():
        first = await submit(r)
        assert first.status_code == 202
        r.agent.state['run_result'] = {'request_id': first.json()['request_id'], 'status': 'REJECTED'}
        second = await submit(r, action='skip')
        assert second.status_code == 202
        assert second.json()['run_id'] != first.json()['run_id']

    asyncio.run(exercise())
    assert [frame['start_from'] for frame in r.sent] == [1, 2]


def test_cancelled_http_keeps_the_delivered_start_claim(recovery):
    r = recovery

    async def exercise():
        entered, release = asyncio.Event(), asyncio.Event()

        async def send(frame):
            entered.set()
            await release.wait()
            r.sent.append(frame)

        r.agent.socket.send_json = send
        first = asyncio.create_task(submit(r))
        await asyncio.wait_for(entered.wait(), 2)
        first.cancel()
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await first
        return await submit(r)

    response = asyncio.run(exercise())
    assert response.status_code == 409 and response.json()['error']['code'] == 'RUN_STATE_CONFLICT'
    assert len(r.sent) == 1


@pytest.mark.parametrize(('gate', 'code'), [
    ('allowed', None), ('disabled', 'REAL_ROBOT_SCHEDULE_DISABLED'), ('latch', 'RUN_STOPPED'),
    ('stop', 'RUN_STOPPED'), ('stop-observation', 'RUN_STOPPED'), ('precheck', 'RUN_PRECHECK_FAILED'),
    ('lease', 'LEASE_MISMATCH'), ('screen', 'LEASE_MISMATCH'),
])
def test_real_route_recovery_preserves_start_gates(recovery, gate, code):
    r = recovery
    r.agent.simulation = False
    with Session(r.engine) as db:
        db.get(Robot, UUID(r.rid)).simulation = False
        source = db.get(Run, r.source)
        source.simulation = False
        source.assignment_id = r.assignment_id
        source.surface = 'server'
        db.commit()
    if gate == 'disabled':
        r.app.state.scheduler.real_enabled = False
    elif gate == 'latch':
        r.agent.state['latched'] = True
    elif gate == 'stop-observation':
        # The real peer's STOP observation comes from its dedicated receipt.
        r.agent.observed_stop_ref = r.row.stop_ref + 1
    elif gate == 'precheck':
        r.agent.state['location']['confidence'] = 0.1
    elif gate == 'lease':
        r.body['lease_id'] = str(uuid4())
    elif gate == 'screen':
        r.rt.screens.clear()
    elif gate == 'stop':
        read = r.rt.read

        async def stopped(fn, *args):
            r.row.stop_ref += 1
            return await read(fn, *args)

        r.rt.read = stopped

    response = asyncio.run(submit(r))
    if code is None:
        assert response.status_code == 202, response.text
        assert r.rt.real_plan_proof(r.rid, response.json()['run_id']) is not None
        assert len(r.sent) == 1
    else:
        assert response.status_code >= 400 and response.json()['error']['code'] == code
        assert not r.sent and not r.agent.real_start_proofs
