"""Reviewed field maps and their geometry-aligned live simulator companions (one MuJoCo world per field map)."""

from sqlalchemy import select

from .models import Building, Floor, MapVersion


WORLD = 'factory_site'
APPROVED_SHA = bytes.fromhex('03d855d8ac26d610de1357bb0b7b44b3a4dec501e5654912e3a755a06ecaa727')
SIMULATOR_SHA = bytes.fromhex('7b1fba00a0feca74888da6235553b331bef6f95024d5e6cdde2ff93b3a90f79f')

# sim world -> approved HUMAN field map (image sha256, (width, height, origin_x, origin_y, origin_yaw, resolution)).
# The simulator grid of a site_* world is its repository map (simmgr/worlds/<world>/maps), in the same world metres.
FIELD = {
    WORLD: (APPROVED_SHA, (3200, 2000, -25 / 3.5, -1980 / 3.5, 0., 1 / 3.5)),
    'site_factory_f2': (bytes.fromhex('84736a23805274cf81ce774186c5fccb17445084cdc3bda07e89dbf675ec076c'),
                        (2400, 1750, 0., -175., 0., .1)),
    'site_factory_roof': (bytes.fromhex('942451a704643ef87f410cbdc45edef230a2d1d5b90e5be8f6a21db510949692'),
                          (1500, 1200, 0., -120., 0., .1)),
    'site_tunnel_a': (bytes.fromhex('e1d66e96eb2c42a54e9d076ce68b96a30bd30f3d63b2d809ea595b9508e28096'),
                      (2100, 310, 0., 0., 0., .1)),
    'site_tunnel_b': (bytes.fromhex('d13214c777b1eeabac7bd555ac07f46755a4c8be7e67d9cd17d553e6cda27e57'),
                      (2080, 460, 0., 0., 0., .1)),
    'site_overseas_ground': (bytes.fromhex('f03a772d85c4c44770e36f6e51ceadf62f897af3b197cbdb9767a2ccd6c1064c'),
                             (3200, 2000, 0., -1000., 0., .5)),
    # The pipe deck world covers only the crop (260, -160)-(460, -10) of this board at 0.1 m.
    'site_overseas_pipes': (bytes.fromhex('5eabb4ba5be8c4b5ac69d208705a6defef71fcddbabad6e3165131aa4d942186'),
                            (3200, 2000, 0., -1000., 0., .5)),
}


def simulator_grid(world):
    """(image sha256, geometry) of the simulator map board of this world, or None."""
    if world == WORLD:
        return SIMULATOR_SHA, (1800, 1120, 0., -560., 0., .5)
    from .sim_maps import history_registrations
    registration = history_registrations().get((world, 'f1'))
    if world not in FIELD or registration is None:
        return None
    source, origin, resolution, width, height = registration
    return bytes.fromhex(source['sha256']), (width, height, float(origin[0]), float(origin[1]), float(origin[2]),
                                             resolution)


LINEAGE_MAX = 64


def lineage(db, version):
    """This version and the versions it was edited from (base_version_id) in the same frame: same org,
    floor and geometry. A point cleanup or zone edit keeps the frame, so it keeps what its source was paired with."""
    out, seen = [version], {version.id}
    while out[-1].base_version_id is not None and len(out) < LINEAGE_MAX:
        prev = db.get(MapVersion, out[-1].base_version_id)
        if (prev is None or prev.id in seen or prev.org_id != version.org_id or prev.floor_id != version.floor_id
                or prev.provenance != version.provenance or geometry(prev) != geometry(version)):
            break
        out.append(prev)
        seen.add(prev.id)
    return out


def approved_yard(db, org_id, world=WORLD):
    """The approved HUMAN field version of this world: the reviewed board itself, or a version edited from it
    in the same frame (e.g. stray points cleaned), which inherits the simulator pairing."""
    rows = db.scalars(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
        .where(MapVersion.org_id == org_id, MapVersion.provenance == 'HUMAN', MapVersion.status == 'APPROVED',
               MapVersion.width == FIELD[world][1][0], MapVersion.height == FIELD[world][1][1],
               Floor.org_id == org_id, Floor.provenance == 'HUMAN', Floor.archived_at.is_(None))
        .order_by(MapVersion.image_sha256 != FIELD[world][0], MapVersion.created_at)).all()
    return next((v for v in rows if any(x.image_sha256 == FIELD[world][0] for x in lineage(db, v))), None)


def simulator_yard(db, org_id, world=WORLD):
    return db.scalar(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
        .join(Building, Building.id == Floor.building_id)
        .where(MapVersion.org_id == org_id, MapVersion.image_sha256 == simulator_grid(world)[0],
               MapVersion.provenance == 'SIMULATION', MapVersion.status == 'APPROVED',
               Floor.org_id == org_id, Floor.provenance == 'SIMULATION', Floor.sim_floor_id == 'f1',
               Floor.archived_at.is_(None), Building.org_id == org_id, Building.sim_world_id == world,
               Building.archived_at.is_(None)))


def geometry(version):
    return (version.width, version.height, version.origin_x, version.origin_y, version.origin_yaw, version.resolution)


def registered_yards(db, org_id, world=WORLD):
    """The field map and the collision grid share the same world metres."""
    grid_source = simulator_grid(world) if world in FIELD else None
    if grid_source is None:
        return None
    field = approved_yard(db, org_id, world)
    grid = simulator_yard(db, org_id, world) if field is not None else None
    if field is None or grid is None or geometry(field) != FIELD[world][1] or geometry(grid) != grid_source[1]:
        return None
    return field, grid


def field_world(world_id):
    """The paired world of a sim world id ('factory_site/f1' or 'site_tunnel_a'), else None."""
    world = (world_id or '').partition('/')[0]
    return world if world in FIELD else None


def simulation_companion(db, robot, source, target_id, fail):
    world = field_world(robot.sim_world_id)
    pair = None if world is None else registered_yards(db, robot.org_id, world)
    if (pair is None or source.id != pair[0].id
            or (target_id is not None and pair[1].id != target_id)):
        fail(422, 'MAP_PROOF_UNAVAILABLE', '승인된 현장 지도와 시뮬 지도 판의 연결을 확인할 수 없습니다.')
    return pair[1].floor_id, pair[1].id
