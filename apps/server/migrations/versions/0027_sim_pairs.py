"""Repair simulation terrain/map pairs; archive unpaired places without deletion.

Every mutation records its previous value in events (SIM_PAIR_REPAIRED). Downgrade
keeps repaired data: use that journal and the trash restore API for selective undo.

Frozen at revision 0027 (S12, 11/29): only Core tables with the columns that exist at
0026/0027, and private copies of the helpers it used (terrain raster, PNG, identifier,
publish, usage guard, connector projection). It must not import the current ORM,
terrains, maps or sim_maps: those follow head, so a database still at 0026 failed here
once later revisions added columns (0042 sites.region). Behaviour is the same as the
ORM version it replaces; mapping_sessions (0030) never exists at this revision.
"""
import hashlib
import json
import math
import os
import shutil
import struct
import zlib
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

import sqlalchemy as sa
from alembic import op
from pydantic import ValidationError
from sqlalchemy import any_, delete, func, insert, or_, select, update
from sqlalchemy.dialects.postgresql import ARRAY, BYTEA, JSONB, UUID as PGUUID

from apps.contracts.models import TerrainSpec

revision = '0027'
down_revision = '0026'
branch_labels = None
depends_on = None

TIME = sa.DateTime(timezone=True)
organizations = sa.table('organizations', sa.column('id', PGUUID))
terrains = sa.table('terrains', sa.column('id', sa.Text), sa.column('org_id', PGUUID),
    sa.column('spec', JSONB), sa.column('version', sa.Integer), sa.column('archived_at', TIME))
sites = sa.table('sites', sa.column('id', PGUUID), sa.column('org_id', PGUUID), sa.column('name', sa.Text),
    sa.column('purpose', sa.Text), sa.column('archived_at', TIME))
buildings = sa.table('buildings', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('site_id', PGUUID), sa.column('name', sa.Text), sa.column('sim_world_id', sa.Text),
    sa.column('archived_at', TIME))
floors = sa.table('floors', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('building_id', PGUUID), sa.column('terrain_id', sa.Text), sa.column('name', sa.Text),
    sa.column('level', sa.Integer), sa.column('provenance', sa.Text), sa.column('floor_z', sa.Float),
    sa.column('approved_version_id', PGUUID), sa.column('archived_at', TIME))
map_versions = sa.table('map_versions', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('floor_id', PGUUID), sa.column('number', sa.Integer), sa.column('base_version_id', PGUUID),
    sa.column('upload_id', PGUUID), sa.column('status', sa.Text), sa.column('image_path', sa.Text),
    sa.column('image_sha256', BYTEA), sa.column('width', sa.Integer), sa.column('height', sa.Integer),
    sa.column('resolution', sa.Float), sa.column('origin_x', sa.Float), sa.column('origin_y', sa.Float),
    sa.column('origin_yaw', sa.Float), sa.column('features', JSONB), sa.column('reason', sa.Text),
    sa.column('source', sa.Text), sa.column('provenance', sa.Text), sa.column('created_by', PGUUID),
    sa.column('created_at', TIME))
uploads = sa.table('uploads', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('provenance', sa.Text), sa.column('image_path', sa.Text), sa.column('image_sha256', BYTEA),
    sa.column('png_sha256', BYTEA), sa.column('size_bytes', sa.Integer), sa.column('width', sa.Integer),
    sa.column('height', sa.Integer), sa.column('metadata_json', JSONB), sa.column('created_by', PGUUID),
    sa.column('created_at', TIME))
users = sa.table('users', sa.column('id', PGUUID), sa.column('org_id', PGUUID), sa.column('role', sa.Text))
events = sa.table('events', sa.column('org_id', PGUUID), sa.column('at', TIME), sa.column('category', sa.Text),
    sa.column('code', sa.Text), sa.column('severity', sa.Text), sa.column('message', sa.Text),
    sa.column('data', JSONB))
scenario_versions = sa.table('scenario_versions', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('scenario_id', PGUUID), sa.column('floor_ids', ARRAY(PGUUID)))
robots = sa.table('robots', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('archived_at', TIME), sa.column('last_floor_id', PGUUID), sa.column('simulation', sa.Boolean),
    sa.column('sim_state', sa.Text), sa.column('sim_world_id', sa.Text))
runs = sa.table('runs', sa.column('id', PGUUID), sa.column('org_id', PGUUID), sa.column('status', sa.Text),
    sa.column('scenario_version_id', PGUUID), sa.column('floor_id', PGUUID))
assignments = sa.table('assignments', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('status', sa.Text), sa.column('scenario_version_id', PGUUID))
floor_connectors = sa.table('floor_connectors', sa.column('id', PGUUID), sa.column('org_id', PGUUID),
    sa.column('building_id', PGUUID), sa.column('kind', sa.Text), sa.column('floor_a_id', PGUUID),
    sa.column('floor_b_id', PGUUID), sa.column('a_pose', JSONB), sa.column('b_pose', JSONB),
    sa.column('map_version_a_id', PGUUID), sa.column('map_version_b_id', PGUUID), sa.column('active', sa.Boolean))
TABLES = {'sites': sites, 'buildings': buildings, 'floors': floors, 'terrains': terrains}

TERMINAL_RUNS = ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')
MIN_FREE_SPACE = 256 * 1024 * 1024
PNG_MAGIC = b'\x89PNG\r\n\x1a\n'


def now():
    return datetime.now(timezone.utc)


class Unavailable(Exception):
    pass


def reject(status, code, message, *args):
    raise Unavailable(code)


def identifier(org_id, key):
    return uuid5(NAMESPACE_URL, f'foothold:{org_id}:custom-terrain/{key}')


def terrain_grid(spec):
    """Same cell-square raster as mobile/sim/terrain buildTerrain (frozen copy)."""
    sx, sy = spec.size
    res = .05
    width, height = math.ceil(sx / res), math.ceil(sy / res)
    origin = [-sx / 2, -sy / 2, 0]
    pad2 = (res * math.sqrt(2) / 2) ** 2
    objects = []
    for o in spec.items:
        length = o.sx if o.kind == 'box' else o.steps * o.run + 1 if o.kind == 'stairs' else o.length
        breadth = o.sy if o.kind == 'box' else o.width
        objects.append((o.x, o.y, math.cos(o.yaw), math.sin(o.yaw), length / 2, breadth / 2))
    pixels = bytearray(width * height)
    for r in range(height):
        y = origin[1] + (height - r - .5) * res
        for col in range(width):
            x = origin[0] + (col + .5) * res
            if (r == 0 or col == 0 or r == height - 1 or col == width - 1
                    or x + res / 2 > sx / 2 + 1e-9 or y + res / 2 > sy / 2 + 1e-9):
                value = 205
            else:
                value = 254
                for ox, oy, c, s, hx, hy in objects:
                    dx, dy = x - ox, y - oy
                    u, v = max(0, abs(c * dx + s * dy) - hx), max(0, abs(-s * dx + c * dy) - hy)
                    if u * u + v * v <= pad2:
                        value = 0
                        break
            pixels[r * width + col] = value
    return width, height, origin, pixels


def chunk(kind, value):
    return struct.pack('!I', len(value)) + kind + value + struct.pack('!I', zlib.crc32(kind + value))


def gray_png(width, height, pixels):
    scanlines = b''.join(b'\0' + pixels[y * width:(y + 1) * width] for y in range(height))
    return (PNG_MAGIC + chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 0, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(scanlines)) + chunk(b'IEND', b''))


def yaml_bytes(metadata, image_name):
    lines = [f'image: {image_name}']
    for key in ('resolution', 'origin', 'negate', 'occupied_thresh', 'free_thresh', 'mode'):
        if key in metadata:
            lines.append(f'{key}: {metadata[key]}')
    return ('\n'.join(lines) + '\n').encode()


def ensure_space(root, required):
    existing = root
    while not existing.exists():
        existing = existing.parent
    if shutil.disk_usage(existing).free < MIN_FREE_SPACE + required:
        reject(503, 'FILE_STORAGE_FULL', '파일 저장 공간이 부족합니다.')


def match_files_owner(root, created):
    """Migration may run as root; leave generated maps writable by the server."""
    try:
        owner = root.stat()
    except OSError as exc:
        print(f'SIM_PAIR_0027 ownership root={root}: {exc}')
        return
    targets = set()
    for path in created:
        targets.add(path)
        targets.update(parent for parent in path.parents if root in parent.parents)
    for path in sorted(targets, key=lambda p: (len(p.parts), str(p))):
        try:
            current = path.stat()
            if (current.st_uid, current.st_gid) != (owner.st_uid, owner.st_gid):
                os.chown(path, owner.st_uid, owner.st_gid)
        except OSError as exc:
            print(f'SIM_PAIR_0027 ownership path={path}: {exc}')


def row(conn, table, key):
    found = conn.execute(select(table).where(table.c.id == key)).mappings().first()
    return dict(found) if found else None


def require_unused(conn, org_id, floor):
    """The 0027 floor usage guard (resource_archive.require_unused, floor branch)."""
    versions = select(scenario_versions.c.id).where(scenario_versions.c.org_id == org_id,
        floor['id'] == any_(scenario_versions.c.floor_ids))
    if conn.scalar(select(robots.c.id).where(robots.c.org_id == org_id, robots.c.archived_at.is_(None),
            robots.c.last_floor_id == floor['id']).limit(1)):
        reject(409, 'RESOURCE_IN_USE', 'robot on floor')
    building = row(conn, buildings, floor['building_id'])
    if building['sim_world_id'] and conn.scalar(select(robots.c.id).where(robots.c.org_id == org_id,
            robots.c.archived_at.is_(None), robots.c.simulation.is_(True), robots.c.sim_state != 'IDLE',
            or_(robots.c.sim_world_id.is_(None), robots.c.sim_world_id == building['sim_world_id'])).limit(1)):
        reject(409, 'RESOURCE_IN_USE', 'simulation session')
    if conn.scalar(select(runs.c.id).where(runs.c.org_id == org_id, runs.c.status.not_in(TERMINAL_RUNS),
            or_(runs.c.scenario_version_id.in_(versions), runs.c.floor_id == floor['id'])).limit(1)):
        reject(409, 'RESOURCE_IN_USE', 'run')
    if conn.scalar(select(assignments.c.id).where(assignments.c.org_id == org_id,
            assignments.c.status.in_(('ACTIVE', 'PENDING')),
            assignments.c.scenario_version_id.in_(versions)).limit(1)):
        reject(409, 'RESOURCE_IN_USE', 'assignment')


def refresh_connectors(conn, floor):
    """Project the current approved pair only; unmatched endpoints stay inactive (frozen copy)."""
    live = list(conn.execute(select(floors.c.id, floors.c.approved_version_id).where(
        floors.c.org_id == floor['org_id'], floors.c.building_id == floor['building_id'],
        floors.c.archived_at.is_(None))))
    live_floor_ids = {f.id for f in live}
    versions = {f.id: conn.execute(select(map_versions.c.id, map_versions.c.features).where(
        map_versions.c.id == f.approved_version_id)).first() for f in live if f.approved_version_id}
    conn.execute(delete(floor_connectors).where(floor_connectors.c.org_id == floor['org_id'],
        floor_connectors.c.building_id == floor['building_id']))
    seen = set()
    for floor_id, version in versions.items():
        for connector in version.features['connectors']:
            pair_id = UUID(connector['pair_floor_id'])
            if pair_id not in live_floor_ids:
                continue
            key = (min(str(floor_id), str(pair_id)), max(str(floor_id), str(pair_id)), connector['id'])
            if key in seen:
                continue
            seen.add(key)
            other = versions.get(pair_id)
            matching = next((item for item in other.features['connectors'] if item['id'] == connector['id'] and
                item['pair_floor_id'] == str(floor_id) and item['kind'] == connector['kind']), None) if other else None
            pose = lambda item: {k: item[k] for k in ('x', 'y', 'yaw')}
            conn.execute(insert(floor_connectors).values(
                id=uuid5(NAMESPACE_URL, f'foothold:{floor["building_id"]}:{key}'), org_id=floor['org_id'],
                building_id=floor['building_id'], kind=connector['kind'], floor_a_id=floor_id, floor_b_id=pair_id,
                a_pose=pose(connector), b_pose=pose(matching) if matching else None, map_version_a_id=version.id,
                map_version_b_id=other.id if matching else None, active=matching is not None))


def publish_terrain_map(conn, actor_id, org_id, spec, floor, terrain_version, root, created):
    """terrains.publish_terrain_map without a voxel twin (frozen copy). Updates floor in place."""
    width, height, origin, pixels = terrain_grid(spec)
    png = gray_png(width, height, pixels)
    digest = hashlib.sha256(png).digest()
    number = (conn.scalar(select(func.max(map_versions.c.number)).where(map_versions.c.floor_id == floor['id'])) or 0) + 1
    path = Path('maps') / str(floor['id']) / f'{number}-{uuid4()}.png'
    destination = root / path
    metadata = {'resolution': .05, 'origin': origin, 'negate': 0, 'occupied_thresh': .65,
        'free_thresh': .2, 'terrain_id': spec.id, 'terrain_version': terrain_version,
        'terrain_spec': spec.model_dump(mode='json', by_alias=True)}
    features = {'zones': [], 'waypoints': [], 'connectors': [], 'edits': []}
    try:
        ensure_space(root, len(png) + 16384)
        destination.parent.mkdir(parents=True, exist_ok=True)
        for target, content in ((destination, png), (destination.with_suffix('.yaml'), yaml_bytes(metadata, destination.name))):
            with target.open('xb') as out:
                created.append(target)
                out.write(content)
        upload_id = conn.scalar(insert(uploads).values(id=uuid4(), provenance='SIMULATION', org_id=org_id,
            image_path=str(path), image_sha256=digest, png_sha256=digest, size_bytes=len(png), width=width,
            height=height, metadata_json=metadata, created_by=actor_id, created_at=now()).returning(uploads.c.id))
        version_id = conn.scalar(insert(map_versions).values(id=uuid4(), provenance='SIMULATION', org_id=org_id,
            floor_id=floor['id'], number=number, base_version_id=floor['approved_version_id'], upload_id=upload_id,
            status='APPROVED', image_path=str(path), image_sha256=digest, width=width, height=height,
            resolution=.05, origin_x=origin[0], origin_y=origin[1], origin_yaw=0, features=features,
            source='IMPORT', reason='지형 저장으로 위에서 본 지도 자동 생성', created_by=actor_id,
            created_at=now()).returning(map_versions.c.id))
        conn.execute(update(floors).where(floors.c.id == floor['id']).values(approved_version_id=version_id))
        floor['approved_version_id'] = version_id
        refresh_connectors(conn, floor)
        return version_id
    except BaseException as exc:
        for target in created:
            target.unlink(missing_ok=True)
        if isinstance(exc, OSError):
            reject(503, 'FILE_STORAGE_ERROR', '지형 지도를 저장할 수 없습니다.')
        raise


def upgrade():
    root = Path(os.environ.get('FH_FILES_ROOT', '/var/lib/foothold/files')).resolve()
    logs = []
    skipped = set()
    conn = op.get_bind()
    # Match terrain saves/trash lock order, then lock candidate floors before
    # checking usage (scenario selection also takes shared floor locks).
    list(conn.execute(select(organizations.c.id).where(or_(
        organizations.c.id.in_(select(terrains.c.org_id)),
        organizations.c.id.in_(select(sites.c.org_id).where(sites.c.purpose == 'SIM'))))
        .order_by(organizations.c.id).with_for_update()))

    def audit(kind, item, reason, before, after):
        data = dict(migration='0027', kind=kind, id=str(item['id']),
            org_id=str(item['org_id']), reason=reason, before=before, after=after)
        conn.execute(insert(events).values(org_id=item['org_id'], at=now(), category='ACCOUNT',
            code='SIM_PAIR_REPAIRED', severity='INFO', message='시뮬 지형·지도 짝 정리', data=data))
        logs.append(data)

    def change(kind, item, field, value, reason):
        old = item[field]
        if old == value:
            return
        def encode(v):
            return v.isoformat() if hasattr(v, 'isoformat') else str(v) if v is not None else None
        table = TABLES[kind]
        key = (table.c.id == item['id']) & (table.c.org_id == item['org_id'])
        conn.execute(update(table).where(key).values({field: value}))
        item[field] = value
        audit(kind, item, reason, {field: encode(old)}, {field: encode(value)})

    def terrain_map(terrain, floor):
        # Terrain.map_version_id is an API projection, not a stored column.
        # Immutable upload metadata identifies the library revision's map.
        candidates = conn.execute(select(map_versions.c.id, uploads.c.metadata_json).join(uploads,
            (uploads.c.org_id == map_versions.c.org_id) & (uploads.c.id == map_versions.c.upload_id)).where(
            map_versions.c.org_id == terrain['org_id'], map_versions.c.floor_id == floor['id'],
            map_versions.c.source == 'IMPORT', map_versions.c.provenance == 'SIMULATION',
            map_versions.c.status == 'APPROVED').order_by(map_versions.c.number.desc()))
        return next((v for v, meta in candidates if meta.get('terrain_id') == terrain['id']
            and meta.get('terrain_version') == terrain['version'] and meta.get('terrain_spec') == terrain['spec']), None)

    def unused(floor):
        try:
            require_unused(conn, floor['org_id'], floor)
        except Unavailable:
            if floor['id'] not in skipped:
                skipped.add(floor['id'])
                logs.append(dict(migration='0027', kind='floors', id=str(floor['id']),
                    org_id=str(floor['org_id']), reason='in_use_preserved'))
            return False
        return True

    # F: restore/rebuild from the authoritative terrain spec, never infer
    # terrain from map pixels. Savepoint failure archives only the terrain.
    for terrain in [dict(t) for t in conn.execute(select(terrains).where(terrains.c.archived_at.is_(None))).mappings()]:
        found = conn.execute(select(floors).where(floors.c.org_id == terrain['org_id'],
            floors.c.terrain_id == terrain['id']).with_for_update()).mappings().first()
        floor = dict(found) if found else None
        building = row(conn, buildings, floor['building_id']) if floor else None
        site = row(conn, sites, building['site_id']) if building else None
        if site and site['purpose'] != 'SIM':
            continue  # REAL hierarchy is outside this migration.
        if floor and building['sim_world_id'] and floor['provenance'] == 'SIMULATION':
            continue
        if floor and all(x['archived_at'] is None for x in (floor, building, site)) and terrain_map(terrain, floor) is not None:
            continue
        if floor and not unused(floor):
            continue
        checkpoint = len(logs)
        savepoint = conn.begin_nested()
        try:
            spec = TerrainSpec.model_validate(terrain['spec'])
            if spec.id != terrain['id']:
                raise Unavailable('INVALID_TERRAIN')
            actor_id = conn.scalar(select(users.c.id).where(users.c.org_id == terrain['org_id'])
                .order_by((users.c.role == 'ORG_ADMIN').desc(), users.c.id).limit(1))
            if actor_id is None:
                raise Unavailable('NO_MAP_AUTHOR')
            if site is None:
                site = row(conn, sites, identifier(terrain['org_id'], 'site'))
                if site is None:
                    site = dict(id=identifier(terrain['org_id'], 'site'), org_id=terrain['org_id'],
                        name='시뮬 지형', purpose='SIM', archived_at=None)
                    conn.execute(insert(sites).values(site))
                    audit('sites', site, 'terrain_only_rebuild', {'exists': False}, {'exists': True})
                if site['purpose'] != 'SIM':
                    raise Unavailable('REAL_PARENT')
            if building is None:
                building = row(conn, buildings, identifier(terrain['org_id'], terrain['id'] + '/building'))
                if building is None:
                    building = dict(id=identifier(terrain['org_id'], terrain['id'] + '/building'),
                        org_id=terrain['org_id'], site_id=site['id'], name=spec.name, sim_world_id=None,
                        archived_at=None)
                    conn.execute(insert(buildings).values(building))
                    audit('buildings', building, 'terrain_only_rebuild', {'exists': False}, {'exists': True})
                elif building['site_id'] != site['id']:
                    raise Unavailable('PARENT_MISMATCH')
            if floor is None:
                floor = dict(id=identifier(terrain['org_id'], terrain['id'] + '/floor'),
                    org_id=terrain['org_id'], building_id=building['id'], terrain_id=terrain['id'],
                    name='1층', level=1, provenance='SIMULATION', floor_z=0, approved_version_id=None,
                    archived_at=None)
                conn.execute(insert(floors).values(floor))
                audit('floors', floor, 'terrain_only_rebuild', {'exists': False}, {'exists': True})
            for kind, parent in (('sites', site), ('buildings', building), ('floors', floor)):
                change(kind, parent, 'archived_at', None, 'terrain_only_restore')
            previous = floor['approved_version_id']
            created = []
            published = publish_terrain_map(conn, actor_id, terrain['org_id'], spec, floor,
                terrain['version'], root, created)
            match_files_owner(root, created)
            audit('floors', floor, 'terrain_only_rebuild',
                {'approved_version_id': str(previous) if previous else None},
                {'approved_version_id': str(published)})
            savepoint.commit()
        except (Unavailable, ValidationError, OSError, ValueError):
            savepoint.rollback()
            del logs[checkpoint:]
            change('terrains', terrain, 'archived_at', now(), 'terrain_only_unrecoverable')
        except BaseException:
            savepoint.rollback()
            raise

    # D, then A/B/C/E/I. World identity is server-side, including Gazebo-only
    # v5 worlds; do not use a browser catalogue or image SHA allowlist.
    candidates = [dict(f) for f in conn.execute(select(floors).join(buildings, buildings.c.id == floors.c.building_id)
        .join(sites, sites.c.id == buildings.c.site_id).where(sites.c.purpose == 'SIM', floors.c.archived_at.is_(None))
        .with_for_update(of=floors)).mappings()]
    for floor in candidates:
        building = row(conn, buildings, floor['building_id'])
        if building['sim_world_id'] and floor['provenance'] == 'SIMULATION':
            continue
        terrain = None
        if floor['terrain_id']:
            found = conn.execute(select(terrains).where(terrains.c.id == floor['terrain_id'],
                terrains.c.org_id == floor['org_id'])).mappings().first()
            terrain = dict(found) if found else None
        version = terrain_map(terrain, floor) if terrain and terrain['archived_at'] is None else None
        if version is not None:
            change('floors', floor, 'approved_version_id', version, 'terrain_map_revision_repair')
            refresh_connectors(conn, floor)
            continue
        if unused(floor):
            change('floors', floor, 'archived_at', now(), 'map_only_no_live_pair')
            refresh_connectors(conn, floor)

    # Archive empty SIM containers except the shared terrain site.
    # Descendants/scenarios stay recoverable in parent-first order.
    for building in [dict(b) for b in conn.execute(select(buildings).join(sites, sites.c.id == buildings.c.site_id)
            .where(sites.c.purpose == 'SIM', buildings.c.archived_at.is_(None))).mappings()]:
        if conn.scalar(select(floors.c.id).where(floors.c.building_id == building['id'],
                floors.c.archived_at.is_(None)).limit(1)) is None:
            change('buildings', building, 'archived_at', now(), 'no_live_floors')
    for site in [dict(s) for s in conn.execute(select(sites).where(sites.c.purpose == 'SIM',
            sites.c.archived_at.is_(None))).mappings()]:
        if site['id'] == identifier(site['org_id'], 'site'):
            continue
        if conn.scalar(select(floors.c.id).join(buildings, buildings.c.id == floors.c.building_id).where(
                buildings.c.site_id == site['id'], floors.c.archived_at.is_(None)).limit(1)) is None:
            change('sites', site, 'archived_at', now(), 'no_live_floors')
    for entry in logs:
        print('SIM_PAIR_0027 ' + json.dumps(entry, ensure_ascii=False, sort_keys=True))
    print(f'SIM_PAIR_0027 in_use_floors_preserved={len(skipped)}')


def downgrade():
    # An automatic reversal would resurrect map-only floors and could overwrite
    # later user restores/edits. Keep the durable before/after journal instead.
    print('SIM_PAIR_0027 downgrade retains data; selective undo: events.code=SIM_PAIR_REPAIRED, data.migration=0027; restore parents before floors in trash')
