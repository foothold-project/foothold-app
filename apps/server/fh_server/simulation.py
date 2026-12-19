"""Authenticated lifecycle relay. Phone commands and pass issuance stay independent."""
import asyncio
from contextlib import suppress
import hashlib
from datetime import timedelta
import json
import logging
import math
import os
from pathlib import Path
import re
import stat
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler
from uuid import UUID, uuid4

from fastapi import Response
from sqlalchemy import func, select

from .floor_maps import approved_bindings
from .ui1_factory import field_world, registered_yards
from . import sim_maps
from apps.contracts import models as C
from apps.contracts.simulation_ports import allowed_ports, extra_ports_from_env
from .map_files import cell_free, gray_pixels
from .maps import bounded_features, within_map
from .models import Building, Event, Floor, MapVersion, Robot, Terrain, Upload, User, now
from .zones import inside_polygon
from . import phone_pass
from .security import digest, token


# Exact pre-creation rejections only. Unknown codes/statuses remain uncertain.
# 임시 예행 로봇 (팀장 12/03 17:27): 시뮬 보기 화면이 이 간격 안에 다시 알리지 않으면 서버가 지운다 (웹은 60 초마다 알림).
REHEARSAL_TTL = timedelta(seconds=int(os.environ.get('FH_SIM_REHEARSAL_TTL_S', '300')))

START_REJECTIONS = frozenset({
    (400, 'SIM_VALIDATION'), (400, 'SIM_IDENTITY_INVALID'), (400, 'SIM_CREDENTIAL_INVALID'),
    (400, 'SIM_WORLD_UNKNOWN'), (400, 'SIM_WORLD_INVALID'),
    (404, 'SIM_WORLD_NOT_FOUND'), (404, 'SIM_SLOT_NOT_FOUND'),
    (409, 'SIM_WORLD_BUSY'), (409, 'SIM_OWNER_LIMIT'),
    (409, 'SIM_NATIVE_SINGLE_ONLY'), (409, 'SIM_ROBOT_LIMIT'),
    # Requested start point: the manager checks it before any row or process.
    (400, 'SIM_SPAWN_INVALID'), (409, 'SIM_SPAWN_UNSUPPORTED'),
    # Manager checks asset files before acquiring its lease or invoking the launcher.
    (503, 'SIM_ASSET_MISSING'),
})


class RelayError(Exception):
    def __init__(self, code='SIM_UNAVAILABLE', status=503, detail=None):
        self.code, self.status = code, status
        # Never relay arbitrary remote text, paths or credentials. Optional
        # diagnostics cannot change the existing code/status verdict.
        self.detail = {}
        if isinstance(detail, dict):
            try:
                safe = {k: v for k, v in detail.items() if k in C.SimFailureDetail.model_fields}
                self.detail = C.SimFailureDetail.model_validate(safe).model_dump(exclude_none=True)
            except (ValueError, TypeError):
                self.detail = {'reason': 'unknown'}


def start_not_created(error):
    return ((error.status, error.code) == (503, 'SIM_UNAVAILABLE')
            and error.detail.get('reason') == 'resources_low'
            and error.detail.get('start_not_created') is True)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, newurl):
        return None  # authenticated loopback requests must never follow redirects


class Relay:
    def __init__(self, url, key_path):
        parsed = urlsplit(url)
        if (parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or parsed.username is not None
                or parsed.password is not None or parsed.path or parsed.query or parsed.fragment
                or parsed.port not in allowed_ports(extra_ports_from_env())):
            raise ValueError('simulation manager requires explicit loopback URL and approved port')
        fd = os.open(key_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
        with os.fdopen(fd, 'rb') as source:
            info = os.fstat(source.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.geteuid():
                raise ValueError('private simulation service key file required')
            self.secret = source.read(257).decode().strip()
        if not 32 <= len(self.secret) <= 256 or not self.secret.isascii():
            raise ValueError('service key must have 32..256 ASCII characters')
        self.url = url
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def request(self, method, path, body=None, *, timeout=None):
        try:
            request = Request(self.url + path, method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers={'Authorization': 'Bearer ' + self.secret, 'Content-Type': 'application/json'})
            try:
                with self.opener.open(request, timeout=timeout if timeout is not None else (5 if method == 'GET' else 180)) as response:
                    raw = response.read(65537)
                if len(raw) > 65536:
                    raise RelayError()
                return json.loads(raw)
            except HTTPError as error:
                # The outer boundary also covers reading/decoding an error body.
                # Only code/status and allowlisted diagnostics cross it.
                body = json.loads(error.read(4097))['error']
                code = body['code']
                if not isinstance(code, str) or not code.startswith('SIM_') or len(code) > 64:
                    code = 'SIM_UNAVAILABLE'
                raise RelayError(code, error.code if error.code in (400, 404, 409, 503) else 503,
                                 body.get('detail')) from None
        except RelayError as error:
            raise error from None
        except (ConnectionRefusedError, URLError) as error:
            cause = error.reason if isinstance(error, URLError) else error
            detail = {'reason': 'manager_unreachable'} if isinstance(cause, ConnectionRefusedError) else None
            raise RelayError(detail=detail) from None
        except Exception:
            # Transport, status, body and decoder failures are all uncertain.
            # BaseException (interrupts, cancellation, exit) deliberately escapes.
            raise RelayError() from None


# Charging while off (S16b, 11/29): Go2 X charges only with the battery out, so the time a sim was off counts as
# charging time. Only a confirmed stop counts (a SIM_ROBOT_REMOVED of that body at or after its last report, less
# STOP_MATCH_S for the stop logged before the link closed): AGENT_DISCONNECTED is a link loss, the body may have kept
# running, so with only that no charge is added (Codex P2, d80b7259). Charging into the 8000 mAh pack at 6.4 A: 100 x 6.4 / 8 = 80 %/h, 0 -> 100 in 75 min (lead 12/05 14:4x: a real
# charge is full in 1 h ~ 1 h 30, the middle taken; the standard 3.5 A charger spec gave 2.3 h).
# Same values as apps/simagent/vitals.mjs CHARGER (test_sim_vitals_resume checks they match). Source:
# lead 12/05 14:4x (see vitals.mjs CHARGER).
CHARGE_PCT_PER_H = 100 * 6.4 / 8.0
STOP_MATCH_S = 60
ADJUSTED = 'SIM_VITALS_ADJUSTED'  # restart adjust (mai 결정 80): charge counts only after its own time (max below)
VITALS_CODES = ('AGENT_DISCONNECTED', ADJUSTED)


def vitals_after(db, org_id, robot_id):
    """Event id after which this body's records count, or None (this start is the first one after a release).

    A user DELETE ends that body's history (review R3). Its own link record can still land after
    the release, so only a link of a start requested after the release counts.
    """
    released = db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SIM_ROBOT_REMOVED',
        Event.data['robot_id'].astext == str(robot_id), Event.data['reason'].astext == 'requested')
        .order_by(Event.id.desc()).limit(1))
    if released is None:
        return 0
    return db.scalar(select(Event.id).where(Event.org_id == org_id, Event.code == 'SIM_ROBOT_REQUESTED',
        Event.data['robot_id'].astext == str(robot_id), Event.id > released).order_by(Event.id).limit(1))


def last_vitals(db, org_id, robot_id):
    """Same body restart: the server's last received battery/joint report for this robot, or None.

    The source is the server's own AGENT_DISCONNECTED record (realtime.disconnect_data), or a later
    SIM_VITALS_ADJUSTED record of the restart adjust tool (apps/server/tools/sim_restart_adjust.py), whose
    value already holds the off-time charge. The time since goes as rest_s; the simulator cools the joints.
    """
    after = vitals_after(db, org_id, robot_id)
    if after is None:
        return None  # this start is the first one after the release
    record = db.scalar(select(Event).where(Event.org_id == org_id, Event.robot_id == robot_id,
        Event.code.in_(VITALS_CODES), Event.data.has_key('sim_vitals'), Event.id > after)
        .order_by(Event.id.desc()).limit(1))
    if record is None:
        return None
    try:
        saved = record.data['sim_vitals']
        rest_s = max(0.0, (now() - record.at).total_seconds()) + float(saved.get('state_age_s') or 0)
        # The record's generation: the last start request before it (sim_generation only grows there, with that event).
        # A removal of an earlier generation of the same slot is not this one's stop (Codex P2, 8a8dbf93).
        generation = db.scalar(select(Event.data['generation'].astext).where(Event.org_id == org_id,
            Event.code == 'SIM_ROBOT_REQUESTED', Event.data['robot_id'].astext == str(robot_id), Event.id < record.id)
            .order_by(Event.id.desc()).limit(1))
        stopped = None if generation is None else db.scalar(select(Event.at).where(Event.org_id == org_id,
            Event.code == 'SIM_ROBOT_REMOVED', Event.data['robot_id'].astext == str(robot_id),
            Event.data['generation'].astext == generation,
            Event.id > after,  # this body's, not a released one's
            Event.at >= record.at - timedelta(seconds=STOP_MATCH_S))
            .order_by(Event.at).limit(1))
        # charge from the confirmed stop (never before the last report); none: no charge. Future times add nothing.
        off_s = 0.0 if stopped is None else max(0.0, (now() - max(stopped, record.at)).total_seconds())
        soc = saved.get('battery_soc')
        if soc is not None:
            soc = C.SimVitalsStart(battery_soc=soc, rest_s=0).battery_soc  # the recorded value must be valid (no clamp of 180)
            soc = min(100.0, soc + CHARGE_PCT_PER_H * off_s / 3600)
        return C.SimVitalsStart(battery_soc=soc, joint_temp_c=saved.get('joint_temp_c'),
                                rest_s=round(rest_s, 3)).model_dump(mode='json')
    except (ValueError, TypeError, KeyError, AttributeError):
        return None  # never start from a value the server did not cleanly record


def start_map(db, org_id, world_id, spawn_floor_id):
    """(floor, approved version, field map) of the floor a body starts on; field map = the paired approved field
    version for FIELD worlds, else the approved version itself. Missing parts are None."""
    world, _, alias = world_id.partition('/')
    floors = list(db.scalars(select(Floor).join(Building, Building.id == Floor.building_id).where(
        Building.org_id == org_id, Building.sim_world_id == world, Building.archived_at.is_(None),
        Floor.org_id == org_id, Floor.archived_at.is_(None), Floor.sim_floor_id.is_not(None))))
    key = spawn_floor_id or alias or None
    floor = next((f for f in floors if f.sim_floor_id == key), None) if key else (floors[0] if len(floors) == 1 else None)
    version = None if floor is None or floor.approved_version_id is None else db.scalar(select(MapVersion).where(
        MapVersion.org_id == org_id, MapVersion.id == floor.approved_version_id, MapVersion.floor_id == floor.id,
        MapVersion.status == 'APPROVED'))
    field_map = version
    if field_world(world_id) is not None and version is not None:
        pair = registered_yards(db, org_id, field_world(world_id))
        if pair is not None and pair[1].id == version.id:
            field_map = pair[0]
    return floor, version, field_map


def sim_objects(db, org_id, world_id, spawn_floor_id):
    """23 시뮬 물체: 시작 층 승인 판(현장 짝이면 현장 판)의 features.objects 를 그 층 바닥 높이로 (C.SimPlacedObject). 없으면 None."""
    floor, _, field_map = start_map(db, org_id, world_id, spawn_floor_id)
    items = ((field_map.features or {}).get('objects') or []) if field_map is not None else []
    if not items:
        return None
    z = float(floor.floor_z or 0.0)
    return [C.SimPlacedObject.model_validate({**item, 'z': z}).model_dump(mode='json') for item in items]


def start_pose(db, org_id, world_id, spawn_floor_id, point, files_root, fail):
    """SimStartPoint -> [x, y, yaw] on the approved map of the floor the body starts on (map frame = sim world
    frame for imported GT floors). Unknown id, outside the map, NO_GO zone or a not-free cell is refused, never moved."""
    floor, version, field_map = start_map(db, org_id, world_id, spawn_floor_id)
    upload = None if version is None else db.get(Upload, version.upload_id)
    try:
        meta = upload.metadata_json if upload is not None and upload.org_id == org_id else None
        width, height, pixels = gray_pixels((Path(files_root) / version.image_path).read_bytes())
        negate, free_thresh = meta['negate'], meta['free_thresh']
        if (width, height) != (version.width, version.height):
            raise ValueError('stored image differs from its version')
    except (AttributeError, OSError, ValueError, KeyError, TypeError):
        fail(409, 'SIM_START_MAP_MISSING', '시작 자리를 확인할 승인 지도가 없습니다. 그 층 지도를 먼저 승인하세요.')
    features = bounded_features(field_map, fail)
    if point.waypoint_id is not None:
        found = next((w for w in features['waypoints'] if w['id'] == point.waypoint_id), None)
        if found is None:
            fail(422, 'SIM_START_POINT_UNKNOWN', '그 층 승인 지도에 없는 지점입니다.')
        x, y, yaw = float(found['x']), float(found['y']), float(found['yaw'])
    else:
        x, y, yaw = point.x, point.y, point.yaw or 0.0
    origin = (version.origin_x, version.origin_y, version.origin_yaw)
    size = (version.width * version.resolution, version.height * version.resolution)
    if not within_map(x, y, origin, *size):
        fail(422, 'SIM_START_OUT_OF_BOUNDS', '시작 자리가 지도 밖입니다.')
    # Same frame rotation as within_map; the far edge belongs to the last cell.
    cosine, sine = math.cos(origin[2]), math.sin(origin[2])
    px, py = cosine * (x - origin[0]) + sine * (y - origin[1]), -sine * (x - origin[0]) + cosine * (y - origin[1])
    col = min(max(math.floor(px / version.resolution), 0), width - 1)
    row = min(max(math.floor(py / version.resolution), 0), height - 1)
    if (not cell_free(pixels, width, height, col, row, negate, free_thresh)
            or any(z['type'] == 'NO_GO' and inside_polygon(x, y, z['polygon']) for z in features['zones'])):
        fail(422, 'SIM_START_BLOCKED', '시작 자리가 막힌 칸이거나 진입 금지 구역입니다.')
    return [x, y, yaw]


def simulator_world(world_id, spawn_floor_id):
    """True when the simulator's own start check can see this world: the repository catalogue
    (simmgr/worlds/worlds.json, read by mujoco_launcher.spawn_arg) has its floor map."""
    key = world_id + '/' + spawn_floor_id if spawn_floor_id else world_id
    try:
        entries = sim_maps.catalogue_entries()
        return key in entries or any(e.get('world_id') == key for _, e in entries.values())
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


TERRAIN_MAX_BYTES = 65536  # simmgr mujoco_launcher.TERRAIN_MAX_BYTES


def write_terrain_world(folder, spec, fail):
    """Stored terrain spec -> simmgr world id terrain-<sha256[:32]> of its canonical JSON, written once to
    FH_SIM_TERRAIN_DIR/<id>.json (temporary file + rename). simmgr re-checks the bytes and runs validateTerrain."""
    if not folder:
        fail(503, 'SIM_TERRAIN_DISABLED', '시뮬 서버에 만든 지형 폴더가 설정되지 않았습니다.')
    try:
        spec = C.TerrainSpec.model_validate(spec)
    except ValueError:
        fail(422, 'INVALID_TERRAIN', '저장된 지형이 지금 형식 검사를 넘지 못합니다. 지형을 고쳐 다시 저장해 주세요.')
    data = json.dumps(spec.model_dump(mode='json', by_alias=True), ensure_ascii=False, sort_keys=True,
                      separators=(',', ':'), allow_nan=False).encode()
    if len(data) > TERRAIN_MAX_BYTES:
        fail(422, 'INVALID_TERRAIN', '지형이 너무 큽니다.')
    world_id = 'terrain-' + hashlib.sha256(data).hexdigest()[:32]
    target = Path(folder) / (world_id + '.json')
    try:
        if not (target.is_file() and not target.is_symlink() and target.read_bytes() == data):
            target.parent.mkdir(parents=True, exist_ok=True)
            temporary = target.with_name(f'.{world_id}.{uuid4().hex}.tmp')
            try:
                with temporary.open('xb') as out:
                    out.write(data)
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
    except OSError:
        fail(503, 'FILE_STORAGE_ERROR', '시뮬 지형 파일을 저장할 수 없습니다.')
    return world_id


def started_at(db, org_id, robot_id, generation):
    """The start point this generation was requested with ([x, y, yaw]), or None for the world default."""
    data = db.scalar(select(Event.data).where(Event.org_id == org_id, Event.code == 'SIM_ROBOT_REQUESTED',
        Event.data['robot_id'].astext == robot_id, Event.data['generation'].astext == str(generation))
        .order_by(Event.id.desc()).limit(1))
    return None if data is None else data.get('start')


def parse_robot_list(payload):
    """Use one contract boundary for lifecycle listings and observer bindings."""
    return C.SimRobotList.model_validate(payload)


def install(app, DB, Identity, fail, authorize, event, issuer, settings, lock_organization):
    app.state.simmgr = Relay(settings.simmgr_url, settings.simmgr_auth_file) if settings.simmgr_url else None

    def call(method, path, body=None, on_error=None, on_rejection=None):
        relay = app.state.simmgr
        if relay is None:
            if on_error is not None:
                on_error('SIM_DISABLED')
            fail(503, 'SIM_DISABLED', '시뮬 관리자가 연결되지 않았습니다.', {'reason': 'manager_unreachable'})
        try:
            return relay.request(method, path, body)
        except RelayError as error:
            if on_rejection is not None:
                on_rejection(error)
            if on_error is not None:
                on_error(error.code)
            fail(error.status, error.code, '시뮬 요청을 처리하지 못했습니다.', error.detail)

    @app.get('/api/v1/simulation/worlds', response_model=C.SimCatalog)
    def worlds(auth: Identity, db: DB):
        user = auth[0]
        authorize(user, 'O')
        catalogue = C.SimCatalog.model_validate(call('GET', '/v1/worlds?' + urlencode({'org_id': str(user.org_id)})))
        buildings = list(db.scalars(select(Building).where(Building.org_id == user.org_id, Building.sim_world_id.is_not(None))))
        hidden_worlds = set()
        for building in buildings:
            if building.archived_at is not None or db.scalar(select(Floor.id).where(
                    Floor.org_id == user.org_id, Floor.building_id == building.id,
                    Floor.archived_at.is_not(None)).limit(1)):
                hidden_worlds.add(building.sim_world_id)
        catalogue.worlds = [w for w in catalogue.worlds if w.id.split('/')[0] not in hidden_worlds]
        # 보관한 시뮬 칸은 되살릴 때까지 시작 목록에서 뺀다. 폰은 첫 칸부터 고른다 (Codex f3b7e8c4 P2).
        rows = list(db.scalars(select(Robot).where(Robot.id.in_(catalogue.slots))))
        archived = {row.id for row in rows if row.org_id == user.org_id and row.simulation and row.archived_at is not None}
        catalogue.slots = [slot for slot in catalogue.slots if slot not in archived]
        unavailable = {row.id for row in rows if row.org_id != user.org_id or not row.simulation
                       or row.sim_state != 'IDLE' or row.owner_user_id is not None}
        catalogue.available_slots = [slot for slot in catalogue.slots if slot not in unavailable and str(slot) in issuer.keys]
        catalogue.dynamic_slots = catalogue.dynamic_slots and issuer.sim_key is not None
        for world in catalogue.worlds:
            if field_world(world.id) is not None:
                pair = registered_yards(db, user.org_id, field_world(world.id))
                if pair is not None:
                    field = pair[0]
                    floor = db.get(Floor, field.floor_id)
                    world.map_id = floor.building_id
                    world.floors = [C.SimWorldFloor(floor_id=floor.id, name=floor.name, floor_z=float(floor.floor_z or 0.0),
                        map_version_id=field.id, ros_floor_id='f1')]
                    continue
            for building in buildings:
                floors = list(db.scalars(select(Floor).where(Floor.org_id == user.org_id,
                    Floor.building_id == building.id, Floor.archived_at.is_(None), Floor.sim_floor_id.is_not(None)).order_by(Floor.level, Floor.id)))
                if world.id != building.sim_world_id and world.id not in {building.sim_world_id + '/' + f.sim_floor_id for f in floors}:
                    continue
                world.map_id = building.id
                world.floors = [C.SimWorldFloor(floor_id=f.id, name=f.name, floor_z=f.floor_z,
                    map_version_id=f.approved_version_id, ros_floor_id=f.sim_floor_id) for f in floors if f.approved_version_id is not None]
        return catalogue

    @app.get('/api/v1/simulation/robots', response_model=C.SimRobotList)
    def robots(auth: Identity, db: DB):
        user = auth[0]
        authorize(user, 'O')
        db.commit()
        # A missing/unreachable manager must not hide durable owned slots. This
        # is only a cleanup target list, never proof that a runtime has stopped.
        try:
            if app.state.simmgr is None:
                raise RelayError('SIM_DISABLED')
            result = parse_robot_list(app.state.simmgr.request(
                'GET', '/v1/robots?' + urlencode({'org_id': str(user.org_id)})))
        except RelayError as error:
            result = C.SimRobotList(items=[], manager_error=(
                'SIM_DISABLED' if error.code == 'SIM_DISABLED' else 'SIM_UNAVAILABLE'))
        except (ValueError, TypeError):
            result = C.SimRobotList(items=[], manager_error='SIM_UNAVAILABLE')
        reconcile_expired(db, user.org_id, result)
        rows = list(db.scalars(select(Robot).where(Robot.org_id == user.org_id,
            Robot.simulation.is_(True), Robot.archived_at.is_(None))))
        allowed = {row.id: row for row in rows if user.role == 'ORG_ADMIN' or row.owner_user_id == user.id}
        items = [r for r in result.items if r.robot_id in allowed
                 and allowed[r.robot_id].sim_state != 'IDLE'
                 and allowed[r.robot_id].sim_generation == r.generation
                 and allowed[r.robot_id].owner_user_id == r.owner_id]
        present = {r.robot_id for r in items}
        completed = [r for r in result.expired if r.owner_id == user.id
                     and any(row.id == r.robot_id and row.sim_state == 'IDLE'
                             and row.sim_generation == r.generation for row in rows)]
        return C.SimRobotList(items=items, expired=completed, manager_error=result.manager_error, cleanup=[C.SimCleanupSlot(robot_id=row.id,
            owner_id=row.owner_user_id, generation=row.sim_generation,
            can_recover=row.sim_manager_instance_id is not None)
            for row in allowed.values() if row.id not in present and row.sim_state != 'IDLE'
            and row.owner_user_id is not None])

    @app.post('/api/v1/simulation/robots', response_model=C.SimRobot, status_code=201)
    def add(body: C.SimStartRequest, auth: Identity, db: DB, response: Response):
        return start(body, auth[0], db, response)

    @app.post('/api/v1/terrains/{terrain_id}/simulate', response_model=C.SimRobot, status_code=201)
    def simulate_terrain(terrain_id: str, auth: Identity, db: DB, response: Response,
                         body: C.TerrainSimStart | None = None):
        """Saved terrain -> one simulation robot (simmgr MuJoCo world terrain-<sha256 32>, write_terrain_world), then the ordinary start path."""
        user = auth[0]
        authorize(user, 'O')
        body = body or C.TerrainSimStart()
        row = db.scalar(select(Terrain).where(Terrain.org_id == user.org_id, Terrain.id == terrain_id))
        if row is None:
            fail(404, 'NOT_FOUND', '지형을 찾을 수 없습니다.')
        if row.archived_at is not None:
            fail(409, 'RESOURCE_ARCHIVED', '휴지통의 지형을 먼저 되돌려 주세요.')
        world_id = write_terrain_world(settings.sim_terrain_dir, row.spec, fail)
        return start(C.SimStartRequest(world_id=world_id, robot_id=body.robot_id, name=body.name,
                                       auto_name=body.auto_name), user, db, response)

    def start(body, user, db, response, *, expected_generation=None):
        authorize(user, 'O')
        name = None if body.name is None else body.name.strip()
        if name == '':
            fail(400, 'VALIDATION', '로봇 이름을 입력하세요.')
        # Identity takes the organization write lock. Release it before any relay IO.
        db.commit()
        catalogue = C.SimCatalog.model_validate(call('GET', '/v1/worlds?' + urlencode({'org_id': str(user.org_id)})))
        lock_organization(db, user.org_id)
        dynamic = catalogue.dynamic_slots and issuer.sim_key is not None
        robot_id = body.robot_id
        rehearsal = bool(getattr(body, 'rehearsal', False))
        if rehearsal:
            # 예행 로봇은 늘 새 몸(동적 슬롯) · 한 사람에 하나 · 같은 몸 다시 알림(robot_id)은 아래 「이미 떠 있음」 길에서 신호만 갱신
            if not dynamic:
                fail(409, 'SIM_REHEARSAL_UNSUPPORTED', '이 시뮬 관리자는 예행 로봇을 띄울 수 없습니다. 시뮬 로봇을 띄워 쓰세요.')
            if robot_id is None:
                busy = db.scalar(select(Robot.id).where(Robot.org_id == user.org_id, Robot.owner_user_id == user.id,
                    Robot.simulation.is_(True), Robot.archived_at.is_(None), Robot.sim_rehearsal_at.is_not(None),
                    Robot.sim_state != 'IDLE').limit(1))
                if busy is not None:
                    fail(409, 'SIM_REHEARSAL_BUSY', '이미 띄운 예행 로봇이 있습니다. 그 로봇을 쓰거나 내린 뒤 다시 띄우세요.',
                         {'robot_id': str(busy)})
        if robot_id is None:
            if not dynamic:
                fail(400, 'VALIDATION', '이 시뮬 관리자에는 로봇 슬롯을 지정해야 합니다.')
            running = db.scalar(select(func.count()).select_from(Robot).where(
                Robot.org_id == user.org_id, Robot.simulation.is_(True), Robot.archived_at.is_(None),
                Robot.sim_state.in_(('ACTIVE', 'STARTING', 'STOPPING'))))
            if running >= catalogue.max_robots:
                fail(409, 'SIM_ROBOT_LIMIT', '동시에 실행할 수 있는 시뮬 로봇 수에 도달했습니다.'
                     + (' 예행 로봇도 시뮬 한 대 자리를 씁니다. 다른 시뮬이 끝나면 다시 띄우세요.' if rehearsal else ''))
            robot_id = uuid4()
        rid = str(robot_id)
        row = db.get(Robot, robot_id, populate_existing=expected_generation is not None)
        if expected_generation is not None and (row is None or row.owner_user_id != user.id
                or row.sim_generation != expected_generation or row.sim_state != 'ACTIVE'
                or row.disconnected_at is not None):
            return None  # The user changed this robot while startup was checking it.
        if row is not None and (row.org_id != user.org_id or not row.simulation or row.archived_at):
            fail(404, 'NOT_FOUND', '시뮬 로봇을 찾을 수 없습니다.')
        # 예행 몸은 예행으로만 · 보통 몸은 예행으로 쓰지 않음(목록에 숨겨지거나 남은 몸이 예행으로 바뀌지 않게)
        if row is not None and (row.sim_rehearsal_at is not None) != rehearsal:
            fail(404, 'NOT_FOUND', '시뮬 로봇을 찾을 수 없습니다.')
        dynamic_robot = dynamic and robot_id.version == 4 and (body.robot_id is None or row is not None)
        if robot_id not in catalogue.slots and not dynamic_robot:
            if rid not in issuer.keys:
                fail(503, 'PASS_KEY_MISSING', '시뮬 로봇 출입증 키가 없습니다.')
            fail(404, 'NOT_FOUND', '시뮬 로봇을 찾을 수 없습니다.')
        if issuer.key_for(robot_id, sim_org=user.org_id if dynamic_robot else None) is None:
            fail(503, 'PASS_KEY_MISSING', '시뮬 로봇 출입증 키가 없습니다.')
        world_key = body.world_id.split('/')[0]
        resumed = False  # same owner re-attaches after a manager restart: owner/demo stay
        if row is not None and row.owner_user_id is not None:
            if row.sim_state == 'STARTING':
                fail(409, 'SIM_SLOT_BUSY', '시뮬 슬롯의 시작 상태를 확인·정리 중입니다. 계속되면 관리자 확인이 필요합니다.',
                     {'reason': 'slot_busy'})
            if row.owner_user_id != user.id:
                fail(409, 'SIM_SLOT_BUSY', '이 시뮬 슬롯은 다른 사람이 사용 중입니다.', {'reason': 'slot_busy'})
            authorize(user, 'O_OWN', row)
            if row.sim_state != 'ACTIVE':
                fail(409, 'SIM_SLOT_BUSY', '시뮬 슬롯의 전환이 끝나지 않았습니다.', {'reason': 'slot_busy'})
            generation = row.sim_generation
            db.commit()
            current = C.SimRobotList.model_validate(call('GET', '/v1/robots?' + urlencode({'org_id': str(user.org_id)})))
            found = next((r for r in current.items if r.robot_id == robot_id), None)
            previous_manager = row.sim_manager_instance_id
            if (found is None and current.manager_error is None and row.sim_world_id == world_key
                    and previous_manager is not None and catalogue.manager_instance_id is not None
                    and catalogue.manager_instance_id != previous_manager):
                # Restart re-attach (not the user DELETE path): a DIFFERENT manager
                # must fence this generation with the same absence receipt DELETE
                # recovery requires. Any doubt keeps the slot exactly as it was.
                db.commit()
                nonce = uuid4()
                try:
                    receipt = C.SimRemoval.model_validate(app.state.simmgr.request('DELETE', '/v1/robots/' + rid,
                        {'generation': generation, 'request_nonce': str(nonce)}))
                    proven = (receipt.robot_id == robot_id and receipt.generation == generation
                              and receipt.request_nonce == nonce and receipt.absent and receipt.startup_clean
                              and receipt.manager_instance_id == catalogue.manager_instance_id)
                except (RelayError, ValueError, TypeError):
                    proven = False
                lock_organization(db, user.org_id)
                db.refresh(row)
                if (not proven or row.sim_generation != generation or row.sim_state != 'ACTIVE'
                        or row.owner_user_id != user.id or row.sim_manager_instance_id != previous_manager
                        or (expected_generation is not None and row.disconnected_at is not None)):
                    fail(409, 'SIM_SLOT_BUSY', '이 시뮬 슬롯은 사용 중입니다.', {'reason': 'slot_busy'})
                phone_pass.revoke(db, row.org_id, robot_id=row.id, clock=issuer.clock)  # old generation passes
                event(db, user.org_id, 'SIM_ROBOT_RESUMED', user.id, {'robot_id': rid,
                      'previous_generation': generation, 'previous_manager_instance_id': str(previous_manager),
                      'manager_instance_id': str(catalogue.manager_instance_id)}, category='LINK')
                resumed = True
            else:
                lock_organization(db, user.org_id)
                db.refresh(row)
                if (row.sim_generation != generation or row.sim_state != 'ACTIVE' or found is None
                        or found.generation != generation or found.world_id != body.world_id or found.owner_id != user.id
                        or found.spawn_floor_id != body.spawn_floor_id):
                    fail(409, 'SIM_SLOT_BUSY', '이 시뮬 슬롯은 사용 중입니다.', {'reason': 'slot_busy'})
                # Same owner re-request of the running body: the same (or omitted) name/start is the old
                # idempotent answer; a different one is never silently dropped.
                if ((name is not None and name != row.name) or (body.start is not None and start_pose(
                        db, user.org_id, body.world_id, body.spawn_floor_id, body.start, settings.files_root, fail)
                        != started_at(db, user.org_id, rid, generation))):
                    fail(409, 'SIM_SLOT_ALREADY_RUNNING', '이 시뮬 로봇은 이미 떠 있습니다. 이름 · 시작 자리를 바꾸려면 내린 뒤 다시 띄우세요.',
                         {'reason': 'slot_busy'})
                if rehearsal:
                    row.sim_rehearsal_at = now()   # 시뮬 보기 화면의 알림: 이 시각부터 REHEARSAL_TTL 동안 지우지 않음
                    db.commit()
                return found
        building = db.scalar(select(Building).where(Building.org_id == user.org_id,
            Building.sim_world_id == world_key))
        if building is not None and (building.archived_at is not None or db.scalar(select(Floor.id).where(
                Floor.org_id == user.org_id, Floor.building_id == building.id,
                Floor.archived_at.is_not(None)).limit(1))):
            fail(409, 'RESOURCE_ARCHIVED', '삭제된 층이 포함된 시뮬 지도는 새로 시작할 수 없습니다.')
        # Name and start point are checked under the organization lock, before the slot or manager changes.
        if rehearsal and not resumed:
            name = '예행 ' + rid[:8]   # 목록에 안 보이는 몸 · 조직 이름 칸과 겹치지 않게 몸 id 로
        if body.auto_name and not resumed:
            names = db.scalars(select(Robot.name).where(Robot.org_id == user.org_id, Robot.name.like('K-%')))
            numbers = (int(match[1]) for existing in names if (match := re.fullmatch(r'K-([0-9]+)', existing)))
            name = f'K-{max(numbers, default=0) + 1:02d}'
        if name is not None and db.scalar(select(Robot.id).where(Robot.org_id == user.org_id,
                Robot.archived_at.is_(None), Robot.name == name, Robot.id != robot_id).limit(1)):
            fail(409, 'ROBOT_NAME_TAKEN', '같은 이름의 로봇이 있습니다. 다른 이름을 쓰세요.')
        if body.start is not None and not simulator_world(body.world_id, body.spawn_floor_id):
            fail(409, 'SIM_SPAWN_UNSUPPORTED', '이 시뮬 월드는 시작 자리를 고를 수 없습니다. 시작 자리 없이 띄우세요.')
        spawn = None if body.start is None else start_pose(db, user.org_id, body.world_id, body.spawn_floor_id,
                                                           body.start, settings.files_root, fail)
        bindings = []
        if (body.world_id in ('v5_building', 'plant_a', 'warehouse/f1', 'factory_site/f1')
                or body.world_id.split('/')[0] in C.SIM_WORLD_ENVS or body.world_id.split('/')[0] in C.SIM_SITE_WORLDS):
            try:
                bindings = [b.model_dump(mode='json') for b in approved_bindings(
                    db, user.org_id, body.world_id.split('/')[0])]
            except (ValueError, KeyError, TypeError):
                fail(409, 'SIM_MAP_BINDING_INVALID', '양 층 승인 지도 등록을 확인하세요.')
        if resumed and spawn is None:
            spawn = started_at(db, user.org_id, rid, generation)
        vitals = last_vitals(db, user.org_id, robot_id)
        objects = sim_objects(db, user.org_id, body.world_id, body.spawn_floor_id)
        raw = token()
        new_dynamic_robot = body.robot_id is None
        resume_values = ((row.sim_generation, row.sim_manager_instance_id, row.agent_token_hash)
                         if resumed else None)
        if row is None:
            row = Robot(id=robot_id, org_id=user.org_id, name='시뮬 ' + rid[:8], model='unitree_go2',
                simulation=True, sim_generation=0, agent_token_hash=digest(raw))
            db.add(row)
        previous_name = row.name
        if name is not None:
            row.name = name
        row.owner_user_id = user.id
        if not resumed and ('demo' in body.model_fields_set or row.demo is None):
            # contract: an owned slot keeps its demo flag. 요청이 demo 를 말하지 않으면 로봇의 앞 값을 지킨다 (12/06 8830:
            # 만료 뒤 다시 켠 K-03 · K-05 가 demo=false 가 되어 약한 관절 열 경고가 격리되고 실행 기록이 막혔다)
            row.demo = body.demo
            if rehearsal:
                row.sim_rehearsal_at = now()
            # 새 몸은 옛 몸의 「연결 끊기」 를 물려받지 않는다. 같은 몸 재개는 그대로 둔다 (Codex f3b7e8c4 P2).
            row.disconnected_at = None
        row.sim_generation += 1
        row.sim_world_id = body.world_id.split('/')[0]
        row.sim_state = 'STARTING'
        row.sim_manager_instance_id = catalogue.manager_instance_id
        row.agent_token_hash = digest(raw)
        generation, demo = row.sim_generation, bool(row.demo)  # demo: 관리자 담당자당 상한에 세지 않음
        authorize(user, 'O_OWN', row)
        db.flush()
        event(db, user.org_id, 'SIM_ROBOT_REQUESTED', user.id, {'robot_id': rid,
              'world_id': body.world_id, 'generation': generation, 'simulation': True, 'demo': demo,
              **({'spawn_floor_id': body.spawn_floor_id} if body.spawn_floor_id is not None else {}),
              **({'start': spawn} if spawn is not None else {})}, category='LINK')
        db.commit()
        def start_rejected(error):
            if (error.status, error.code) not in START_REJECTIONS and not start_not_created(error):
                return
            lock_organization(db, user.org_id)
            db.refresh(row)
            if row.sim_generation == generation and row.sim_state == 'STARTING':
                phone_pass.revoke(db, user.org_id, robot_id=row.id, clock=issuer.clock)
                if resume_values is not None:
                    row.sim_state = 'ACTIVE'
                    row.sim_generation, row.sim_manager_instance_id, row.agent_token_hash = resume_values
                else:
                    row.sim_state = 'IDLE'
                    row.owner_user_id = None
                    row.demo = False
                    row.agent_token_hash = digest(token())
                    if new_dynamic_robot:
                        row.archived_at = now()
                event(db, user.org_id, 'SIM_ROBOT_START_REJECTED', user.id,
                      {'robot_id': rid, 'generation': generation, 'reason': error.code}, category='LINK')
                db.commit()
        try:
            start_error = None
            try:
                result = app.state.simmgr.request('POST', '/v1/robots', dict(world_id=body.world_id,
                    robot_id=rid, owner_id=str(user.id), org_id=str(user.org_id), agent_token=raw, generation=generation,
                    spawn_floor_id=body.spawn_floor_id, map_bindings=bindings, **({'demo': True} if demo else {}),
                    **({'rehearsal': True} if rehearsal else {}),   # 관리자 담당자당 상한에 세지 않음 · 동시 실행 수에는 셈
                    # an older simmgr forbids these keys: only sent when present
                    **({'vitals': vitals} if vitals is not None else {}),
                    **({'objects': objects} if objects else {}),
                    **({'start': dict(x=spawn[0], y=spawn[1], yaw=spawn[2])} if spawn is not None else {})))
            except RelayError as error:
                if (error.status, error.code) in START_REJECTIONS or start_not_created(error):
                    start_rejected(error)
                    fail(error.status, error.code, '시뮬 요청을 처리하지 못했습니다.', error.detail)
                start_error = error
            # Even an uncertain first delivery can cross a manager restart.
            lock_organization(db, user.org_id)
            db.refresh(row)
            not_created = start_error is not None and (start_error.status, start_error.code) == (409, 'SIM_GENERATION_STALE')
            if row.sim_generation != generation or row.sim_state != 'STARTING' or not_created:
                # Release the organization write lock before the single best-effort
                # compensating RPC. Never mutate a successor's credentials/ownership.
                db.commit()
                compensation = 'NOT_CREATED' if not_created else 'REMOVED_OR_ABSENT'
                if not not_created:
                    try:
                        app.state.simmgr.request('DELETE', '/v1/robots/' + rid,
                            {'generation': generation, 'request_nonce': str(uuid4())})
                    except RelayError as error:
                        compensation = error.code
                event(db, user.org_id, 'SIM_ROBOT_START_STALE', user.id,
                      {'robot_id': rid, 'generation': generation, 'compensation': compensation}, category='LINK')
                db.commit()
                if start_error is not None:
                    fail(start_error.status, start_error.code, '시뮬 요청을 처리하지 못했습니다.', start_error.detail)
                fail(409, 'SIM_GENERATION_MISMATCH', '시뮬 슬롯의 세대가 바뀌었습니다.')
            if start_error is not None:
                fail(start_error.status, start_error.code, '시뮬 요청을 처리하지 못했습니다.', start_error.detail)
            try:
                result = C.SimRobot.model_validate(result)
            except (ValueError, TypeError):
                fail(503, 'SIM_IDENTITY_MISMATCH', '시뮬 연결 정보를 확인하지 못했습니다.')
            if (result.robot_id != row.id or result.owner_id != user.id or result.world_id != body.world_id
                    or result.generation != generation or result.spawn_floor_id != body.spawn_floor_id):
                fail(503, 'SIM_IDENTITY_MISMATCH', '시뮬 연결 정보를 확인하지 못했습니다.')
            row.sim_state = 'ACTIVE'
            event(db, user.org_id, 'SIM_ROBOT_REGISTERED', user.id, {'robot_id': rid, 'world_id': body.world_id,
                  'generation': generation, 'launcher': result.launcher, 'simulation': True}, category='LINK')
            response.headers['Cache-Control'] = 'no-store'
            return result
        except BaseException:
            # Any failure after the rename (refusal, timeout, mismatch) gives the slot its old name back,
            # unless a later generation owns the row now. The original error still propagates.
            if name is not None and name != previous_name:
                with suppress(Exception):
                    db.rollback()
                    lock_organization(db, user.org_id)
                    db.refresh(row)
                    if row.sim_generation == generation and row.name == name:
                        row.name = previous_name
                    db.commit()
            raise

    @app.delete('/api/v1/simulation/robots/{robot_id}', status_code=204)
    def remove(robot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        row = db.get(Robot, robot_id)
        if row is None or row.org_id != user.org_id or not row.simulation or row.archived_at:
            fail(404, 'NOT_FOUND', '시뮬 로봇을 찾을 수 없습니다.')
        authorize(user, 'O_OWN', row)
        return remove_slot(row, user.id, db)

    def remove_slot(row, actor_id, db, *, expired=False):
        # Shared normal DELETE proof and final organization/generation sweep.
        # Deadline retries already have a committed STOPPING transition.
        robot_id, org_id = row.id, row.org_id
        generation = row.sim_generation
        manager_instance_id = row.sim_manager_instance_id
        if row.sim_state == 'IDLE':
            return Response(status_code=204)
        retrying_expiration = expired and row.sim_state == 'STOPPING'
        row.sim_state = 'STOPPING'
        phone_pass.revoke(db, org_id, robot_id=robot_id, clock=issuer.clock)
        db.commit()  # revocations survive a failed/uncertain manager response
        def removal_failed(code):
            event(db, org_id, 'SIM_ROBOT_REMOVE_FAILED', actor_id,
                  {'robot_id': str(robot_id), 'reason': code}, category='LINK')
            db.commit()
        removal_error = None
        request_nonce = uuid4()
        try:
            if app.state.simmgr is None:
                raise RelayError('SIM_DISABLED', detail={'reason': 'manager_unreachable'})
            result = C.SimRemoval.model_validate(app.state.simmgr.request('DELETE', '/v1/robots/' + str(robot_id),
                {'generation': generation, 'request_nonce': str(request_nonce)}))
            # Every receipt, including normal cleanup, belongs to this DELETE.
            if (result.robot_id != robot_id or result.generation != generation
                    or result.request_nonce != request_nonce):
                raise RelayError('SIM_RECOVERY_UNPROVEN')
            # A: recovery after lost memory requires a DIFFERENT manager UUID.
            # Same-instance absence is only the existing serialized cancellation
            # receipt: Manager.remove fences late POST before replying (#51).
            recovered_absent = (result.absent and manager_instance_id is not None
                                and result.manager_instance_id != manager_instance_id
                                and result.startup_clean)
            same_instance_cancel = (result.absent and result.manager_instance_id == manager_instance_id
                                    and (result.startup_clean or (expired and result.deadline_clean)))
            if result.absent and not (recovered_absent or same_instance_cancel):
                raise RelayError('SIM_RECOVERY_UNPROVEN')
        except RelayError as error:
            removal_error = error
        except (ValueError, TypeError):
            removal_error = RelayError('SIM_RECOVERY_UNPROVEN')
        # A pass could be issued while the manager was stopping. Serialize the
        # final sweep and slot release with the existing organization write lock.
        lock_organization(db, org_id)
        db.refresh(row)
        if removal_error is not None:
            if not retrying_expiration:
                removal_failed(removal_error.code)
            fail(removal_error.status, removal_error.code, '시뮬 요청을 처리하지 못했습니다.', removal_error.detail)
        if row.sim_generation != generation or row.sim_state != 'STOPPING':
            event(db, org_id, 'SIM_ROBOT_REMOVE_STALE', actor_id,
                  {'robot_id': str(robot_id), 'generation': generation}, category='LINK')
            db.commit()
            fail(409, 'SIM_GENERATION_MISMATCH', '시뮬 슬롯의 세대가 바뀌었습니다.')
        phone_pass.revoke(db, org_id, robot_id=robot_id, clock=issuer.clock)
        row.sim_state = 'IDLE'
        row.owner_user_id = None
        if not expired:
            # 시간 만료 (FH_SIM_RUNTIME_SECONDS) 는 사람이 놓은 것이 아니라 demo 를 지킨다. 12/05 20:03 8830 만료가 시뮬 14 대의
            # demo 를 false 로 내려 다시 켠 뒤 K-03 · K-05 열 경고가 격리됐다 (K03-STORM-0440)
            row.demo = False
        row.disconnected_at = None  # 세대를 놓으면 끊기 표시도 놓는다
        row.agent_token_hash = digest(token())
        # Keep identity, provenance and pass/revocation history; no archive/reuse shortcut.
        # 예외: 임시 예행 몸은 다시 쓰지 않고 보관해 목록 · 다음 시작 셈에서 사라지게 한다 (팀장 12/03 17:27).
        if row.sim_rehearsal_at is not None:
            row.archived_at = now()
        event(db, org_id, 'SIM_ROBOT_REMOVED', actor_id, {'robot_id': str(robot_id),
              'generation': generation, 'manager_instance_id': str(result.manager_instance_id),
              'recovered_absent': recovered_absent, 'reason': 'time_limit' if expired else 'requested'}, category='LINK')
        return Response(status_code=204)

    # 로봇 설정 「삭제 (보관)」 이 시뮬 · 데모 몸을 같은 증명 길로 먼저 내린다 (api.delete_robot, 11/29).
    app.state.sim_remove_slot = remove_slot

    def reconcile_starting(db, org_id, result):
        # A missing list entry alone is NEVER evidence. In particular, do not
        # cancel an in-flight start in the same manager. Only a different
        # manager plus the existing serialized absence/cancellation receipt
        # can prove that an abandoned generation is safe to release.
        present = {item.robot_id for item in result.items}
        candidates = [(row.id, row.owner_user_id, row.sim_generation, row.sim_manager_instance_id)
            for row in db.scalars(select(Robot).where(Robot.org_id == org_id,
                Robot.simulation.is_(True), Robot.archived_at.is_(None), Robot.sim_state == 'STARTING'))
            if row.id not in present and row.owner_user_id is not None and row.sim_manager_instance_id is not None]
        db.commit()
        if not candidates or result.manager_error is not None:
            return
        relay = app.state.simmgr
        catalogue = C.SimCatalog.model_validate(relay.request(
            'GET', '/v1/worlds?' + urlencode({'org_id': str(org_id)})))

        def matches(row, owner_id, generation, manager_id):
            return (row is not None and row.org_id == org_id and row.simulation and not row.archived_at
                    and row.sim_state == 'STARTING' and row.owner_user_id == owner_id
                    and row.sim_generation == generation and row.sim_manager_instance_id == manager_id)

        for robot_id, owner_id, generation, manager_id in candidates:
            if (catalogue.manager_instance_id is None or catalogue.manager_instance_id == manager_id
                    or (robot_id not in catalogue.slots and not (catalogue.dynamic_slots and robot_id.version == 4))):
                continue
            lock_organization(db, org_id)
            row = db.get(Robot, robot_id, populate_existing=True)
            current = matches(row, owner_id, generation, manager_id)
            db.commit()  # no organization lock or transaction during relay IO
            if not current:
                continue
            nonce = uuid4()
            try:
                receipt = C.SimRemoval.model_validate(relay.request('DELETE', '/v1/robots/' + str(robot_id),
                    {'generation': generation, 'request_nonce': str(nonce)}))
                if (receipt.robot_id != robot_id or receipt.generation != generation
                        or receipt.request_nonce != nonce or not receipt.absent or not receipt.startup_clean
                        or receipt.manager_instance_id != catalogue.manager_instance_id):
                    raise RelayError('SIM_RECOVERY_UNPROVEN')
            except (RelayError, ValueError, TypeError):
                # No state/owner/credential changes on uncertain cleanup. A
                # later sweep can retry with a fresh nonce, never a fresh POST.
                logging.getLogger(__name__).warning('simulation startup recovery unconfirmed')
                continue
            lock_organization(db, org_id)
            row = db.get(Robot, robot_id, populate_existing=True)
            if matches(row, owner_id, generation, manager_id):
                phone_pass.revoke(db, org_id, robot_id=robot_id, clock=issuer.clock)
                row.sim_state = 'IDLE'
                row.owner_user_id = None
                # 관리자 재시작으로 몸을 잃은 것은 사람이 놓은 것이 아니라 demo 를 지킨다 (시간 만료와 같음, K03-STORM-0440)
                row.disconnected_at = None
                row.agent_token_hash = digest(token())
                event(db, org_id, 'SIM_ROBOT_REMOVED', owner_id, {'robot_id': str(robot_id),
                      'generation': generation, 'manager_instance_id': str(receipt.manager_instance_id),
                      'recovered_absent': True, 'reason': 'startup_recovery'}, category='LINK')
            db.commit()

    def reconcile_expired(db, org_id, result=None):
        if app.state.simmgr is None:
            return
        # Only the background sweep retries a STOPPING slot after a lost or
        # invalid receipt. Both paths still require a matching manager completion.
        states = ('ACTIVE', 'STOPPING') if result is None else ('ACTIVE',)
        if result is None:
            result = C.SimRobotList.model_validate(app.state.simmgr.request(
                'GET', '/v1/robots?' + urlencode({'org_id': str(org_id)})))
        try:
            reconcile_starting(db, org_id, result)
        except (RelayError, ValueError, TypeError):
            db.rollback()
            logging.getLogger(__name__).warning('simulation startup recovery unavailable')
        for completed in result.expired:
            lock_organization(db, org_id)
            row = db.get(Robot, completed.robot_id, populate_existing=True)
            if (row is None or row.org_id != org_id or not row.simulation or row.archived_at
                    or row.sim_state not in states or row.sim_generation != completed.generation
                    or row.owner_user_id != completed.owner_id):
                db.commit()
                continue
            try:
                remove_slot(row, completed.owner_id, db, expired=True)
                db.commit()
            except Exception:
                # No receipt/invalid receipt leaves STOPPING/ownership intact.
                db.rollback()
                logging.getLogger(__name__).warning('simulation expiration release unconfirmed')

    def reap_rehearsal(db, org_id):
        """시뮬 보기 화면이 REHEARSAL_TTL 동안 알리지 않은 예행 몸을 보통 DELETE 증명 길로 내리고 보관한다."""
        stale = list(db.scalars(select(Robot.id).where(Robot.org_id == org_id, Robot.simulation.is_(True),
            Robot.archived_at.is_(None), Robot.sim_rehearsal_at < now() - REHEARSAL_TTL,
            Robot.sim_state.in_(('ACTIVE', 'STOPPING')))))
        db.commit()
        for robot_id in stale:
            lock_organization(db, org_id)
            row = db.get(Robot, robot_id, populate_existing=True)
            if (row is None or row.archived_at is not None or row.sim_rehearsal_at is None
                    or row.sim_rehearsal_at >= now() - REHEARSAL_TTL or row.sim_state not in ('ACTIVE', 'STOPPING')):
                db.commit()
                continue
            try:
                remove_slot(row, row.owner_user_id, db)
                db.commit()
            except Exception:
                db.rollback()   # 증명이 없으면 STOPPING · 담당 그대로 · 다음 바퀴에 다시
                logging.getLogger(__name__).warning('simulation rehearsal release unconfirmed')

    app.state.simulation_reap_rehearsal = reap_rehearsal

    def reconcile():
        from sqlalchemy.orm import Session
        with Session(app.state.engine, expire_on_commit=False) as db:
            orgs = list(db.scalars(select(Robot.org_id).where(
                Robot.simulation.is_(True), Robot.sim_state.in_(('ACTIVE', 'STARTING', 'STOPPING')),
                Robot.archived_at.is_(None)).distinct()))
            db.commit()  # no DB transaction/organization lock during GET IO
            for org_id in orgs:
                try:
                    reconcile_expired(db, org_id)
                except Exception:
                    db.rollback()
                    logging.getLogger(__name__).warning('simulation expiration check unavailable')
                try:
                    reap_rehearsal(db, org_id)
                except Exception:
                    db.rollback()
                    logging.getLogger(__name__).warning('simulation rehearsal check unavailable')

    def restore_active():
        from sqlalchemy.orm import Session
        if issuer.sim_key is None:
            return
        org_id = settings.org_id
        catalogue = C.SimCatalog.model_validate(call('GET', '/v1/worlds?' + urlencode({'org_id': str(org_id)})))
        if not catalogue.dynamic_slots or catalogue.manager_instance_id is None:
            return
        with Session(app.state.engine, expire_on_commit=False) as db:
            pending = list(db.execute(select(Robot.id, Robot.owner_user_id).where(
                Robot.org_id == org_id, Robot.simulation.is_(True), Robot.sim_state == 'ACTIVE',
                Robot.archived_at.is_(None), Robot.disconnected_at.is_(None), Robot.sim_rehearsal_at.is_(None),   # 예행 몸은 다시 붙이지 않음 · 아래 reap 가 지움
                Robot.sim_manager_instance_id != catalogue.manager_instance_id).order_by(Robot.created_at, Robot.id)))
            db.commit()
            for robot_id, owner_id in pending:
                try:
                    robot = db.get(Robot, robot_id, populate_existing=True)
                    owner = db.get(User, owner_id) if owner_id is not None else None
                    if (robot is None or robot.sim_state != 'ACTIVE' or robot.owner_user_id != owner_id
                            or robot.disconnected_at is not None or owner is None or owner.locked
                            or owner.archived_at is not None):
                        continue
                    requested = db.scalar(select(Event.data).where(Event.org_id == org_id,
                        Event.code == 'SIM_ROBOT_REQUESTED', Event.data['robot_id'].astext == str(robot.id),
                        Event.data['generation'].astext == str(robot.sim_generation)).order_by(Event.id.desc()).limit(1))
                    world_id = (requested or {}).get('world_id')
                    if not world_id:
                        continue
                    spawn_floor_id = None
                    if len(C.SIM_WORLD_FLOORS.get(world_id, ())) > 1:
                        spawn_floor_id = (requested or {}).get('spawn_floor_id')
                        if spawn_floor_id is None:
                            continue
                    body = C.SimStartRequest(robot_id=robot.id, world_id=world_id, spawn_floor_id=spawn_floor_id)
                    start(body, owner, db, Response(), expected_generation=robot.sim_generation)
                    db.commit()
                except Exception as error:
                    logging.getLogger(__name__).warning('simulation startup reattach failed robot=%s code=%s',
                                                         robot_id, getattr(error, 'code', type(error).__name__))
                finally:
                    db.rollback()

    app.state.simulation_restore_active = restore_active
    app.state.simulation_reconcile = reconcile


async def watch(app):
    """Lifespan-owned reconciliation independent of phone/client presence."""
    restored = False
    while True:
        await asyncio.sleep(2)
        if app.state.simmgr is None:
            continue
        action = app.state.simulation_reconcile if restored else app.state.simulation_restore_active
        work = asyncio.create_task(asyncio.to_thread(action))
        try:
            await asyncio.shield(work)
            restored = True
        except asyncio.CancelledError:
            # Do not leave an in-flight DB/DELETE sweep behind at shutdown.
            await work
            raise
        except Exception:
            logging.getLogger(__name__).warning('simulation expiration check unavailable')
