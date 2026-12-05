"""Run start/control relay reuses the posture lease, approval and stop gates (11/28 05:09 · 05:14)."""
import asyncio
from dataclasses import replace
from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.leases import LeaseError
from apps.server.fh_server.models import (Assignment, Building, Floor, MapVersion, Scenario,
                                          Robot, ScenarioVersion, Site, Upload)
from apps.server.fh_server import realtime as R
from apps.server.fh_server.models import now
from .test_server_drive import trial
from .test_server_drive_flag_stop import relay
from .test_realtime import app_token, hello, receive, reply, screen, send, state, take


ONE_NAME = 'one'  # conftest display_name


def start_fields(**kw):
    return dict(lease_id=str(uuid4()), run_id=str(uuid4()), screen_id=str(uuid4()),
                scenario_id=str(uuid4()), scenario_version=1, floor_id=str(uuid4()),
                map_version_id=str(uuid4()), assignment_id=str(uuid4()), **kw)


def test_contract_shapes_match_phone_run_and_require_assignment():
    rid = uuid4()
    from pydantic import TypeAdapter
    screen_adapter = TypeAdapter(C.ScreenMessage)
    fields = start_fields()
    msg = screen_adapter.validate_python({'t': 'run.start', 'id': 'r1', 'robot': str(rid), **fields})
    assert isinstance(msg, C.ScreenRunStart)
    # Same field names as the phone direct frame, plus the required assignment.
    # The duplicate confirmation and restart choice only travel from screen to server.
    assert set(C.PhoneRunStart.model_fields) - {'t', 'id', 'proto', 'robot'} == set(C.ScreenRunStart.model_fields) - {
        't', 'id', 'proto', 'robot', 'confirm_duplicate', 'start_from_beginning'}
    with pytest.raises(ValidationError):
        screen_adapter.validate_python({'t': 'run.start', 'id': 'r1', 'robot': str(rid),
                                        **{k: v for k, v in fields.items() if k != 'assignment_id'}})
    control = dict(t='run.control', id='r2', robot=str(rid), lease_id=str(uuid4()), run_id=str(uuid4()),
                   screen_id=str(uuid4()))
    for op in ('pause', 'resume', 'abort', 'return'):
        assert isinstance(screen_adapter.validate_python({**control, 'op': op}), C.ScreenRunControl)
    for bad in ({**control, 'op': 'jump'}, {**control, 'op': 'pause', 'resume_token': 'x'},
                {k: v for k, v in {**control, 'op': 'abort'}.items() if k != 'lease_id'}):
        with pytest.raises(ValidationError):
            screen_adapter.validate_python(bad)
    agent = TypeAdapter(C.ServerAgentMessage)
    body = agent.validate_python({'t': 'run.start', 'request_id': 'r1', 'user_id': str(uuid4()), **fields})
    assert isinstance(body, C.AgentRunStart)
    assert isinstance(agent.validate_python({'t': 'run.control', 'request_id': 'r2', 'user_id': str(uuid4()),
        **{k: control[k] for k in ('lease_id', 'run_id', 'screen_id')}, 'op': 'pause'}), C.AgentRunControl)
    result = C.RunCommandResult(request_id='r1', op='start', run_id=uuid4(), status='REJECTED', code='SOMETHING_NEW')
    assert result.code == 'SOMETHING_NEW'
    with pytest.raises(ValidationError):
        C.RunCommandResult(request_id='r1', op='start', run_id=uuid4(), status='RUNNING', code='OK')
    assert C.AgentState.model_fields['run_result'].default is None
    assert 'run_result' in C.ScreenState.model_fields and 'run' in C.ScreenState.model_fields


def synthetic_assignment(seeded, *, robot='mine', status='ACTIVE'):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        org, owner = seeded['org'], seeded['users']['one']
        site = Site(org_id=org, name='synthetic-run'); db.add(site); db.flush()
        building = Building(org_id=org, site_id=site.id, name='synthetic'); db.add(building); db.flush()
        floor = Floor(org_id=org, building_id=building.id, name='synthetic', level=1)
        image = Upload(org_id=org, image_path='synthetic.png', image_sha256=b'x'*32,
            png_sha256=b'x'*32, size_bytes=1, width=1, height=1, metadata_json={}, created_by=owner)
        db.add_all([floor, image]); db.flush()
        version = MapVersion(org_id=org, floor_id=floor.id, number=1, upload_id=image.id,
            status='APPROVED', image_path='synthetic.png', image_sha256=b'x'*32, width=1, height=1,
            resolution=1, origin_x=0, origin_y=0, origin_yaw=0, features={}, reason='synthetic',
            source='IMPORT', created_by=owner)
        scenario = Scenario(org_id=org, name='synthetic', latest_version=1, version=1, created_by=owner)
        db.add_all([version, scenario]); db.flush()
        fixed = ScenarioVersion(org_id=org, scenario_id=scenario.id, name='synthetic', number=1,
            required_devices=[], waypoints=[], finish={'mode': 'STAY'}, notes='', floor_ids=[floor.id],
            map_version_ids=[version.id], est_distance_m=0, created_by=owner)
        db.add(fixed); db.flush()
        row = Assignment(org_id=org, scenario_version_id=fixed.id, robot_id=seeded['robots'][robot],
            status=status, memo='', created_by=seeded['users']['admin'])
        db.add(row); db.commit()
        result = dict(assignment_id=str(row.id), scenario_id=str(scenario.id), scenario_version=1,
                      floor_id=str(floor.id), map_version_id=str(version.id))
    engine.dispose()
    return result


def test_assignment_must_be_active_for_this_robot_and_version(seeded):
    from sqlalchemy.orm import sessionmaker
    run_assignment_valid = R.run_assignment_valid
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine)
    rid, org = str(seeded['robots']['mine']), seeded['org']
    good = synthetic_assignment(seeded)
    msg = lambda **kw: C.ScreenRunStart(t='run.start', id='r', robot=rid, lease_id=uuid4(), run_id=uuid4(),
                                        screen_id=uuid4(), **{**good, **kw})
    assert run_assignment_valid(factory, org, rid, msg())
    assert not run_assignment_valid(factory, org, str(seeded['robots']['theirs']), msg())
    assert not run_assignment_valid(factory, org, rid, msg(scenario_version=2))
    assert not run_assignment_valid(factory, org, rid, msg(floor_id=str(uuid4())))
    assert not run_assignment_valid(factory, org, rid, msg(map_version_id=str(uuid4())))
    assert not run_assignment_valid(factory, org, rid, msg(assignment_id=str(uuid4())))
    pending = synthetic_assignment(seeded, status='PENDING')
    assert not run_assignment_valid(factory, org, rid, msg(**pending))
    engine.dispose()


def approve_synthetic_map(trial, seeded, rid, owner, scope):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with DBSession(engine) as db:
            db.get(Floor, UUID(scope['floor_id'])).approved_version_id = UUID(scope['map_version_id'])
            db.commit()
        placed = trial.put(f'/api/v1/robots/{rid}/map-alignment', headers=owner, json={
            'floor_id': scope['floor_id'], 'map_version_id': scope['map_version_id'], 'x': 0., 'y': 0., 'yaw': 0.})
        assert placed.status_code == 200, placed.text
    finally:
        engine.dispose()


def real_run_state(scope, stop_ref):
    sample = state(3, stop_ref=stop_ref, field_gate='OPEN', devices_changed=[], remote_held=False)
    sample.update(latched=False, mode='USER', battery={'soc': 80}, pose={
        'floor_id': scope['floor_id'], 'map_version_id': scope['map_version_id'],
        'x': 0., 'y': 0., 'yaw': 0., 'confidence': .9})
    return sample


def test_owner_run_start_and_control_reach_agent_and_result_returns(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    approve_synthetic_map(trial, seeded, rid, owner, good)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello(execution_capabilities={'contract': 'scenario/2', 'revision': 1, 'actions': []}))
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws, screen(trial, owner) as second:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            # The unlock names the server-verified holder (the demo Hub's relay controller).
            unlock = receive(ag, 'unlock')
            assert unlock['user_id'] == str(seeded['users']['one'])
            assert unlock['display_name'] == ONE_NAME  # the relay shows the person behind it (web sim tab)
            run_id, screen_id = str(uuid4()), str(uuid4())
            ag.send_json(real_run_state(good, ag.stop_ref))
            ident = send(ws, 'run.start', rid, lease_id=lease, run_id=run_id, screen_id=screen_id, **good)
            assert reply(ws, ident)['ok']
            body = receive(ag, 'run.start')
            with pytest.raises(BaseException):  # exactly one run.start reaches the agent
                receive(ag, 'run.start', timeout=.3)
            assert body == dict(t='run.start', request_id=ident, lease_id=lease, run_id=run_id,
                screen_id=screen_id, user_id=str(seeded['users']['one']), **good)
            denied = reply(second, send(second, 'run.control', rid, lease_id=lease, run_id=run_id,
                                        screen_id=screen_id, op='pause'))
            assert denied['error']['code'] == 'LEASE_MISMATCH'
            pause = send(ws, 'run.control', rid, lease_id=lease, run_id=run_id, screen_id=screen_id, op='pause')
            assert reply(ws, pause)['ok']
            assert receive(ag, 'run.control')['op'] == 'pause'
            bad = reply(ws, send(ws, 'run.start', rid, lease_id=lease, run_id=str(uuid4()),
                                 screen_id=screen_id, **{**good, 'scenario_version': 2}))
            assert bad['error']['code'] == 'RUN_ASSIGNMENT_INVALID'
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            snapshot = dict(run_id=run_id, status='PAUSED', step=0, progress={'done': 0, 'total': 2},
                            wait_reason=None, fail_code=None)
            ag.send_json(state(3, reported_run=snapshot, run_result=dict(
                request_id=ident, op='start', run_id=run_id, status='REJECTED', code='FORBIDDEN')))
            seen = receive(ws, 'state', predicate=lambda m: m.get('run_result') is not None)
            assert seen['run_result']['code'] == 'FORBIDDEN'
            # 서버는 화면 run 에 남은 경로 거리를 더한다. 이 run 은 DB 에 계획이 없어 잴 수 없으므로 null.
            assert seen['run'] == {**snapshot, 'remaining_m': None}


@pytest.mark.parametrize('username', ['admin', 'two'])
def test_non_owner_and_admin_cannot_send_real_run(trial, seeded, username):
    rid = seeded['robots']['mine']
    headers = app_token(trial, username)
    with screen(trial, headers) as ws:
        result = reply(ws, send(ws, 'run.start', rid, **start_fields()))
        assert result['ok'] is False
        assert result['error']['code'] in ('ADMIN_NO_REAL_CONTROL', 'NOT_ROBOT_OWNER')
        result = reply(ws, send(ws, 'run.control', rid, lease_id=str(uuid4()), run_id=str(uuid4()),
                                screen_id=str(uuid4()), op='abort'))
        assert result['error']['code'] in ('ADMIN_NO_REAL_CONTROL', 'NOT_ROBOT_OWNER')


def prepare(relay, op='start'):
    realtime, rid, peer, actor, _ = relay
    lease = str(uuid4())
    realtime.arbiter.robot(rid).holder.lease_id = lease
    peer.state_received_at = 0
    peer.state = {'applied': [0, 0, 0]}
    peer.server_drive_axes = (0, 0, 0)
    while not peer.queue.empty(): peer.queue.get_nowait()
    if op == 'start':
        fields = start_fields(); fields['lease_id'] = lease
        msg = C.ScreenRunStart(t='run.start', id='request', robot=rid, **fields)
    else:
        msg = C.ScreenRunControl(t='run.control', id='request', robot=rid, lease_id=lease,
                                 run_id=uuid4(), screen_id=uuid4(), op=op)
    return realtime, rid, peer, actor, msg


GATES = ['other_connection', 'wrong_lease', 'approval', 'changed', 'switch', 'auth', 'owner', 'run_holder']


@pytest.mark.parametrize('op', ['start', 'pause', 'resume', 'abort'])
@pytest.mark.parametrize('gate', GATES + ['stale', 'applied', 'input'])
def test_run_rechecks_all_server_gates(relay, gate, op):
    realtime, rid, peer, actor, msg = prepare(relay, op)
    if gate == 'other_connection': actor = replace(actor, connection='other')
    if gate == 'wrong_lease': msg = msg.model_copy(update={'lease_id': uuid4()})
    if gate == 'approval': realtime.field_approved = lambda rid: False
    if gate == 'changed': realtime.robot_changes.add(rid)
    if gate == 'switch': peer.server_drive = False
    if gate == 'auth': peer.auth_checked = -1
    if gate == 'owner': realtime.owner_uncertain = True
    if gate == 'run_holder': realtime.arbiter.robot(rid).holder.holder_type = 'RUN'
    if gate == 'stale': peer.state_received_at = -1
    if gate == 'applied': peer.state['applied'] = [.1, 0, 0]
    if gate == 'input': peer.server_drive_axes = (1.5, 0, 0)
    moving_gate = gate in ('stale', 'applied', 'input')
    if moving_gate and op in ('pause', 'abort'):
        # Pause/abort move toward safety; motion never blocks them.
        realtime.send_run(rid, actor, msg)
        assert peer.queue._queue[-1]['t'] == 'run.control'
        return
    with pytest.raises(LeaseError) as raised:
        realtime.send_run(rid, actor, msg)
    if moving_gate:
        assert raised.value.code == 'RUN_MOVING'
    assert peer.queue.empty()


def test_simulation_robot_takes_same_path_without_real_only_gates(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    peer.simulation, peer.server_drive = True, False
    realtime.field_approved = lambda rid: False
    realtime.send_run(rid, actor, msg)
    body = peer.queue._queue[-1]
    assert body['t'] == 'run.start' and body['request_id'] == 'request' and body['user_id'] == actor.user
    # The lease/holder gates stay for the demo robot.
    realtime, rid, peer, actor, msg = prepare(relay)
    peer.simulation = True
    with pytest.raises(LeaseError):
        realtime.send_run(rid, actor, msg.model_copy(update={'lease_id': uuid4()}))


@pytest.mark.parametrize('op', ['start', 'pause'])
@pytest.mark.parametrize('transition', ['stop', 'release', 'approval', 'lease'])
def test_queued_run_cannot_survive_stop_or_authority_change(relay, transition, op):
    realtime, rid, peer, actor, msg = prepare(relay, op)
    realtime.send_run(rid, actor, msg)
    body = peer.queue._queue[-1]
    assert body['t'].startswith('run.')
    assert not realtime.blocked_agent_control(peer, body)
    if transition == 'stop':
        realtime.apply(realtime.arbiter.stop(rid, actor))
    elif transition == 'release':
        realtime.apply(realtime.arbiter.release(rid, actor))
    elif transition == 'approval':
        realtime.field_approved = lambda rid: False
    else:
        realtime.arbiter.robot(rid).holder.lease_id = 'changed'
    if transition in ('stop', 'release'):
        assert not any(m.get('t', '').startswith('run.') for m in peer.queue._queue)
    else:
        assert realtime.blocked_agent_control(peer, body)


def test_stop_during_assignment_read_rejects_run_stopped(trial, seeded):
    """검수 J1: 배정 DB 읽기 도중 STOP 이면 run.start 는 큐에 들어가지 않고 RUN_STOPPED."""
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    rt = trial.app.state.realtime
    original = rt.read

    async def read_with_stop(fn, *args):
        if fn is R.run_assignment_valid:
            holder = rt.arbiter.robot(str(rid)).holder
            rt.apply(rt.arbiter.stop(str(rid), holder.actor))  # STOP lands mid-read; holder/lease stay
        return await original(fn, *args)

    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            ag.send_json(state(3, stop_ref=ag.stop_ref))
            rt.read = read_with_stop
            ident = send(ws, 'run.start', rid, lease_id=lease, run_id=str(uuid4()), screen_id=str(uuid4()), **good)
            answer = reply(ws, ident)
            rt.read = original
            assert answer['ok'] is False and answer['error']['code'] == 'RUN_STOPPED'
            receive(ag, 'stop')
            with pytest.raises(BaseException):
                receive(ag, 'run.start', timeout=.3)


@pytest.fixture
def demo_trial(trial, seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = True
        db.commit()
    engine.dispose()
    return trial


def test_demo_holder_screen_close_keeps_lease_and_same_session_screen_takes_it_back(demo_trial, seeded):
    """팀장 12/01 · 12/05 (옛 M2 Codex 11/28 「바로 놓음」 대체): 시뮬 · 데모도 화면이 끊겨도 조종권을 바로 놓지 않는다.
    끊긴 동안 새 cmd 가 없어 에이전트가 0 으로 세우고, 같은 사람 · 같은 세션 화면이 15 s 안에 다시 붙으면 같은 lease 로 이어 조종."""
    rid = seeded['robots']['mine']
    token = app_token(demo_trial)
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, token) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            assert reply(ws, send(ws, 'ping', proto='fh-rt/1'))['ok']
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=5, axes=[1.5, 0, 0]))['ok']
            first = receive(ag, 'cmd', timeout=1)
            assert first['axes'] == [1.5, 0, 0]
        # 닫힘을 안 순간 서버가 바로 0 (Codex 재검증 12:28 · 에이전트 0.3 s 감시를 기다리지 않음) · 같은 lease · 다음 seq
        zero = receive(ag, 'cmd', timeout=1)
        assert zero['axes'] == [0, 0, 0] and zero['lease_id'] == lease and zero['seq'] > first['seq']
        with pytest.raises(BaseException):   # 놓지 않음: lease null · screen_disconnected STOP 이 없다
            receive(ag, 'lease', predicate=lambda m: m.get('lease_id') is None, timeout=.5)
        with demo_trial.websocket_connect('wss://testserver/api/v1/ws', headers=token) as ws2:
            back = receive(ws2, 'lease', predicate=lambda m: m.get('robot') == str(rid) and m.get('lease_id') == lease)
            assert back['lease_id'] == lease   # 새 연결이 같은 lease 를 받음 = 화면은 조종 중 그대로
            assert reply(ws2, send(ws2, 'ping', proto='fh-rt/1'))['ok']
            assert reply(ws2, send(ws2, 'cmd', rid, lease_id=lease, seq=1, axes=[0.5, 0, 0]))['ok']
            again = receive(ag, 'cmd', timeout=1)
            # 화면 seq 는 1 부터 다시지만 에이전트에는 같은 lease 의 다음 번호 (에이전트는 seq <= 마지막이면 버림 · Codex 12:28 0 건)
            assert again['axes'] == [0.5, 0, 0] and again['lease_id'] == lease and again['seq'] > zero['seq']


def test_demo_holder_lease_not_rebound_to_another_session(demo_trial, seeded):
    """다른 세션(다른 로그인)의 화면은 이어 받지 못한다: 기존 규칙(요청 · 15 s 만료) 그대로."""
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            lease = take(ws, ag, rid)
        with screen(demo_trial, app_token(demo_trial)) as ws2:
            ident = send(ws2, 'cmd', rid, lease_id=lease, seq=1, axes=[0.5, 0, 0])
            answer = reply(ws2, ident)
            assert answer['ok'] is False and answer['error']['code'] == 'LEASE_MISMATCH'


@pytest.mark.parametrize('op', ['pause', 'abort'])
def test_pause_abort_dropped_at_send_gate_reply_not_ok(demo_trial, seeded, op):
    """M3 (Codex 11/28): run.control queued, then dropped by the final send gate (auth snapshot too old ·
    authority changed). The screen must get ok:false with a reason, never a bare ok:true."""
    rid = seeded['robots']['mine']
    rt = demo_trial.app.state.realtime
    original, calls = rt.blocked_agent_control, []

    def stale_at_send(peer, body):
        if body.get('t') == 'run.control':
            calls.append(body)
            if len(calls) > 1:
                return True  # passed at enqueue, stale at the final send
        return original(peer, body)

    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            lease = take(ws, ag, rid)
            rt.blocked_agent_control = stale_at_send
            answer = reply(ws, send(ws, 'run.control', rid, lease_id=lease, run_id=str(uuid4()),
                                    screen_id=str(uuid4()), op=op))
            rt.blocked_agent_control = original
            assert answer['ok'] is False and answer['error']['code'] == 'RUN_NOT_DELIVERED'
            with pytest.raises(BaseException):
                receive(ag, 'run.control', timeout=.3)


def test_run_control_reply_ok_only_after_it_reached_the_agent(demo_trial, seeded):
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            lease = take(ws, ag, rid)
            answer = reply(ws, send(ws, 'run.control', rid, lease_id=lease, run_id=str(uuid4()),
                                    screen_id=str(uuid4()), op='pause'))
            assert answer['ok'] is True
            assert receive(ag, 'run.control')['op'] == 'pause'


def test_assignment_removed_after_start_gate_never_reaches_agent(trial, seeded):
    """M4 (Codex 11/28): run.start passes the ACTIVE assignment read, then the assignment is removed before
    the frame leaves the server. The agent must not get it; the screen gets ok:false RUN_ASSIGNMENT_INVALID."""
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    rt = trial.app.state.realtime
    original = rt.read

    async def read_then_remove(fn, *args):
        result = await original(fn, *args)
        if fn is R.run_assignment_valid and rt.read is read_then_remove:
            rt.read = original  # only the first (gate) read; the assignment goes away right after it
            await asyncio.to_thread(remove)
        return result

    def remove():
        engine = create_engine(seeded['urls']['migrate'])
        try:
            with DBSession(engine) as db:
                row = db.get(Assignment, UUID(good['assignment_id']))
                row.status, row.removed_at = 'REMOVED', now()  # as DELETE /assignments does
                db.commit()
        finally:
            engine.dispose()

    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            ag.send_json(state(3, stop_ref=ag.stop_ref))
            rt.read = read_then_remove
            answer = reply(ws, send(ws, 'run.start', rid, lease_id=lease, run_id=str(uuid4()),
                                    screen_id=str(uuid4()), **good))
            rt.read = original
            assert answer['ok'] is False and answer['error']['code'] == 'RUN_ASSIGNMENT_INVALID'
            with pytest.raises(BaseException):
                receive(ag, 'run.start', timeout=.3)


def test_stop_during_final_assignment_reread_cancels_run_start(trial, seeded):
    """M4 fix keeps J1: a STOP landing during the last assignment re-read (before send) cancels run.start."""
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    good = synthetic_assignment(seeded)
    rt = trial.app.state.realtime
    original, reads = rt.read, []

    async def stop_on_second_read(fn, *args):
        if fn is R.run_assignment_valid:
            reads.append(fn)
            if len(reads) == 2:
                holder = rt.arbiter.robot(str(rid)).holder
                rt.apply(rt.arbiter.stop(str(rid), holder.actor))
        return await original(fn, *args)

    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            ag.send_json(state(3, stop_ref=ag.stop_ref))
            rt.read = stop_on_second_read
            answer = reply(ws, send(ws, 'run.start', rid, lease_id=lease, run_id=str(uuid4()),
                                    screen_id=str(uuid4()), **good))
            rt.read = original
            assert len(reads) == 2
            assert answer['ok'] is False and answer['error']['code'] == 'RUN_STOPPED'
            with pytest.raises(BaseException):
                receive(ag, 'run.start', timeout=.3)
