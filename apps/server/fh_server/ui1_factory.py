"""The reviewed UI1 yard and its geometry-aligned live simulator companion."""

from sqlalchemy import select

from .models import Building, Floor, MapVersion


WORLD = 'factory_site'
APPROVED_SHA = bytes.fromhex('03d855d8ac26d610de1357bb0b7b44b3a4dec501e5654912e3a755a06ecaa727')
SIMULATOR_SHA = bytes.fromhex('7b1fba00a0feca74888da6235553b331bef6f95024d5e6cdde2ff93b3a90f79f')


def approved_yard(db, org_id):
    return db.scalar(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
        .where(MapVersion.org_id == org_id, MapVersion.image_sha256 == APPROVED_SHA,
               MapVersion.provenance == 'HUMAN', MapVersion.status == 'APPROVED',
               Floor.org_id == org_id, Floor.provenance == 'HUMAN', Floor.archived_at.is_(None)))


def simulator_yard(db, org_id):
    return db.scalar(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
        .join(Building, Building.id == Floor.building_id)
        .where(MapVersion.org_id == org_id, MapVersion.image_sha256 == SIMULATOR_SHA,
               MapVersion.provenance == 'SIMULATION', MapVersion.status == 'APPROVED',
               Floor.org_id == org_id, Floor.provenance == 'SIMULATION', Floor.sim_floor_id == 'f1',
               Floor.archived_at.is_(None), Building.org_id == org_id, Building.sim_world_id == WORLD,
               Building.archived_at.is_(None)))


def simulation_companion(db, robot, source, target_id, fail):
    approved = approved_yard(db, robot.org_id)
    companion = simulator_yard(db, robot.org_id)
    # Both rasters share the 900 × 560 m design coordinates. The UI1 raster
    # includes a border and has a finer resolution, so they are distinct IDs.
    if (approved is None or source.id != approved.id or robot.sim_world_id != WORLD
            or (source.origin_x, source.origin_y, source.origin_yaw, source.resolution)
            != (-25 / 3.5, -1980 / 3.5, 0., 1 / 3.5)
            or companion is None or (target_id is not None and companion.id != target_id)
            or (companion.origin_x, companion.origin_y, companion.origin_yaw, companion.resolution)
            != (0., -560., 0., .5)):
        fail(422, 'MAP_PROOF_UNAVAILABLE', '승인된 큰 공장 1층과 시뮬 지도 판의 연결을 확인할 수 없습니다.')
    return companion.floor_id, companion.id
