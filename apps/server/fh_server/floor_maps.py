"""Read-only approved connected-building registrations, shared by launch and observation."""
from functools import lru_cache
from pathlib import Path
from sqlalchemy import select

from apps.contracts import models as C
from .models import Building, Floor, MapVersion, Upload


@lru_cache(maxsize=2)
def repository_registration(world_id):
    # Existing uploads are immutable. Recover only this packaged, byte-verified
    # repository identity for older imports lacking connected_gt; never cache DB approval.
    from .sim_maps import load_worlds
    try:
        rows = load_worlds(Path(__file__).resolve().parents[2] / 'simmgr/worlds')
        _, meta, _, width, height, _ = next(row for row in rows
            if (row[0]['world_id'], row[0]['floor_id']) == (world_id, 'f1'))
    except (OSError, ValueError, KeyError, TypeError, StopIteration) as error:
        raise ValueError('repository GT registration is unavailable') from error
    return meta, width, height


def connected_source(meta, version, world_id):
    """Recover only packaged legacy registrations, without changing the upload."""
    source = meta.get('connected_gt', {})
    if world_id in ('warehouse', 'collapsed_house_v2'):   # 무너진 집: 0d5be5a00 가 connected_gt 없이 등록 (12/05 20:05 기동 409)
        canonical, width, height = repository_registration(world_id)
        if (version is None or (version.width, version.height) != (width, height)
                or meta.get('resolution') != canonical['resolution']
                or meta.get('origin') != canonical['origin']
                or ('connected_gt' in meta and source != canonical['connected_gt'])):
            raise ValueError('approved repository grid registration changed')
        source = canonical['connected_gt']
    if not isinstance(source, dict):
        raise ValueError('connected grid registration is invalid')
    return source


# Approved floor heights; plant_a, factory_site, the environment worlds and obstacle_arena mirror simmgr/worlds/worlds.json.
FLOOR_Z = {('warehouse', 'f1'): .034226, ('v5_building', 'l1'): 0.0, ('v5_building', 'l2'): 2.4,
           ('plant_a', 'l1'): 0.0, ('plant_a', 'l2'): 3.375, ('plant_a', 'l3'): 6.75, ('factory_site', 'f1'): 0.0,
           ('sim_empty', 'f1'): 0.0, ('sim_obstacles', 'f1'): 0.0,
           ('terrain_course', 'f1'): 0.0, ('obstacle_arena', 'f1'): 0.0,
           ('site_factory_f2', 'f1'): 0.0, ('site_factory_roof', 'f1'): 0.0, ('site_tunnel_a', 'f1'): 0.0,
           ('site_tunnel_b', 'f1'): 0.0, ('site_overseas_ground', 'f1'): 0.0, ('site_overseas_pipes', 'f1'): 7.0,
           ('collapsed_house_v2', 'f1'): 1.23155292}


def approved_bindings(db, org_id, world_id='v5_building'):
    if world_id not in C.SIM_WORLD_FLOORS:
        raise ValueError('unsupported static world')
    expected = set(C.SIM_WORLD_FLOORS[world_id])
    building = db.scalar(select(Building).where(Building.org_id == org_id,
        Building.sim_world_id == world_id, Building.archived_at.is_(None)))
    if building is None:
        raise ValueError('connected building is not registered')
    floors = list(db.scalars(select(Floor).where(Floor.org_id == org_id,
        Floor.building_id == building.id, Floor.archived_at.is_(None))))
    if len(floors) != len(expected) or {f.sim_floor_id for f in floors} != expected:
        raise ValueError('both connected floors are required')
    result = []
    for f in sorted(floors, key=lambda f: f.sim_floor_id):
        v = db.scalar(select(MapVersion).where(MapVersion.org_id == org_id,
            MapVersion.id == f.approved_version_id, MapVersion.floor_id == f.id,
            MapVersion.status == 'APPROVED', MapVersion.provenance == 'SIMULATION'))
        upload = db.get(Upload, v.upload_id) if v is not None else None
        meta = upload.metadata_json if upload is not None and upload.org_id == org_id else {}
        source = connected_source(meta, v, world_id)
        if (f.provenance != 'SIMULATION' or v is None or upload is None
                or upload.provenance != 'SIMULATION' or v.source != 'IMPORT'
                or source.get('world_id') != world_id or source.get('ros_floor_id') != f.sim_floor_id
                or f.floor_z != FLOOR_Z[world_id, f.sim_floor_id]
                or source.get('sha256') != v.image_sha256.hex()
                or v.image_sha256 != upload.png_sha256 or (v.width, v.height) != (upload.width, upload.height)
                or meta.get('resolution') != v.resolution
                or meta.get('origin') != [v.origin_x, v.origin_y, v.origin_yaw]):
            raise ValueError('approved connected grid registration changed')
        result.append(C.SimMapBinding(**source, building_id=building.id,
            floor_id=f.id, map_version_id=v.id, width=v.width, height=v.height,
            resolution=v.resolution, origin=(v.origin_x, v.origin_y, v.origin_yaw)))
    return result


def matches_context(context, bindings):
    """Never relabel the previous registered grid as the latest approved grid."""
    bindings = [b for b in bindings if b.world_id == context['world_id']
                and str(b.building_id) == context['building_id']]
    if not bindings:
        return False
    if context['map_version_id'] is None:
        return True
    return any(all(str(getattr(b, k)) == context[k] for k in
        ('floor_id', 'map_version_id', 'sha256', 'source_pgm_sha256'))
        and b.ros_floor_id == context['current_floor_id'] for b in bindings)
