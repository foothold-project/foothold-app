"""Archive unused simulation floors whose world has left the server catalogue.

No hard deletes. The event journal and parent-first trash restore support selective
undo; downgrade intentionally retains the repaired data and all scenarios.

Frozen at revision 0028 (S12, 11/29): Core tables with the 0027 columns and a private
copy of sim_maps.archive_removed_worlds (migration branch). It must not import the
current ORM or sim_maps, which follow head. World identity is read from the packaged
static catalogue (worlds.json) the same way sim_maps.supported_world_ids names it.
"""
import json
import os
import re
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from alembic import op
from sqlalchemy import insert, select, update

from importlib import import_module

revision = '0028'
down_revision = '0027'
branch_labels = None
depends_on = None

# Shared frozen 0026/0027 tables and helpers. Both files are frozen together.
_0027 = import_module('apps.server.migrations.versions.0027_sim_pairs')
sites, buildings, floors, terrains = _0027.sites, _0027.buildings, _0027.floors, _0027.terrains
map_versions, uploads, events, organizations = _0027.map_versions, _0027.uploads, _0027.events, _0027.organizations
TABLES = _0027.TABLES

# Packaged static worlds (sim_maps.WORLD_FOLDER). FH_SIM_WORLDS_FOLDER overrides it for tests only.
WORLD_FOLDER = Path(__file__).resolve().parents[3] / 'simmgr/worlds'
MESSAGE = '시뮬 지형·지도 짝 정리'


def supported_world_ids(folder=None):
    """Packaged world IDs plus the separately imported connected v5 building.

    An invalid or empty catalogue raises before any archive operation."""
    root = Path(folder or os.environ.get('FH_SIM_WORLDS_FOLDER') or WORLD_FOLDER).resolve(strict=True)
    catalog = json.loads((root / 'worlds.json').read_text())
    if catalog['schema'] != 'simmgr_static_worlds/1':
        raise ValueError('Unsupported static catalogue')
    seen = set()
    for entry in catalog['worlds'].values():
        key = (entry['world_id'], entry['floor_id'])
        if any(not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', part) for part in key):
            raise ValueError('Static world/floor IDs must be simple stable identifiers')
        if key in seen:
            raise ValueError('Duplicate world floor')
        seen.add(key)
    if not seen:
        raise ValueError('Static world catalogue must not be empty')
    return {world for world, _ in seen} | {'v5_building'}


def terrain_identifier(org_id, key):
    return uuid5(NAMESPACE_URL, f'foothold:{org_id}:custom-terrain/{key}')


def archive_removed_worlds(conn, world_ids):
    list(conn.execute(select(organizations.c.id).where(organizations.c.id.in_(
        select(sites.c.org_id).where(sites.c.purpose == 'SIM'))).order_by(organizations.c.id).with_for_update()))
    candidates = [dict(b) for b in conn.execute(select(buildings).join(sites, sites.c.id == buildings.c.site_id).where(
        sites.c.purpose == 'SIM', buildings.c.sim_world_id.is_not(None),
        buildings.c.sim_world_id.not_in(world_ids)).order_by(buildings.c.id)).mappings()]
    logs = []
    context = {'migration': '0028'}

    def archive(kind, item, reason):
        if item['archived_at'] is not None:
            return
        at = _0027.now()
        table = TABLES[kind]
        conn.execute(update(table).where(table.c.id == item['id'], table.c.org_id == item['org_id'])
            .values(archived_at=at))
        item['archived_at'] = at
        data = dict(kind=kind, id=str(item['id']), org_id=str(item['org_id']),
            reason=reason, before={'archived_at': None}, after={'archived_at': at.isoformat()})
        data.update(context)
        conn.execute(insert(events).values(org_id=item['org_id'], at=at, category='ACCOUNT',
            code='SIM_PAIR_REPAIRED', severity='INFO', message=MESSAGE, data=data))
        logs.append(data)

    for building in candidates:
        live = [dict(f) for f in conn.execute(select(floors).where(floors.c.org_id == building['org_id'],
            floors.c.building_id == building['id'], floors.c.archived_at.is_(None))
            .order_by(floors.c.id).with_for_update()).mappings()]
        for floor in live:
            if floor['provenance'] != 'SIMULATION':
                continue
            terrain = None
            if floor['terrain_id']:
                terrain = conn.execute(select(terrains).where(terrains.c.id == floor['terrain_id'],
                    terrains.c.org_id == floor['org_id'])).mappings().first()
            if terrain is not None and terrain['archived_at'] is None:
                maps = conn.execute(select(uploads.c.metadata_json).join(map_versions,
                    (map_versions.c.org_id == uploads.c.org_id) & (map_versions.c.upload_id == uploads.c.id)).where(
                    map_versions.c.org_id == floor['org_id'], map_versions.c.floor_id == floor['id'],
                    map_versions.c.source == 'IMPORT', map_versions.c.provenance == 'SIMULATION',
                    map_versions.c.status == 'APPROVED'))
                if any(meta.get('terrain_id') == terrain['id'] and meta.get('terrain_version') == terrain['version']
                        and meta.get('terrain_spec') == terrain['spec'] for meta in maps.scalars()):
                    continue
            try:
                _0027.require_unused(conn, floor['org_id'], floor)
            except _0027.Unavailable:
                logs.append(dict(context, kind='floors', id=str(floor['id']), org_id=str(floor['org_id']),
                    reason='in_use_preserved'))
                continue
            archive('floors', floor, 'removed_world_no_live_pair')
            _0027.refresh_connectors(conn, floor)
        if conn.scalar(select(floors.c.id).where(floors.c.building_id == building['id'],
                floors.c.archived_at.is_(None)).limit(1)) is None:
            archive('buildings', building, 'no_live_floors')
    for site_id in {building['site_id'] for building in candidates}:
        site = _0027.row(conn, sites, site_id)
        if site['id'] == terrain_identifier(site['org_id'], 'site'):
            continue
        if conn.scalar(select(floors.c.id).join(buildings, buildings.c.id == floors.c.building_id).where(
                buildings.c.site_id == site['id'], floors.c.archived_at.is_(None)).limit(1)) is None:
            archive('sites', site, 'no_live_floors')
    return logs


def upgrade():
    world_ids = supported_world_ids()
    logs = archive_removed_worlds(op.get_bind(), world_ids)
    for entry in logs:
        print('SIM_PAIR_0028 ' + json.dumps(entry, ensure_ascii=False, sort_keys=True))
    print('SIM_PAIR_0028 in_use_floors_preserved=' + str(sum(
        entry['reason'] == 'in_use_preserved' for entry in logs)))


def downgrade():
    print('SIM_PAIR_0028 downgrade retains data; selective undo: events.code=SIM_PAIR_REPAIRED, '
          'data.migration=0028; restore parents before floors in trash')
