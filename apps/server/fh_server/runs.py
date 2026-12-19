"""Data-only scenario access and transactional agent report recording."""
import hashlib
import json
import math
import os
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from anyio import from_thread
from fastapi import Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import ValidationError
from sqlalchemy import func, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from apps.contracts import models as C
from apps.contracts.messages import DEMO_INCIDENT_CODES
from .event_messages import render, CATEGORIES, AGENT_CODES, HISTORY_ONLY_CODES
from .notifications import append_for_event
from .floor_maps import connected_source
from .resource_archive import require_live_floors
from .ui1_factory import field_world, registered_yards
from .models import (AgentPlanMap, Assignment, Building, Event, Floor, MapVersion, MissionVersion, Organization,
                     Robot, Scenario, Run, RunReport, RunReportRejection, RunStep, ScenarioVersion, Upload, User, Photo, now)

TERMINAL = {'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'}
SECRET_KEYS = {'resume_token', 'token', 'signature', 'authorization'}


def public_data(value):
    if isinstance(value, dict):
        return {k: public_data(v) for k, v in value.items() if k.lower() not in SECRET_KEYS}
    if isinstance(value, list):
        return [public_data(v) for v in value]
    return value


class ReportRejected(Exception):
    """A business rejection, rolled back before a durable quarantine decision."""


@dataclass
class RealStartProof:
    robot_id: UUID
    request: C.AgentRunStart
    revision: int
    checked: C.RunPrecheckResult
    stop_mark: tuple
    expires: float
    motion_caps: tuple[float, float]
    policy_epoch: int
    phase: str = 'pending'
    low_battery_handover_id: int | None = None

    def matches_report(self, robot, body):
        return (self.checked.ok and not self.checked.simulation and self.robot_id == robot.id
                and body.surface == 'server' and body.execution_capability_revision == self.revision
                and body.device_id == uuid5(NAMESPACE_URL, 'fh-server-relay:' + str(robot.id))
                and all(getattr(body, key) == getattr(self.request, key) for key in (
                    'run_id', 'user_id', 'screen_id', 'scenario_id', 'scenario_version', 'floor_id', 'map_version_id')))

    def authorization(self):
        threshold = next(item.threshold for item in self.checked.items if item.key == 'BATTERY')
        return C.RealRunAuthorization(**self.request.model_dump(include={
            'run_id', 'assignment_id', 'user_id', 'screen_id', 'lease_id'}), battery_min_pct=int(threshold),
            max_vx=self.motion_caps[0], max_wz=self.motion_caps[1])


def assigned_version(db, org_id, robot_id, msg, *, match_map=True):
    row = db.scalar(select(Assignment).where(Assignment.org_id == org_id, Assignment.id == msg.assignment_id))
    if row is None or row.status != 'ACTIVE' or str(row.robot_id) != str(robot_id) or row.scenario_version_id is None:
        return None
    version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == org_id,
                                                      ScenarioVersion.id == row.scenario_version_id))
    if (version is not None and version.scenario_id == msg.scenario_id and version.number == msg.scenario_version
            and (not match_map or (msg.floor_id in version.floor_ids and msg.map_version_id in version.map_version_ids))):
        return version
    return None


def map_proof(db, robot, floor_id, version_id, fail, *, offline_static=False):
    floor = db.scalar(select(Floor).where(Floor.org_id == robot.org_id, Floor.id == floor_id))
    version = db.scalar(select(MapVersion).where(MapVersion.org_id == robot.org_id,
        MapVersion.id == version_id, MapVersion.floor_id == floor_id))
    if floor is None or version is None:
        fail(422, 'MAP_PROOF_UNAVAILABLE', '고정 지도 판을 찾을 수 없습니다.')
    upload = db.scalar(select(Upload).where(Upload.org_id == robot.org_id, Upload.id == version.upload_id))
    if robot.simulation is not True:
        if (floor.archived_at is not None or floor.approved_version_id != version.id
                or version.status != 'APPROVED' or floor.provenance != 'HUMAN'
                or version.provenance != 'HUMAN' or upload is None or upload.provenance != 'HUMAN'
                or upload.png_sha256 != version.image_sha256
                or (upload.width, upload.height) != (version.width, version.height)):
            fail(422, 'MAP_PROOF_UNAVAILABLE', '현재 승인된 실측 지도 판을 확인하세요.')
        if any(z['type'] in ('NO_GO', 'SLOW') for z in version.features.get('zones', [])):
            fail(422, 'MAP_PROOF_UNAVAILABLE', '이 지도 판에는 실행기가 적용할 수 없는 주행 제한 구역이 있습니다.')
        try:
            return C.RunMapProof(floor_id=floor_id, map_version_id=version_id,
                image_sha256=version.image_sha256.hex(), source_pgm_sha256=None,
                origin=(version.origin_x, version.origin_y, version.origin_yaw), resolution=version.resolution,
                width=version.width, height=version.height, source='HUMAN', world_id=None, ros_floor_id=None)
        except ValidationError:
            fail(422, 'MAP_PROOF_UNAVAILABLE', '실측 지도 PNG 증명이 올바르지 않습니다.')
    if floor.provenance != 'SIMULATION' or version.provenance != 'SIMULATION':
        fail(422, 'MAP_PROOF_UNAVAILABLE', 'HUMAN 지도는 원본 PGM 증명이 없어 실행할 수 없습니다.')
    building = db.scalar(select(Building).where(Building.org_id == robot.org_id, Building.id == floor.building_id))
    meta = upload.metadata_json if upload is not None else {}
    try:
        source = connected_source(meta, version, building.sim_world_id if building is not None else None)
        if offline_static and not source and building is not None:
            from .sim_maps import history_source
            source = history_source(building.sim_world_id, floor.sim_floor_id, version, meta)
    except ValueError:
        fail(422, 'MAP_PROOF_UNAVAILABLE', '시뮬 지도 원본·좌표 증명을 확인할 수 없습니다.')
    if (upload is None or upload.provenance != 'SIMULATION' or building is None
            or version.source != 'IMPORT' or version.status not in ('APPROVED', 'SUPERSEDED')
            or source.get('source') != 'SIMULATION' or not building.sim_world_id
            or source.get('world_id') != building.sim_world_id or not floor.sim_floor_id
            or source.get('ros_floor_id') != floor.sim_floor_id
            or source.get('sha256') != version.image_sha256.hex()
            or upload.png_sha256 != version.image_sha256
            or (upload.width, upload.height) != (version.width, version.height)
            or meta.get('resolution') != version.resolution
            or meta.get('origin') != [version.origin_x, version.origin_y, version.origin_yaw]):
        fail(422, 'MAP_PROOF_UNAVAILABLE', '시뮬 지도 원본·좌표 증명을 확인할 수 없습니다.')
    try:
        return C.RunMapProof(floor_id=floor_id, map_version_id=version_id,
            image_sha256=version.image_sha256.hex(), source_pgm_sha256=source.get('source_pgm_sha256'),
            origin=(version.origin_x, version.origin_y, version.origin_yaw), resolution=version.resolution,
            width=version.width, height=version.height, source='SIMULATION',
            world_id=source['world_id'], ros_floor_id=source['ros_floor_id'])
    except ValidationError:
        fail(422, 'MAP_PROOF_UNAVAILABLE', '시뮬 지도 PGM 증명이 올바르지 않습니다.')


def execution_capabilities(realtime, rid, *, peer=None):
    current = realtime.agents.get(str(rid))
    if peer is not None and current is not peer:
        return None
    peer = current
    if peer is None or peer.closing:
        return None
    raw = peer.state.get('execution_capabilities')
    if raw is None:
        return None
    caps = C.ExecutionCapabilities.model_validate(raw)
    devices = peer.state.get('devices', [])
    if not any(d.get('kind') == 'CAMERA_RGB' and d.get('state') == 'OK' for d in devices):
        caps = caps.model_copy(update={'actions': [a.model_copy(update={
            'state': 'UNAVAILABLE', 'reason': 'RGB 카메라 장치가 정상 상태가 아닙니다'})
            if a.key == 'photo.rgb' and a.state == 'SUPPORTED' else a for a in caps.actions]})
    return caps


def require_execution(capabilities, required, revision, fail):
    try:
        if capabilities is None:
            raise ValueError('실행기가 scenario/2 기능을 아직 광고하지 않았습니다.')
        capabilities.require(required, revision)
        if 'photo.depth' in required:
            raise ValueError('깊이 사진 저장은 아직 지원하지 않습니다.')
    except ValueError as exc:
        fail(422, 'EXECUTION_UNAVAILABLE', '아직 실행할 수 없습니다: ' + str(exc))


def scenario_map_keys(snapshot):
    points = [*snapshot.waypoints]
    if snapshot.finish.get('target') is not None:
        points.append(snapshot.finish['target'])
    return dict.fromkeys((UUID(str(p['floor_id'])), UUID(str(p['map_version_id']))) for p in points)


def rehearsal_maps(db, robot, points, on_blocker, *, target_id=None):
    """Resolve and prove each source map, shared by run preparation and preview."""
    from .voxel_maps import simulation_twin

    source_floors = list(dict.fromkeys(floor for floor, _ in points))
    for floor in source_floors[1:]:
        on_blocker('FLOOR_TRANSITION_UNSUPPORTED', floor, '시뮬 예행은 한 층에서만 실행할 수 있습니다.')

    class MissingMap(Exception):
        pass

    def fail(_status, _code, message, _detail=None):
        raise MissingMap(message)

    proofs = {}
    for floor, version in points:
        try:
            resolved_floor, resolved_version = simulation_twin(db, robot, floor, version, fail, target_id)
            proof = map_proof(db, robot, resolved_floor, resolved_version, fail)
            if ((target_id is not None and resolved_version != target_id)
                    or (robot.sim_world_id and robot.sim_world_id != proof.world_id)):
                fail(422, 'MAP_PROOF_UNAVAILABLE', '선택한 시뮬 로봇과 같은 세계의 승인 지도가 필요합니다.')
        except MissingMap as exc:
            on_blocker('MAP_PROOF_UNAVAILABLE', floor, str(exc))
        else:
            proofs[floor, version] = proof
    return proofs


def fixed_scenario(db, robot, identifier, version, fail, *, capabilities=None, revision=None,
                   simulation_map_version_id=None, offline_static=False, real_start=None):
    row = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == robot.org_id,
        ScenarioVersion.scenario_id == identifier, ScenarioVersion.number == version))
    if row is None:
        fail(404, 'NOT_FOUND', '시나리오 판을 찾을 수 없습니다.')
    parent = db.scalar(select(Scenario).where(Scenario.org_id == robot.org_id,
        Scenario.id == identifier).with_for_update(read=True))
    if parent is None or parent.archived_at is not None:
        fail(409, 'RESOURCE_ARCHIVED', '삭제된 시나리오는 새로 실행할 수 없습니다.')
    require_live_floors(db, row, fail)
    if robot.simulation is not True:
        if (real_start is None or real_start.robot_id != robot.id or revision != real_start.revision
                or not real_start.checked.ok or real_start.checked.simulation
                or assigned_version(db, robot.org_id, robot.id, real_start.request) is None
                or (identifier, version) != (real_start.request.scenario_id, real_start.request.scenario_version)):
            fail(422, 'PRECHECK_FAILED', '실기 배정·시작 사용자·실행 전 점검 증명이 필요합니다.')
    from .scenario_maps import require_current_start
    require_current_start(db, row, fail)
    from .voxel_maps import simulation_twin
    proof_by_source = None
    if robot.simulation is True and revision is not None and not offline_static:
        proof_by_source = rehearsal_maps(db, robot, scenario_map_keys(row),
            lambda code, _floor, message: fail(422, code, message), target_id=simulation_map_version_id)

    def translated(point):
        point = dict(point)
        if robot.simulation is not True:
            return point
        key = UUID(str(point['floor_id'])), UUID(str(point['map_version_id']))
        if proof_by_source is None:
            floor, version_id = simulation_twin(db, robot, *key, fail, simulation_map_version_id)
        else:
            proof = proof_by_source[key]
            floor, version_id = proof.floor_id, proof.map_version_id
        point.update(floor_id=str(floor), map_version_id=str(version_id))
        return point
    points = []
    for stored_waypoint in row.waypoints:
        waypoint = translated(stored_waypoint)
        # These fields are for server-side scenario editing, never agent input.
        agent_point = {key: value for key, value in waypoint.items() if key not in ('name', 'wait_s')}
        wait_s = waypoint.get('wait_s')
        if wait_s is not None and revision is None:
            fail(422, 'EXECUTION_UNAVAILABLE', '지점 대기 시간을 적용하려면 scenario/2 실행기가 필요합니다.')
        mission = db.scalar(select(MissionVersion).where(MissionVersion.org_id == robot.org_id,
            MissionVersion.mission_id == UUID(waypoint['mission_id']),
            MissionVersion.number == waypoint['mission_version']))
        if mission is None:
            fail(422, 'PLAN_UNAVAILABLE', '고정 임무 판을 찾을 수 없습니다.')
        steps = [C.MissionStep.model_validate(step) for step in mission.steps]
        if wait_s is not None:
            if not any(step.action == 'WAIT' for step in steps):
                fail(422, 'PRECHECK_FAILED', '이 할 일에는 대기 단계가 없습니다.')
            seconds = C.WaitParams(seconds=wait_s).seconds
            steps = [C.MissionStep(action='WAIT', params={'seconds': seconds})
                     if step.action == 'WAIT' else step for step in steps]
        if revision is None:
            points.append(C.AgentScenarioWaypoint(**agent_point, mission_name=mission.name))
        else:
            required = C.mission_capabilities(steps)
            require_execution(capabilities, required, revision, fail)
            points.append(C.ExecutableAgentScenarioWaypoint(**agent_point, mission_name=mission.name,
                mission_steps=steps, required_capabilities=required))
    finish_data = dict(row.finish)
    if finish_data.get('target') is not None:
        finish_data['target'] = translated(finish_data['target'])
    finish = C.ScenarioFinish.model_validate(finish_data)
    all_points = [*points, *([finish.target] if finish.target is not None else [])]
    if robot.simulation is not True and any(
            (p.floor_id, p.map_version_id) != (real_start.request.floor_id, real_start.request.map_version_id)
            for p in all_points):
        fail(422, 'MAP_PROOF_UNAVAILABLE', '실기 임무는 승인 지도 한 판의 경유점만 지원합니다.')
    charge = charge_target(robot, row.waypoints[0], points[0], translated)
    if proof_by_source is None:
        proofs = [map_proof(db, robot, floor, version_id, fail, offline_static=offline_static)
                  for floor, version_id in dict.fromkeys((p.floor_id, p.map_version_id) for p in all_points)]
    else:
        proofs = list({(p.floor_id, p.map_version_id): p for p in proof_by_source.values()}.values())
    if revision is not None:
        require_execution(capabilities, [], revision, fail)
        extra = {'real_authorization': real_start.authorization()} if real_start is not None else {}
        if proof_by_source and len(proof_by_source) == 1:
            (source_floor, source_version), proof = next(iter(proof_by_source.items()))
            if (source_floor, source_version) != (proof.floor_id, proof.map_version_id):
                extra['rehearsal_source'] = C.RehearsalSourceMap(floor_id=source_floor, map_version_id=source_version)
        return row, C.ExecutableAgentScenario(id=identifier, number=version, waypoints=points,
            finish=finish, map_proofs=proofs, run_contract='scenario/2', execution_capability_revision=revision,
            **extra, **charge)
    return row, C.ProvenAgentScenario(id=identifier, number=version, waypoints=points,
                                      finish=finish, map_proofs=proofs, **charge)


def charge_target(robot, stored_first, first, translated):
    """복귀 끝 자리 (11/29): the robot's charge pose when it was set on the mission's floor and map version
    (stored or simulation twin). Coordinates belong to their map version's frame (05-API-SPEC), so a pose from
    another version, or one saved without a version, is not used and the agent returns to the mission start point."""
    pose = robot.charge_pose
    if not pose or not pose.get('map_version_id'):
        return {}
    point = dict(x=float(pose['x']), y=float(pose['y']), yaw=float(pose.get('yaw', 0)))
    if (pose['floor_id'], pose['map_version_id']) == (str(stored_first['floor_id']), str(stored_first['map_version_id'])):
        point = translated(dict(point, floor_id=pose['floor_id'], map_version_id=str(stored_first['map_version_id'])))
    elif (pose['floor_id'], pose['map_version_id']) == (str(first.floor_id), str(first.map_version_id)):
        point.update(floor_id=str(first.floor_id), map_version_id=str(first.map_version_id))
    else:
        return {}
    return {'charge_target': C.ScenarioPoint(**point)}


def install(app, DB, fail):
    @app.get('/api/v1/agent/scenarios/{identifier}', response_model=C.ExecutableAgentScenario | C.AgentScenario, response_model_exclude_unset=True)
    def scenario(identifier: UUID, request: Request, response: Response, db: DB,
                 version: int = Query(ge=1), run_contract: str | None = None,
                 execution_capability_revision: int | None = Query(default=None, ge=0),
                 simulation_map_version_id: UUID | None = None, run_id: UUID | None = None):
        rid = app.state.realtime.agent_identity(request.headers)
        robot = db.scalar(select(Robot).where(Robot.org_id == app.state.realtime.settings.org_id,
            Robot.id == UUID(rid), Robot.archived_at.is_(None)))
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        response.headers['Cache-Control'] = 'no-store'
        if ((run_contract is None) != (execution_capability_revision is None)
                or run_contract not in (None, 'scenario/2')):
            fail(422, 'EXECUTION_UNAVAILABLE', 'scenario/2 규약과 실행 기능 판을 함께 지정하세요.')
        caps = execution_capabilities(app.state.realtime, robot.id)
        real_start = None
        if not robot.simulation:
            real_start = from_thread.run(app.state.realtime.issued_real_plan, rid, run_id)
            if real_start is None or run_contract != 'scenario/2':
                fail(422, 'PRECHECK_FAILED', '실기 배정·시작 사용자·실행 전 점검 증명이 필요합니다.')
        row, plan = fixed_scenario(db, robot, identifier, version, fail,
            capabilities=caps, revision=execution_capability_revision, simulation_map_version_id=simulation_map_version_id,
            real_start=real_start)
        for proof in plan.map_proofs:
            db.execute(insert(AgentPlanMap).values(org_id=robot.org_id, robot_id=robot.id,
                scenario_version_id=row.id, map_version_id=proof.map_version_id).on_conflict_do_nothing())
        if real_start is not None and not from_thread.run(app.state.realtime.claim_real_plan, rid, run_id, real_start):
            fail(422, 'PRECHECK_FAILED', '계획을 받는 동안 실기 실행 승인이 바뀌었습니다.')
        return plan

    def planned_map(identifier, request, db):
        """A map version of this agent's authenticated fixed plans (AgentPlanMap), else 403/404."""
        rid = UUID(app.state.realtime.agent_identity(request.headers))
        org_id = app.state.realtime.settings.org_id
        allowed = db.scalar(select(AgentPlanMap).where(AgentPlanMap.org_id == org_id,
            AgentPlanMap.robot_id == rid, AgentPlanMap.map_version_id == identifier).limit(1))
        if allowed is None:
            fail(403, 'FORBIDDEN', '인증된 고정 계획에서 허용하지 않은 지도 판입니다.')
        row = db.scalar(select(MapVersion).where(MapVersion.org_id == org_id, MapVersion.id == identifier))
        if row is None:
            fail(404, 'NOT_FOUND', '지도 판을 찾을 수 없습니다.')
        return rid, row

    def stored(row, attribute):
        root = Path(app.state.realtime.settings.files_root).resolve()
        path = (root / getattr(row, attribute)).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            fail(503, 'FILE_STORAGE_ERROR', '지도 파일을 찾을 수 없습니다.')
        return path

    @app.get('/api/v1/agent/map-versions/{identifier}/image', response_class=FileResponse)
    def image(identifier: UUID, request: Request, db: DB):
        _, row = planned_map(identifier, request, db)
        return FileResponse(stored(row, 'image_path'), media_type='image/png', headers={
            'Cache-Control': 'private, no-store', 'ETag': '"' + row.image_sha256.hex() + '"'})

    @app.get('/api/v1/agent/map-versions/{identifier}/view-model', response_class=FileResponse)
    def view_model(identifier: UUID, request: Request, db: DB):
        """3D model of the map operators see this sim robot on (robots.presented_location): the sim camera
        photographs the same scene as the app's robot-tab view. The big-factory collision grid shows the field yard."""
        # 새로 뜬 시뮬 몸(임시 예행 로봇 포함)은 첫 계획 전이라 AgentPlanMap 이 없어 카메라 미리 준비(render_camera.warm)가 403 이었고,
        # 첫 사진 단계에서야 모형을 받고 Chrome 을 띄우느라 3 초 제한을 넘겼다 (조정 12/03 19:41 e2e · Go2 X 예행). 자기 세계 건물의 지도 판이면 계획 전에도 준다
        rid = UUID(app.state.realtime.agent_identity(request.headers))
        org_id = app.state.realtime.settings.org_id
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == rid, Robot.archived_at.is_(None)))
        own_world = robot is not None and robot.simulation and robot.sim_world_id is not None and db.scalar(
            select(Building.sim_world_id).join(Floor, (Floor.org_id == Building.org_id) & (Floor.building_id == Building.id))
            .join(MapVersion, (MapVersion.org_id == Floor.org_id) & (MapVersion.floor_id == Floor.id))
            .where(MapVersion.org_id == org_id, MapVersion.id == identifier)) == robot.sim_world_id
        if own_world:
            row = db.scalar(select(MapVersion).where(MapVersion.org_id == org_id, MapVersion.id == identifier))
        else:
            rid, row = planned_map(identifier, request, db)
        if robot is None or not robot.simulation:
            fail(403, 'FORBIDDEN', '시뮬 로봇만 시점 모형을 받습니다.')
        world = field_world(robot.sim_world_id)
        pair = registered_yards(db, row.org_id, world) if world is not None else None
        shown = pair[0] if pair is not None and pair[1].id == row.id else row
        site = factory_site(shown)
        if site is not None:  # the coloured factory board the app's map view and robot-tab view draw (proto/site.ts)
            return FileResponse(site[0], media_type='model/gltf-binary', headers={
                'Cache-Control': 'private, no-store', 'ETag': '"' + site[1] + '"',
                'X-Map-Version-Id': str(shown.id), 'X-Scene': 'factory-site'})
        if shown.model_sha256 is None:
            fail(404, 'MODEL_NOT_FOUND', '이 지도 판은 3D 모형이 없습니다.')
        floor = db.scalar(select(Floor).where(Floor.org_id == shown.org_id, Floor.id == shown.floor_id))
        headers = {'Cache-Control': 'private, no-store', 'ETag': '"' + shown.model_sha256.hex() + '"',
                   'X-Map-Version-Id': str(shown.id), 'X-Scene': 'map-model'}
        if floor is not None and floor.floor_z is not None:
            headers['X-Model-Floor-Z'] = repr(float(floor.floor_z))
        return FileResponse(stored(shown, 'model_path'), media_type='model/gltf-binary', headers=headers)


SITE_TEX = 'assets/maps_v2/factory_kr/factory_kr.glb'  # web proto/site.ts SITE_TEX_GLB, under the same FH_ASSET_DIR
SITE_HASHES = {}


def factory_site(version):
    """(path, sha256) of the factory texture board when this version shares its frame (web simcam factoryFrame:
    3200 x 2000 px, 1/3.5 m, origin (-25/3.5, -1980/3.5), yaw 0) and the host has the web assets; else None."""
    if ((version.width, version.height) != (3200, 2000) or abs(version.resolution - 1 / 3.5) >= 1e-4
            or abs(version.origin_x + 25 / 3.5) >= .05 or abs(version.origin_y + 1980 / 3.5) >= .05
            or abs(version.origin_yaw) >= 1e-3):
        return None
    root = os.environ.get('FH_ASSET_DIR', '').strip()
    path = Path(root, SITE_TEX).resolve() if root else None
    if path is None or not path.is_file():
        return None
    stat = path.stat()
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if key not in SITE_HASHES:
        SITE_HASHES.clear()
        SITE_HASHES[key] = hashlib.sha256(path.read_bytes()).hexdigest()
    return path, SITE_HASHES[key]


def recent_inspection(db, org_id, robot_id, scenario_id, at):
    """중복 점검 기준 (설정 u9_8 · OrgSettings.dup_inspect_min, 11/30).

    같은 곳 = 같은 시나리오 (판 무관 · 어느 로봇이든). 점검 = 시뮬 여부가 이 로봇과 같은 COMPLETED run.
    그 끝 시각 (ended_at) 이 at 기준 dup_inspect_min 분 안이면 거절 detail, 아니면 None.
    「같은 곳」 = 같은 시나리오는 알고 쓰는 단순화다. 더 엄격한 읽기는 같은 지점 (waypoint) 이 겹치는지 보는 것이다."""
    org = db.get(Organization, org_id)
    minutes = C.OrgSettings.from_stored(org.settings or {}).dup_inspect_min
    simulation = db.scalar(select(Robot.simulation).where(Robot.org_id == org_id, Robot.id == robot_id))
    last = db.execute(select(Run.id, Run.ended_at).join(ScenarioVersion, (ScenarioVersion.org_id == Run.org_id)
        & (ScenarioVersion.id == Run.scenario_version_id)).where(
        Run.org_id == org_id, Run.status == 'COMPLETED', Run.simulation.is_(bool(simulation)),
        ScenarioVersion.scenario_id == scenario_id, Run.ended_at > at - timedelta(minutes=minutes))
        .order_by(Run.ended_at.desc()).limit(1)).first()
    if last is None:
        return None
    allowed = last.ended_at + timedelta(minutes=minutes)
    return {'last_run_id': str(last.id), 'last_ended_at': last.ended_at.isoformat(),
            'allowed_at': allowed.isoformat(), 'retry_after_s': max(1, math.ceil((allowed - at).total_seconds())),
            'dup_inspect_min': minutes}


def reject(status, code, message, detail=None):
    raise ReportRejected({'NOT_FOUND': 'RUN_REPORT_NOT_FOUND',
                          'MAP_PROOF_UNAVAILABLE': 'RUN_REPORT_MAP',
                          'FLOOR_TRANSITION_UNSUPPORTED': 'RUN_REPORT_MAP',
                          'MAP_UPDATE_REQUIRED': 'RUN_REPORT_MAP',
                          'PLAN_UNAVAILABLE': 'RUN_REPORT_PLAN',
                          'PRECHECK_FAILED': 'RUN_REPORT_PROVENANCE',
                          'EXECUTION_UNAVAILABLE': 'RUN_REPORT_PLAN'}.get(code, 'RUN_REPORT_INVALID'))


def close_stale_run(db, org_id, run, at):
    """시뮬 · 데모 에이전트가 새 RUN_STARTED 를 보냈는데 같은 로봇의 끝나지 않은 run 이 DB 에 남은 경우.

    에이전트는 한 번에 한 실행만 돈다. 새 실행을 알렸다면 묵은 run 은 서버 재시작 · 끊김 · 에이전트 재시작으로
    끝 보고를 잃은 고아다 (12/05 18:41 복제 K-05 · K-07, 이전 MOVING 때문에 근무 순찰 RUN_STARTED 가
    RUN_REPORT_CONFLICT 로 격리되고 기록 불가가 47 회 쌓임). d17f2e530 stale_run_gate 와 같은 길로 FAILED
    RUN_REPORT_LOST 로 닫고 예약 칸도 같은 코드로 정리한다. 로봇에 정지 · 잠금은 보내지 않는다. 실기는 닫지 않는다."""
    from .scheduler import settle
    from .models import ScheduleSlot
    run.status, run.ended_at, run.fail_code = 'FAILED', at, 'RUN_REPORT_LOST'
    slot = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.run_id == run.id)
                     .with_for_update())
    if slot is not None and slot.run_state in ('STARTING', 'STARTED'):
        settle(db, org_id, slot, 'FAILED', 'RUN_REPORT_LOST')
    db.flush()


def start_run(db, robot, msg, at, capabilities=None, *, history=False, real_start=None):
    executable = msg.data.get('run_contract') == 'scenario/2'
    body = (C.ExecutableRunStarted if executable else C.ProvenRunStarted).model_validate(msg.data)
    if body.simulation != robot.simulation or (body.surface == 'pc' and not robot.simulation):
        raise ReportRejected('RUN_REPORT_PROVENANCE')
    if not robot.simulation and (history or not executable or real_start is None
                                 or not real_start.matches_report(robot, body)):
        raise ReportRejected('RUN_REPORT_PROVENANCE')
    user = db.scalar(select(User).where(User.org_id == robot.org_id, User.id == body.user_id,
        User.archived_at.is_(None), User.locked.is_(False)))
    if user is None or not (user.role == 'ORG_ADMIN' or robot.owner_user_id == user.id):
        raise ReportRejected('RUN_REPORT_OWNER')
    row, scenario = fixed_scenario(db, robot, body.scenario_id, body.scenario_version, reject,
        capabilities=capabilities, revision=body.execution_capability_revision if executable else None,
        simulation_map_version_id=body.map_version_id, offline_static=history, real_start=real_start)
    all_points = list(scenario.waypoints)
    if scenario.finish.target is not None:
        all_points.append(scenario.finish.target)
    if any(p.floor_id != body.floor_id or p.map_version_id != body.map_version_id for p in all_points):
        raise ReportRejected('RUN_REPORT_MAP')
    if len(scenario.map_proofs) != 1 or body.map_proof != scenario.map_proofs[0]:
        raise ReportRejected('RUN_REPORT_MAP')
    if db.get(Run, body.run_id) is not None:
        raise ReportRejected('RUN_REPORT_CONFLICT')
    open_run = db.scalar(select(Run).where(Run.robot_id == robot.id, Run.status.not_in(TERMINAL)).with_for_update())
    if open_run is not None:
        if not robot.simulation or history:
            raise ReportRejected('RUN_REPORT_CONFLICT')
        close_stale_run(db, robot.org_id, open_run, at)
    goals = [(C.ExecutableRunGoal if executable else C.RunGoal)(idx=i, **p.model_dump(exclude={'floor_id', 'map_version_id'}, exclude_unset=True))
             for i, p in enumerate(scenario.waypoints)]
    segment = (C.ExecutableRunSegment if executable else C.RunSegment)(floor_id=body.floor_id,
        map_version_id=body.map_version_id, goals=goals)
    plan = (C.ExecutableRunPlan(segments=[segment], run_contract='scenario/2',
        execution_capability_revision=body.execution_capability_revision) if executable else
        C.RunPlan(segments=[segment])).model_dump(mode='json', exclude_unset=True)
    # Preserve the fixed finish reference too; it is not another mission step.
    plan['finish'] = scenario.finish.model_dump(mode='json')
    plan['map_proofs'] = [proof.model_dump(mode='json') for proof in scenario.map_proofs]
    if real_start is not None:
        plan['start_precheck'] = real_start.checked.model_dump(mode='json')
        if real_start.low_battery_handover_id is not None:
            plan['low_battery_handover_id'] = real_start.low_battery_handover_id
    run = Run(id=body.run_id, org_id=robot.org_id, robot_id=robot.id, simulation=robot.simulation,
        assignment_id=real_start.request.assignment_id if real_start is not None else None,
        scenario_version_id=row.id, floor_id=body.floor_id,
        map_version_id=body.map_version_id, started_by=body.user_id, device_id=body.device_id,
        surface=body.surface, screen_id=body.screen_id, agent_instance_id=msg.agent_instance_id,
        status='QUEUED', plan=plan, started_at=at)
    db.add(run)
    db.flush()
    db.add_all([RunStep(org_id=robot.org_id, run_id=run.id, idx=i, status='PENDING')
                for i in range(len(goals))])
    db.flush()
    return run


def report_identity(raw):
    """Only the instance/sequence pair is required to address a rejection."""
    try:
        identity = C.RunRecorded(agent_instance_id=raw['agent_instance_id'], report_seq=raw['report_seq'])
        return identity
    except (KeyError, TypeError, ValueError):
        return None


def report_run_id(raw):
    try:
        value = raw.get('run_id') if raw.get('t') == 'run.update' else raw.get('data', {}).get('run_id')
        return UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        return None


def rejection(raw, code, expected=None):
    identity = report_identity(raw)
    if identity is None:
        return None
    fields = dict(agent_instance_id=identity.agent_instance_id, report_seq=identity.report_seq,
        run_id=report_run_id(raw), code=code,
        disposition='RETRY' if code in ('RUN_REPORT_SEQUENCE', 'RUN_REPORT_STORAGE') else 'QUARANTINE')
    if expected is not None:
        fields['expected_report_seq'] = expected
    return C.RunReportRejected(t='run.report_rejected', **fields).model_dump(mode='json', exclude_unset=True)


# Keys only the offline sim history writer (sim_history.py) may store; an agent's copy is dropped.
HISTORY_KEYS = frozenset({'sim_history', 'joint_log'})


def record(factory, org_id, rid, msg, capabilities=None, *, history_at=None, real_start=None, real_guard=None, end_soc=None,
           lock_wait_ms=None):
    """ACK/quarantine only after commit; robot lock serializes all replay decisions.

    history_at: only sim_history.write_run (never the agent link) passes a past receive time.
    It keeps HISTORY_KEYS and appends no notifications (past runs do not ring today's bell).
    lock_wait_ms: 링크 보고만. 남이 잡은 행을 그만큼만 기다리고 RETRY 로 돌려준다 (에이전트가 1.2 초 뒤 다시 보냄).
    오래 기다리면 보고 연결 둘을 잡아 잠기지 않은 다른 로봇의 보고까지 RETRY 가 된다 (Codex VERIFY-1013 2 절)."""
    with factory.begin() as db:
        if lock_wait_ms is not None:
            db.execute(text(f"SET LOCAL lock_timeout = '{int(lock_wait_ms)}ms'"))
        result = record_in(db, org_id, rid, msg, capabilities, history_at=history_at,
                           real_start=real_start, real_guard=real_guard, end_soc=end_soc)
        if real_guard is not None and result and result['t'] == 'run.recorded':
            db.flush()
            if not real_guard():
                db.rollback()
        else:
            return result
        if db.in_transaction():
            return result
    # Persist the quarantine as its own transaction after rolling back the run.
    return record(factory, org_id, rid, msg, capabilities, lock_wait_ms=lock_wait_ms)


def record_in(db, org_id, rid, msg, capabilities=None, *, history_at=None, real_start=None, real_guard=None, end_soc=None):
    """record() inside the caller's transaction: sim_history.write_run commits a whole past run
    as one unit (an interrupted import leaves nothing behind, never an open run)."""
    raw = msg if isinstance(msg, dict) else msg.model_dump(mode='json', exclude_unset=True)
    identity = report_identity(raw)
    received = now()
    if history_at is not None:
        if history_at.tzinfo is None or history_at > received:
            raise ValueError('history_at must be a past, timezone-aware time')
        received = history_at
    fingerprint = hashlib.sha256(json.dumps(raw, sort_keys=True, separators=(',', ':'),
                                           allow_nan=True).encode()).hexdigest()
    robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(rid)).with_for_update(key_share=True))  # FK key-share inserts never wait
    if robot is None:
        raise ReportRejected('RUN_REPORT_ROBOT')
    if identity is None:
        # Legacy display reports never cross the persistent run boundary.
        return None
    key = (robot.id, identity.agent_instance_id, identity.report_seq)
    accepted = db.get(RunReport, key)
    denied = db.get(RunReportRejection, (*key, fingerprint))
    if denied is not None:
        return rejection(raw, denied.code)
    if accepted is not None and accepted.request_hash == fingerprint:
        return identity.model_dump(mode='json')
    prior_denial = db.scalar(select(RunReportRejection).where(
        RunReportRejection.robot_id == robot.id,
        RunReportRejection.agent_instance_id == identity.agent_instance_id,
        RunReportRejection.report_seq == identity.report_seq).limit(1))
    if accepted is not None or prior_denial is not None:
        db.add(RunReportRejection(org_id=org_id, robot_id=robot.id,
            agent_instance_id=identity.agent_instance_id, report_seq=identity.report_seq,
            request_hash=fingerprint, monotonic_s=(accepted or prior_denial).monotonic_s,
            run_id=report_run_id(raw), code='RUN_REPORT_CONFLICT', at=received))
        return rejection(raw, 'RUN_REPORT_CONFLICT')
    previous = []
    for model in (RunReport, RunReportRejection):
        row = db.scalar(select(model).where(model.robot_id == robot.id,
            model.agent_instance_id == identity.agent_instance_id).order_by(model.report_seq.desc(), model.monotonic_s.desc()).limit(1))
        if row is not None:
            previous.append(row)
    last = max(previous, key=lambda row: row.report_seq) if previous else None
    expected = last.report_seq + 1 if last is not None else 1
    if (last is None and identity.report_seq not in (0, 1)) or (last is not None and identity.report_seq != expected):
        return rejection(raw, 'RUN_REPORT_SEQUENCE', expected)
    mono = raw.get('monotonic_s')
    try:
        valid_mono = (not isinstance(mono, bool) and isinstance(mono, (int, float))
                      and math.isfinite(mono) and mono >= 0)
    except OverflowError:
        valid_mono = False
    watermark = last.monotonic_s if last is not None else 0.
    code = None
    try:
        # Failed business validation must not leak run/step/event mutations.
        with db.begin_nested():
            if robot.archived_at is not None and not (history_at is not None and robot.history_only):
                raise ReportRejected('RUN_REPORT_ROBOT')
            if not valid_mono or mono < watermark:
                raise ReportRejected('RUN_REPORT_INVALID')
            if raw.get('t') == 'event':
                parsed = C.AgentEvent.model_validate(raw)
                if 'run_id' in parsed.data or parsed.code.startswith('RUN_'):
                    parsed = C.DurableAgentEvent.model_validate(raw)
            else:
                parsed = C.DurableAgentRunUpdate.model_validate(raw)
            if not robot.simulation and raw.get('code') == 'RUN_STARTED' and real_start is None:
                run_id = report_run_id(raw)
                previous_run = db.get(Run, run_id) if run_id is not None else None
                if previous_run is not None and previous_run.robot_id == robot.id:
                    raise ReportRejected('RUN_REPORT_CONFLICT')
            if real_guard is not None and not real_guard():
                raise ReportRejected('RUN_REPORT_PROVENANCE')
            apply_report(db, robot, parsed, received, capabilities, history=history_at is not None, real_start=real_start, end_soc=end_soc)
            db.flush()
            if real_guard is not None and not real_guard():
                raise ReportRejected('RUN_REPORT_PROVENANCE')  # STOP during the record work rolls it back
    except ReportRejected as exc:
        code = str(exc)
    except ValidationError:
        code = 'RUN_REPORT_INVALID'
    except IntegrityError as exc:
        # Only known business constraints are permanent; operational failures retry.
        name = getattr(getattr(exc.orig, 'diag', None), 'constraint_name', None)
        if name not in ('one_active_run', 'runs_pkey'):
            raise
        code = 'RUN_REPORT_CONFLICT'
    fields = dict(org_id=org_id, robot_id=robot.id, agent_instance_id=identity.agent_instance_id,
        report_seq=identity.report_seq, monotonic_s=max(mono, watermark) if valid_mono else watermark,
        request_hash=fingerprint, at=received)
    if code:
        db.add(RunReportRejection(**fields, run_id=report_run_id(raw), code=code))
    else:
        db.add(RunReport(**fields))
    return rejection(raw, code) if code else identity.model_dump(mode='json')


def refuse_start_ack(factory, org_id, rid, raw):
    """A STOP won after commit but before the first ACK. Close the queued run and deny replay."""
    identity = report_identity(raw)
    run_id = report_run_id(raw)
    code = 'RUN_REPORT_PROVENANCE'
    with factory.begin() as db:
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(rid)).with_for_update(key_share=True))
        if robot is None or identity is None or run_id is None:
            return rejection(raw, code)
        key = (robot.id, identity.agent_instance_id, identity.report_seq)
        accepted = db.get(RunReport, key)
        run = db.get(Run, run_id)
        if accepted is not None and run is not None and run.robot_id == robot.id and run.status == 'QUEUED':
            denied_key = (*key, accepted.request_hash)
            if db.get(RunReportRejection, denied_key) is None:
                db.add(RunReportRejection(org_id=org_id, robot_id=robot.id, agent_instance_id=identity.agent_instance_id,
                    report_seq=identity.report_seq, request_hash=accepted.request_hash, monotonic_s=accepted.monotonic_s,
                    run_id=run.id, code=code, at=now()))
            run.status, run.ended_at, run.fail_code = 'CANCELED', now(), 'START_AUTHORIZATION_LOST'
    return rejection(raw, code)


def temperature_tier(db, org_id, celsius):
    """(code, severity) of a joint temperature under the org alert policy (u9_5), None below caution.

    The agent still decides when to report (its own fixed 50 / 60 rise); the server decides the tier."""
    from .models import Organization
    policy = C.OrgSettings.from_stored(db.get(Organization, org_id).settings)
    if celsius >= policy.joint_temp_warning_c:
        return 'DEMO_TEMP_WARNING', 'error'
    if celsius >= policy.joint_temp_caution_c:
        return 'DEMO_TEMP_CAUTION', 'warn'
    return None


def battery_log_event(db, run, log_id):
    return db.scalar(select(Event).where(Event.org_id == run.org_id, Event.run_id == run.id,
        Event.code == 'RUN_SENSOR_LOG_RECORDED', Event.data['log_id'].astext == str(log_id)).limit(1))


def apply_report(db, robot, msg, received, capabilities=None, *, history=False, real_start=None, end_soc=None):
    offline_event = msg.t == 'event' and msg.code in HISTORY_ONLY_CODES
    if offline_event and not history:
        raise ReportRejected('RUN_REPORT_PROVENANCE')
    org_id = robot.org_id
    clean = public_data(msg.model_dump(mode='json', exclude_unset=True))
    run = None
    if msg.t == 'event' and msg.code == 'RUN_STARTED':
        run = start_run(db, robot, msg, received, capabilities, history=history, real_start=real_start)
    else:
        identifier = str(msg.run_id) if msg.t == 'run.update' else msg.data.get('run_id')
        if identifier is not None:
            try:
                run = db.scalar(select(Run).where(Run.org_id == org_id, Run.robot_id == robot.id,
                    Run.id == UUID(identifier)))
            except (ValueError, TypeError):
                raise ReportRejected('RUN_REPORT_INVALID') from None
            if run is None:
                raise ReportRejected('RUN_REPORT_NOT_FOUND')
    if run is not None and run.agent_instance_id != msg.agent_instance_id:
        # A restarted process may close the recovered run, never resume it.
        if msg.t != 'run.update' or msg.status != 'FAILED':
            raise ReportRejected('RUN_REPORT_INSTANCE')
    if msg.t == 'run.update' and run is not None and run.status not in TERMINAL:
        total = len(run.plan['segments'][0]['goals'])
        if msg.step > total or (msg.step == total and msg.status not in TERMINAL):
            raise ReportRejected('RUN_REPORT_STEP')
        if msg.status == 'COMPLETED' and run.plan.get('run_contract') == 'scenario/2':
            steps = list(db.scalars(select(RunStep).where(RunStep.run_id == run.id)))
            # A waypoint skipped on resume (RUN_WAYPOINT_SKIPPED, 11/28 19:24) counts as finished.
            if len(steps) != total or any(s.status not in ('DONE', 'SKIPPED') for s in steps):
                raise ReportRejected('RUN_REPORT_STATE')
        run.status, run.step = msg.status, msg.step
        run.progress = msg.progress.model_dump() if msg.progress else None
        run.wait_reason, run.fail_code = msg.wait_reason, msg.fail_code
        if msg.status in TERMINAL:
            run.ended_at = received
            run.wait_reason = None
            if isinstance(end_soc, (int, float)) and math.isfinite(end_soc):
                # 끝 배터리 = 끝 보고를 받은 그 순간 로봇 상태의 soc (위치 표본과 따로 · x 가 없어 경로에는 안 섞임 · Codex 재검증 31)
                run.path_actual = append_path([{'at': received.isoformat(), 'received_s': received.timestamp(), 'soc': float(end_soc), 'end': True}])
                db.flush()   # 식으로 붙인다: 그사이 커밋된 자취 점을 덮지 않음 · 뒤 읽기는 DB 값
    elif msg.t == 'event':
        from . import run_confirmations
        if msg.code == 'RUN_SENSOR_LOG_RECORDED':
            log = C.RunBatteryLog.model_validate(msg.data)
            if (history or run is None or not run.simulation or run.plan.get('run_contract') != 'scenario/2'
                    or not run_confirmations.active_slot(db, run, log.waypoint_idx)
                    or battery_log_event(db, run, log.log_id) is not None):
                raise ReportRejected('RUN_REPORT_PLAN')
            try:
                step = run.plan['segments'][0]['goals'][log.waypoint_idx]['mission_steps'][log.step_idx]
            except IndexError:
                raise ReportRejected('RUN_REPORT_PLAN') from None
            if ((step['action'], step['params'].get('device')) != ('SENSOR_LOG', 'battery')
                    or log.samples[-1].elapsed_s > step['params']['seconds']):
                raise ReportRejected('RUN_REPORT_PLAN')
        if msg.code == 'RUN_GAS_ALERT':
            alert = C.RunGasAlert.model_validate(msg.data)
            if history or run is None or run.status in TERMINAL or run.plan.get('run_contract') != 'scenario/2':
                raise ReportRejected('RUN_REPORT_PLAN')
            slot = db.get(RunStep, (run.id, alert.waypoint_idx))
            if slot is None or slot.status != 'ARRIVED':   # only while that waypoint's steps run
                raise ReportRejected('RUN_REPORT_PLAN')
            try:
                step = run.plan['segments'][0]['goals'][alert.waypoint_idx]['mission_steps'][alert.step_idx]
            except IndexError:
                raise ReportRejected('RUN_REPORT_PLAN') from None
            if step['action'] != 'GAS_MEASURE' or step['params'].get('spot') != alert.spot:
                raise ReportRejected('RUN_REPORT_PLAN')
        if msg.code == run_confirmations.REQUEST:
            payload = C.RunConfirmationRequest.model_validate(msg.data)
            if history or not run_confirmations.request_matches(db, run, payload):
                raise ReportRejected('RUN_REPORT_PLAN')
        if msg.code == 'SIM_LOW_BATTERY_RETURN_READY':
            idx = msg.data.get('start_idx')
            step = db.get(RunStep, (run.id, idx)) if run is not None and type(idx) is int and 0 <= idx < 200 else None
            if (not robot.simulation or history or step is None or step.status != 'SKIPPED'
                    or (step.results or {}).get('reason') != 'OPERATOR_RETURN'):
                raise ReportRejected('RUN_REPORT_STATE')
        if msg.code in DEMO_INCIDENT_CODES and (
                not robot.demo or run is None or not run.simulation or history):
            raise ReportRejected('RUN_REPORT_STATE')
        celsius = msg.data.get('temperature_c')
        if (msg.code in ('DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING')
                and type(celsius) in (int, float) and math.isfinite(celsius)):
            # Without a number the agent's own tier stands (an alert is never dropped for a bad field).
            tier = temperature_tier(db, org_id, celsius)
            if tier is None:
                return  # below the org's caution: acknowledged, not an alert
            rise = msg.data.get('rise')
            if type(rise) is int and run is not None:
                # The demo agent reports every degree of one rise; only a higher tier is a new alert.
                seen = set(db.scalars(select(Event.code).where(Event.run_id == run.id,
                    Event.code.in_(('DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING')),
                    Event.data['rise'].astext == str(rise))))
                if tier[0] in seen or 'DEMO_TEMP_WARNING' in seen:
                    return
            msg = msg.model_copy(update={'code': tier[0], 'severity': tier[1]})
        if msg.code in ('RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED', 'RUN_WAYPOINT_SKIPPED', 'RUN_WAYPOINT_REVISITED'):
            body = {'RUN_WAYPOINT_ARRIVED': C.RunWaypointArrived, 'RUN_WAYPOINT_RECORDED': C.RunWaypointRecorded,
                    'RUN_WAYPOINT_SKIPPED': C.RunWaypointSkipped,
                    'RUN_WAYPOINT_REVISITED': C.RunWaypointRevisited}[msg.code].model_validate(msg.data)
            if run is None or run.status in TERMINAL:
                raise ReportRejected('RUN_REPORT_STATE')
            step = db.get(RunStep, (run.id, body.idx))
            if step is None:
                raise ReportRejected('RUN_REPORT_STEP')
            goal = run.plan['segments'][0]['goals'][body.idx]
            if (body.floor_id != run.floor_id or body.map_version_id != run.map_version_id
                    or any(str(getattr(body, k)) != str(goal[k]) for k in
                           ('mission_id', 'mission_version', 'mission_name', 'waypoint_ref'))):
                raise ReportRejected('RUN_REPORT_PLAN')
            if msg.code == 'RUN_WAYPOINT_ARRIVED':
                if step.status == 'PENDING':
                    step.status, step.arrived_at = 'ARRIVED', received
            elif msg.code == 'RUN_WAYPOINT_REVISITED':
                # 이전 지점 (팀장 18:59): the person sent the run back here; it will be reached and recorded again.
                # The earlier record stays in the event table (RUN_WAYPOINT_RECORDED rows).
                step.status, step.arrived_at, step.done_at, step.results = 'PENDING', None, None, None
            elif msg.code == 'RUN_WAYPOINT_SKIPPED':
                # Resume went past it (reached by hand, or chosen on the screen); its mission steps did not run.
                if step.status in ('DONE', 'FAILED'):
                    raise ReportRejected('RUN_REPORT_STATE')
                step.status, step.done_at = 'SKIPPED', received
                step.results = {'mode': 'SKIPPED', 'reason': body.reason}
            else:
                if step.status not in ('ARRIVED', 'DONE'):
                    raise ReportRejected('RUN_REPORT_STATE')
                executable = run.plan.get('run_contract') == 'scenario/2'
                if executable != isinstance(body.results, C.RunExecutedResults):
                    raise ReportRejected('RUN_REPORT_PLAN')
                if executable:
                    try:
                        body.results.validate_plan(C.ExecutableRunGoal.model_validate(goal),
                            run.plan['execution_capability_revision'], simulation=run.simulation)
                    except ValueError:
                        raise ReportRejected('RUN_REPORT_PLAN') from None
                    unanswered = []
                    for result in body.results.steps:
                        if result.failure_code == 'CONFIRM_UNANSWERED':
                            request = run_confirmations.unanswered_matches(db, run, body.idx, result.step_idx, received)
                            if request is None:
                                raise ReportRejected('RUN_REPORT_PLAN')
                            unanswered.append(request)
                        if result.sensor_log_id is not None and result.source in ('lidar', 'rgb'):
                            from .sensor_logs import stored_event
                            event = stored_event(db, org_id, run.id, result.sensor_log_id)
                            if (event is None or event.robot_id != robot.id
                                    or (event.data['waypoint_idx'], event.data['step_idx'], event.data['device'])
                                    != (body.idx, result.step_idx, result.source)):
                                raise ReportRejected('RUN_REPORT_PLAN')
                        elif result.sensor_log_id is not None:
                            event = battery_log_event(db, run, result.sensor_log_id)
                            if (event is None or step.arrived_at is None or event.at < step.arrived_at
                                    or (event.data['waypoint_idx'], event.data['step_idx']) != (body.idx, result.step_idx)):
                                raise ReportRejected('RUN_REPORT_PLAN')
                            result.sensor_log = C.RunBatteryLog.model_validate({
                                k: event.data[k] for k in C.RunBatteryLog.model_fields}).samples
                        if ((run.simulation or result.confirmation_id is not None)
                                and (result.action, result.status) == ('OPERATOR_CONFIRM', 'SUCCEEDED')
                                and not run_confirmations.result_matches(
                                    db, run, body.idx, result.step_idx, result.confirmation_id)):
                            raise ReportRejected('RUN_REPORT_PLAN')
                        if result.photo is None:
                            continue
                        photo = db.scalar(select(Photo).where(Photo.org_id == org_id,
                            Photo.robot_id == robot.id, Photo.run_id == run.id,
                            Photo.waypoint_idx == body.idx, Photo.step_idx == result.step_idx,
                            Photo.id == result.photo.photo_id, Photo.status == 'STORED'))
                        if photo is None or (photo.source, photo.captured_at, photo.sha256) != (
                                result.photo.source, result.photo.captured_at, result.photo.sha256):
                            raise ReportRejected('RUN_REPORT_PLAN')
                    value = body.results.model_dump(mode='json')
                    # 근무조 무응답 확인은 할 일 실패가 아니다: 지점은 DONE, 기록에는 CONFIRM_UNANSWERED 가 남는다.
                    failed = any(r.status == 'FAILED' and r.failure_code != 'CONFIRM_UNANSWERED'
                                 for r in body.results.steps)
                else:
                    value, failed, unanswered = {'mode': 'DISPLAY_ONLY', **goal}, False, []
                if step.status == 'DONE' and step.results != value:
                    raise ReportRejected('RUN_REPORT_CONFLICT')
                if step.status != 'DONE':
                    for request in unanswered:  # 관제 사건: 「운영자 확인 없음」 (승인 아님, user_id 없음)
                        db.add(render(db, Event(org_id=org_id, robot_id=robot.id, run_id=run.id, at=received,
                            category='RUN', severity='WARN', code=run_confirmations.UNANSWERED,
                            data={k: request.data[k] for k in ('run_id', 'request_id', 'waypoint_idx', 'step_idx', 'prompt')
                                  if k in request.data})))
                step.status, step.done_at = 'FAILED' if failed else 'DONE', step.done_at or received
                step.results = value
        data = {k: v for k, v in msg.data.items() if history or k not in HISTORY_KEYS}
        ev = render(db, Event(org_id=org_id, robot_id=robot.id,
            run_id=run.id if run else None, at=received, robot_at=msg.robot_at,
            user_id=run.started_by if msg.code in (run_confirmations.REQUEST, 'RUN_SENSOR_LOG_RECORDED') else None,
            code=msg.code, severity=msg.severity.upper(),
            category='SAFETY' if msg.code in DEMO_INCIDENT_CODES else 'RUN' if run else CATEGORIES.get(msg.code, 'LINK'),
            data=public_data({**data, **{k: clean[k] for k in
                ('agent_instance_id', 'report_seq', 'monotonic_s') if k in clean}})), agent=not offline_event)
        db.add(ev)
        if msg.code in AGENT_CODES and not history:
            append_for_event(db, ev)


def append_path(points):
    """path_actual 끝에 붙이는 SQL 식. 배열 전체를 읽어 다시 쓰지 않는다: 같은 행을 다른 트랜잭션이 바꿔도
    (자취 쓰기 · 끝 보고) 앞서 커밋된 점이 사라지지 않는다 (Codex VERIFY-1013 2 절 lost update)."""
    from sqlalchemy import bindparam
    from sqlalchemy.dialects.postgresql import JSONB
    return func.coalesce(Run.path_actual, func.jsonb_build_array()).op('||')(bindparam(None, points, type_=JSONB))


def insert_path(points):
    """끝난 실행에 늦게 쓰는 점: 끝 표지 (end) 가 마지막이면 그 앞에 넣는다 (끝 배터리 = 마지막 요소 그대로)."""
    from sqlalchemy import bindparam, case, literal
    from sqlalchemy.dialects.postgresql import JSONB
    pts, last = bindparam(None, points, type_=JSONB), Run.path_actual[-1]
    return case((last['end'].as_boolean().is_(True),
                 Run.path_actual.op('-', return_type=JSONB)(literal(-1)).op('||', return_type=JSONB)(pts)
                 .op('||', return_type=JSONB)(func.jsonb_build_array(last))),
                else_=append_path(points))


def path_points(items, floor, version, started, ended, tail):
    """(pose, 받은 시각) 가운데 이 실행 것: 같은 층 · 지도판, 시작 뒤 (ended 를 주면 끝 전), 앞 점에서 1 초 이상."""
    last = next((p.get('received_s') for p in tail if isinstance(p, dict) and not p.get('end')), None)
    points = []
    for pose, at in items:
        if str(floor) != pose['floor_id'] or str(version) != pose['map_version_id']:
            continue
        if (started is not None and at < started) or (ended is not None and at > ended):
            continue
        if last is None or at.timestamp() - last >= 1:
            points.append(dict(pose, at=at.isoformat(), received_s=at.timestamp()))
            last = at.timestamp()
    return points


def sample_paths(factory, org_id, rid, items, *, wait=False):
    """쌓인 자취 점 (pose, 받은 시각[, 받을 때의 실행]) 을 한 번에 붙인다. 실행 행이 잠겨 있으면 wait=False 는 기다리지
    않고 'locked' 를 돌려준다 (점은 부르는 쪽 버퍼에 남아 다음에 붙는다 · 자취 끊김 없음). 1 초 간격 · 층 · 지도판 맞춤은 그대로.
    받을 때 실행을 알면 그 실행에, 모르면 그 시각에 돌던 실행에 붙인다. 이미 끝난 실행이면 끝 표지 앞에 넣는다: 자취 연결이
    막힌 동안 끝 보고가 먼저 커밋돼도 점을 잃지 않는다 (Codex VERIFY-1013 2 차 2 절)."""
    keys = ('x', 'y', 'yaw', 'floor_id', 'map_version_id')
    items = sorted(((i[0], i[1], i[2] if len(i) > 2 else None, i[3] if len(i) > 3 else None) for i in items
                    if all(i[0].get(k) is not None for k in keys)), key=lambda i: i[1])
    if not items:
        return None
    robot = (Run.org_id == org_id, Run.robot_id == UUID(rid))
    cols = (Run.id, Run.floor_id, Run.map_version_id, Run.started_at, Run.ended_at, Run.path_actual[-1], Run.path_actual[-2])
    lock = dict(of=Run, skip_locked=not wait)
    with factory.begin() as db:
        live = db.execute(select(*cols).where(*robot, Run.status.not_in(TERMINAL)).with_for_update(**lock)).first()
        if live is None and not wait and db.scalar(select(Run.id).where(*robot, Run.status.not_in(TERMINAL)).limit(1)):
            return 'locked'
        mine, tagged, early, late = [], {}, [], {}
        for pose, at, run, got in items:
            if live is not None and (run == str(live.id) or (run is None and live.started_at is not None
                                                             and at >= live.started_at)):
                mine.append((pose, at))
            elif run is not None and (live is None or run != str(live.id)):
                tagged.setdefault(run, []).append((pose, at, got))
            else:
                early.append((pose, at))
        for run, group in tagged.items():   # 받을 때 돌던 실행 · 그 뒤 끝남
            try:
                key = UUID(run)
            except ValueError:
                continue
            ended = db.execute(select(*cols).where(*robot, Run.id == key).with_for_update(**lock)).first()
            if ended is None:
                if not wait and db.scalar(select(Run.id).where(*robot, Run.id == key)):
                    return 'locked'
                continue
            group = [(pose, at) for pose, at, got in group   # 끝 보고 받은 뒤 서버가 받은 점은 그 실행 것이 아님 (Codex 4 차 1)
                     if got is None or ended.ended_at is None or got <= ended.ended_at]
            late.setdefault(ended.id, (ended, []))[1].extend(group)
        if early and not db.scalar(select(Run.id).where(*robot, Run.ended_at >= early[0][1]).limit(1)):
            early = []   # 실행 없이 받은 점 (대기 · 충전 중): 예전처럼 버림 · 질의 하나로
        while early:   # 실행을 모르고 받은 점: 그 시각에 돌던 실행 (로봇당 한 번에 하나) · 없으면 어느 실행 것도 아님
            at = early[0][1]
            covering = (*robot, Run.status.in_(TERMINAL), Run.started_at <= at, Run.ended_at >= at)
            ended = db.execute(select(*cols).where(*covering).limit(1).with_for_update(**lock)).first()
            if ended is None:
                if not wait and db.scalar(select(Run.id).where(*covering).limit(1)):
                    return 'locked'
                early = early[1:]
                continue
            group = [i for i in early if i[1] <= ended.ended_at]
            early = early[len(group):]
            late.setdefault(ended.id, (ended, []))[1].extend(group)
        # 끝난 실행마다 꼬리표 점 · 시각 점을 모아 시각 순서로 한 번에 쓴다. 꼬리표 점을 먼저 쓰면 그보다 앞선 시각 점이
        # 1 초 간격 검사에 버려진다 (Codex 배포 검증 막음: 혼합 spool [0, 7, 8, 끝] → [0, 8, 끝]).
        for ended, group in late.values():
            points = path_points(sorted(group, key=lambda i: i[1]), ended.floor_id, ended.map_version_id,
                                 ended.started_at, None, (ended[5], ended[6]))
            if points:
                db.execute(update(Run).where(Run.id == ended.id).values(path_actual=insert_path(points)))
        if live is not None:
            points = path_points(mine, live.floor_id, live.map_version_id, live.started_at, None, (live[5],))
            if points:
                db.execute(update(Run).where(Run.id == live.id).values(path_actual=append_path(points)))
    return None


def sample_path(factory, org_id, rid, pose, at):
    return sample_paths(factory, org_id, rid, [(pose, at)], wait=True)


def returning_marks(factory, org_id):
    """끝나지 않은 실행 중 복귀 (OPERATOR_RETURN) 로 넘긴 단계가 있는 것: {run_id: 넘긴 첫 지점}. 서버가 켜질 때
    Realtime.returning_runs 를 DB 에서 되살린다 (Codex 1203p 8 차: 재시작 뒤 화면 state.run 이 12/12 로 돌아옴)."""
    with factory() as db:
        rows = db.execute(select(RunStep.run_id, func.min(RunStep.idx)).join(Run, Run.id == RunStep.run_id)
            .where(Run.org_id == org_id, Run.status.not_in(TERMINAL), RunStep.status == 'SKIPPED',
                   RunStep.results['reason'].astext == 'OPERATOR_RETURN')
            .group_by(RunStep.run_id)).all()
    return {str(run_id): idx for run_id, idx in rows}


def snapshot(factory, org_id, rid, identifier):
    with factory() as db:
        query = select(Run).where(Run.org_id == org_id, Run.robot_id == UUID(rid))
        query = query.where(Run.id == UUID(str(identifier))) if identifier is not None else query.where(Run.status.not_in(TERMINAL))
        run = db.scalar(query)
        if run is not None:
            return dict(run_id=str(run.id), status=run.status, step=run.step,
                        progress=run.progress, wait_reason=run.wait_reason, fail_code=run.fail_code)


def scheduled_run(factory, org_id, identifier):
    """True when a schedule slot started this run under a server RUN lease (scheduler.relink resumes only those)."""
    from .models import ScheduleSlot
    with factory() as db:
        return db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
                                                       ScheduleSlot.run_id == UUID(str(identifier)))) is not None


def run_route(factory, org_id, rid, identifier):
    """The stored plan's waypoint points for one run (the agent plans no path points to share).
    None when the run or its plan is not stored."""
    if identifier is None:
        return None
    with factory() as db:
        run = db.scalar(select(Run).where(Run.org_id == org_id, Run.robot_id == UUID(rid),
                                          Run.id == UUID(str(identifier))))
        segments = (run.plan or {}).get('segments') if run is not None else None
        if not segments:
            return None
        segment = segments[0]
        return dict(run_id=str(run.id), floor_id=str(segment['floor_id']),
                    map_version_id=str(segment['map_version_id']),
                    points=[(goal['x'], goal['y']) for goal in segment['goals']])


def remaining_m(run, location, route):
    """Remaining path length in metres: the polyline position -> next waypoint -> ... -> last waypoint.
    COMPLETED is 0. Unknown (no pose, another map, another run's route, a stopped-short run) is None."""
    if not run:
        return None
    if run.get('status') == 'COMPLETED':
        return 0.0
    if run.get('status') in TERMINAL or route is None or route['run_id'] != str(run.get('run_id')):
        return None
    progress = run.get('progress') or {}
    done, points = progress.get('done'), route['points']
    if progress.get('total') != len(points) or not isinstance(done, int) or not 0 <= done <= len(points):
        return None
    if (not location or location.get('x') is None or location.get('y') is None
            or str(location.get('floor_id')) != route['floor_id']
            or str(location.get('map_version_id')) != route['map_version_id']):
        return None
    total, here = 0.0, (location['x'], location['y'])
    for point in points[done:]:
        total += math.hypot(point[0] - here[0], point[1] - here[1])
        here = point
    return round(total, 2)
