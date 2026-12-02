"""Real mission authorization and durable start validation with an in-memory repository."""
import asyncio
from types import SimpleNamespace as NS
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from typing import Annotated

from apps.contracts import models as C
from apps.server.fh_server import precheck, realtime, runs
from apps.server.fh_server.leases import Holder
from apps.server.fh_server.models import (Assignment, Floor, MapVersion, MissionVersion, Robot, Run,
                                          Scenario, ScenarioVersion, Upload, User, now)
from .test_run_relay import prepare, relay  # noqa: F401


def ready(relay):
    rt, rid, peer, actor, msg = prepare(relay)
    peer.observed_stop_ref = rt.arbiter.robot(rid).stop_ref
    peer.state.update(latched=False, remote_held=False, field_gate='OPEN', battery={'soc': 70},
        location=dict(floor_id=str(msg.floor_id), map_version_id=str(msg.map_version_id), confidence=.9),
        devices=[], execution_capabilities=dict(contract='scenario/2', revision=1, actions=[]))
    rt.factory = object()
    rt.real_mission_policy_epoch = 0
    request = C.AgentRunStart(request_id=msg.id, user_id=actor.user, **msg.model_dump(
        exclude={'t', 'id', 'proto', 'robot', 'confirm_duplicate', 'start_from_beginning'}))
    return rt, rid, peer, actor, request


def check(peer):
    map_id = peer.state['location']['map_version_id']
    items = precheck.evaluate(C.OrgSettings(), precheck.agent_snapshot(peer.state), [map_id], [map_id], [])
    return C.RunPrecheckResult(ok=all(item.ok for item in items), simulation=False, items=items), C.OrgSettings()


def wire(rt, peer, request, change=None):
    sent, replies = [], []
    async def read(function, *args):
        if function is realtime.run_assignment_valid:
            return True
        assert function is precheck.run_precheck
        result = check(peer)
        if change is not None:
            change()
        return result
    async def send(body):
        sent.append(body)
    rt.read = read
    peer.socket = NS(send_json=send)
    rt.run_delivered = lambda p, body, ok, code: replies.append((ok, code))
    asyncio.run(rt.run_start_send(peer, request.model_dump(mode='json')))
    return sent, replies


def test_real_wire_issues_one_run_bound_proof_and_keeps_user_holder(relay):
    rt, rid, peer, actor, request = ready(relay)
    sent, replies = wire(rt, peer, request)
    assert sent == [request.model_dump(mode='json')]
    assert replies[0][0] is True
    proof = rt.real_plan_proof(rid, request.run_id)
    assert proof.authorization().model_dump(mode='json') == dict(
        run_id=str(request.run_id), user_id=actor.user, lease_id=str(request.lease_id),
        screen_id=str(request.screen_id), assignment_id=str(request.assignment_id), battery_min_pct=30, max_vx=1.5, max_wz=.5)
    assert rt.real_plan_proof(rid, uuid4()) is None
    assert rt.arbiter.robot(rid).holder.holder_type == 'USER'
    peer.state['reported_run'] = dict(run_id=str(request.run_id), status='MOVING')
    assert rt.run_continues(rid) is False
    rt.arbiter.robot(rid).stop_ref += 1
    assert rt.real_plan_proof(rid, request.run_id) is None


@pytest.mark.parametrize('edge', ['low_battery', 'stale', 'map', 'remote', 'stop', 'lease', 'gate'])
def test_real_wire_fails_closed_during_final_precheck(relay, edge):
    rt, rid, peer, actor, request = ready(relay)
    record = rt.arbiter.robot(rid)
    if edge == 'low_battery':
        peer.state['battery'] = {'soc': 12}
    def change():
        if edge == 'stale':
            peer.state_received_at = -.51
        elif edge == 'map':
            peer.state['location']['map_version_id'] = str(uuid4())
        elif edge == 'remote':
            peer.state['remote_held'] = True
        elif edge == 'stop':
            record.stop_ref += 1
        elif edge == 'lease':
            record.holder = Holder(actor, str(uuid4()), 0, 0)
        elif edge == 'gate':
            rt.field_approved = lambda rid: False
    sent, replies = wire(rt, peer, request, change)
    assert sent == []
    assert replies == [(False, 'RUN_STOPPED' if edge == 'stop' else 'RUN_PRECHECK_FAILED')]
    assert rt.real_plan_proof(rid, request.run_id) is None


def test_stop_while_start_waits_for_socket_send_lock_clears_proof(relay):
    rt, rid, peer, _, request = ready(relay)
    sent, replies = [], []

    async def exercise():
        checked = asyncio.Event()
        async def read(function, *args):
            if function is realtime.run_assignment_valid:
                return True
            assert function is precheck.run_precheck
            checked.set()
            return check(peer)
        async def send(body):
            sent.append(body)
        rt.read = read
        peer.socket = NS(send_json=send)
        rt.run_delivered = lambda p, body, ok, code: replies.append((ok, code))
        async with peer.send_lock:
            task = asyncio.create_task(rt.run_start_send(peer, request.model_dump(mode='json')))
            await asyncio.wait_for(checked.wait(), 1.)
            assert rt.real_plan_proof(rid, request.run_id) is None
            rt.arbiter.robot(rid).stop_ref += 1
        await task

    asyncio.run(exercise())
    assert sent == [] and replies == [(False, 'RUN_NOT_DELIVERED')]
    assert not peer.real_start_proofs


class Repository:
    def __init__(self, robot, request):
        rowid, mission_id, upload_id = uuid4(), uuid4(), uuid4()
        floor_id, map_id = request.floor_id, request.map_version_id
        self.rows = {
            Robot: robot,
            Assignment: NS(id=request.assignment_id, status='ACTIVE', robot_id=robot.id, scenario_version_id=rowid),
            Scenario: NS(archived_at=None),
            ScenarioVersion: NS(id=rowid, scenario_id=request.scenario_id, number=request.scenario_version,
                floor_ids=[floor_id], map_version_ids=[map_id], finish=dict(mode='STAY'), waypoints=[
                    dict(x=1., y=0., yaw=0., floor_id=str(floor_id), map_version_id=str(map_id),
                         waypoint_ref='one', mission_id=str(mission_id), mission_version=1)]),
            MissionVersion: NS(name='One', steps=[]),
            Floor: NS(id=floor_id, approved_version_id=map_id, archived_at=None, provenance='HUMAN'),
            MapVersion: NS(id=map_id, floor_id=floor_id, status='APPROVED', provenance='HUMAN',
                upload_id=upload_id, image_sha256=b'\xf0'*32, width=100, height=100, resolution=.1,
                origin_x=-5., origin_y=-5., origin_yaw=0., features={'zones': []}),
            Upload: NS(id=upload_id, provenance='HUMAN', png_sha256=b'\xf0'*32, width=100, height=100),
            User: NS(id=request.user_id, role='OPERATOR'),
        }
        self.added = []
        self.executed = []

    def scalar(self, query):
        return self.rows.get(query.column_descriptions[0]['entity'])

    def get(self, model, identifier):
        return None

    def add(self, row):
        self.added.append(row)

    def add_all(self, rows):
        self.added.extend(rows)

    def flush(self):
        pass

    def execute(self, stmt):
        self.executed.append(stmt)


def planning_fixture(relay, monkeypatch):
    rt, rid, peer, _, request = ready(relay)
    assert wire(rt, peer, request)[0]
    proof = rt.real_plan_proof(rid, request.run_id)
    robot = NS(id=UUID(rid), org_id=rt.settings.org_id, simulation=False,
               owner_user_id=request.user_id, charge_pose=None)
    db = Repository(robot, request)
    # The separate current-map and archived-floor DB readers are covered by
    # existing tests. Here the same fixed-scenario and report logic uses both.
    monkeypatch.setattr(runs, 'require_live_floors', lambda *args: None)
    from apps.server.fh_server import scenario_maps
    monkeypatch.setattr(scenario_maps, 'require_current_start', lambda *args: None)
    caps = C.ExecutionCapabilities.model_validate(peer.state['execution_capabilities'])
    return db, robot, request, proof, caps


def test_plan_and_run_started_use_same_proof_and_store_assignment(relay, monkeypatch):
    db, robot, request, proof, caps = planning_fixture(relay, monkeypatch)
    with pytest.raises(runs.ReportRejected, match='RUN_REPORT_PROVENANCE'):
        runs.fixed_scenario(db, robot, request.scenario_id, 1, runs.reject, capabilities=caps, revision=1)
    row, plan = runs.fixed_scenario(db, robot, request.scenario_id, 1, runs.reject, capabilities=caps,
                                    revision=1, real_start=proof)
    assert plan.real_authorization == proof.authorization()
    assert plan.map_proofs[0].source == 'HUMAN'
    assert plan.map_proofs[0].source_pgm_sha256 is None
    started = C.ExecutableRunStarted(**request.model_dump(include={'run_id', 'scenario_id', 'scenario_version',
        'floor_id', 'map_version_id', 'user_id', 'screen_id'}),
        device_id=uuid5(NAMESPACE_URL, 'fh-server-relay:' + str(robot.id)), surface='server', simulation=False,
        map_proof=plan.map_proofs[0], run_contract='scenario/2', execution_capability_revision=1)
    for forged in [started.model_copy(update={'screen_id': uuid4()}),
                   started.model_copy(update={'run_id': uuid4()}),
                   started.model_copy(update={'device_id': uuid4()})]:
        with pytest.raises(runs.ReportRejected, match='RUN_REPORT_PROVENANCE'):
            runs.start_run(db, robot, NS(data=forged.model_dump()), now(), caps, real_start=proof)
    assert not db.added
    run = runs.start_run(db, robot, NS(data=started.model_dump(), agent_instance_id=uuid4()),
                         now(), caps, real_start=proof)
    assert isinstance(run, Run)
    assert (run.id, run.assignment_id, run.started_by, run.scenario_version_id, run.simulation) == (
        request.run_id, request.assignment_id, request.user_id, row.id, False)
    assert len(db.added) == 2 and run.plan['map_proofs'][0]['image_sha256'] == 'f0'*32
    assert run.plan['start_precheck'] == proof.checked.model_dump(mode='json')


@pytest.mark.parametrize('change,reason', [('assignment', 'RUN_REPORT_PROVENANCE'),
                                          ('approval', 'RUN_REPORT_MAP'), ('zone', 'RUN_REPORT_MAP')])
def test_plan_refuses_a_withdrawn_assignment_or_unusable_approved_map(relay, monkeypatch, change, reason):
    db, robot, request, proof, caps = planning_fixture(relay, monkeypatch)
    if change == 'assignment':
        db.rows[Assignment].status = 'CANCELED'
    elif change == 'approval':
        db.rows[Floor].approved_version_id = uuid4()
    else:  # 12/03: a NO_GO zone on the route (here around the only waypoint), not any zone on the map
        db.rows[MapVersion].features['zones'] = [{'id': 'n', 'type': 'NO_GO', 'name': '변전소',
                                                  'polygon': [[.5, -.5], [1.5, -.5], [1.5, .5], [.5, .5]]}]
    with pytest.raises(runs.ReportRejected, match=reason):
        runs.fixed_scenario(db, robot, request.scenario_id, 1, runs.reject, capabilities=caps,
                            revision=1, real_start=proof)


def test_real_plan_runs_beside_a_no_go_zone_and_slows_for_a_slow_zone_on_its_route(relay, monkeypatch):
    # 12/03 (팀장 12/02 11:24 · 실측 지도 하나): zones off the route no longer refuse the whole map version.
    db, robot, request, proof, caps = planning_fixture(relay, monkeypatch)
    far = [[3., 3.], [4., 3.], [4., 4.], [3., 4.]]
    db.rows[MapVersion].features['zones'] = [{'id': 'n', 'type': 'NO_GO', 'name': '변전소', 'polygon': far}]
    _, plan = runs.fixed_scenario(db, robot, request.scenario_id, 1, runs.reject, capabilities=caps,
                                  revision=1, real_start=proof)
    assert plan.real_authorization == proof.authorization()
    around = [[.5, -.5], [1.5, -.5], [1.5, .5], [.5, .5]]
    db.rows[MapVersion].features['zones'].append(
        {'id': 's', 'type': 'SLOW', 'name': '감속', 'polygon': around, 'max_speed_mps': .4})
    _, plan = runs.fixed_scenario(db, robot, request.scenario_id, 1, runs.reject, capabilities=caps,
                                  revision=1, real_start=proof)
    assert plan.real_authorization.max_vx == min(.4, proof.motion_caps[0])
    assert plan.real_authorization.max_wz == proof.motion_caps[1]


def test_agent_plan_endpoint_requires_a_matching_run_id_and_returns_checked_scope(relay, monkeypatch):
    db, robot, request, proof, caps = planning_fixture(relay, monkeypatch)
    rt, rid, *_ = relay
    rt.agent_identity = lambda headers: rid
    api = FastAPI()
    api.state.realtime = rt
    def fail(status, code, message):
        raise HTTPException(status, detail={'code': code, 'message': message})
    runs.install(api, Annotated[Repository, Depends(lambda: db)], fail)
    path = f'/api/v1/agent/scenarios/{request.scenario_id}?version=1&run_contract=scenario/2&execution_capability_revision=1'
    with TestClient(api) as client:
        assert client.get(path).json()['detail']['code'] == 'PRECHECK_FAILED'
        assert client.get(path + '&run_id=' + str(uuid4())).status_code == 422
        response = client.get(path + '&run_id=' + str(request.run_id))
    assert response.status_code == 200
    assert response.headers['Cache-Control'] == 'no-store'
    assert response.json()['real_authorization'] == proof.authorization().model_dump(mode='json')
    assert response.json()['map_proofs'][0]['image_sha256'] == 'f0'*32
    assert len(db.executed) == 1
