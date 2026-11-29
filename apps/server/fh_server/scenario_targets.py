"""Shared target boundary for assignment and future server execution prechecks."""
from sqlalchemy import any_, select
from apps.contracts.models import SIM_MAP_REQUIRES_SIM_ROBOT, SIM_SCENARIO_NO_ASSIGN
from .models import Building, Floor, MapVersion, ScenarioVersion, Site
from .resource_archive import require_live_floors
from .ui1_factory import APPROVED_SHA, SIMULATOR_SHA


def site_purposes(db, org_id, floor_ids):
    """Purpose follows the place, independently of map content provenance."""
    return set(db.scalars(select(Site.purpose).join(Building,
        (Building.org_id == Site.org_id) & (Building.site_id == Site.id)).join(Floor,
        (Floor.org_id == Building.org_id) & (Floor.building_id == Building.id)).where(
            Site.org_id == org_id, Floor.id.in_(floor_ids)).distinct()))


def require_assignable(db, version, fail, robot=None):
    # Local demo-day 11/28 (app-lx · app-design-lx (가)): a SIM place scenario may be assigned to a
    # simulation robot only, ACTIVE with no approval. The approval path (no robot) stays refused.
    if robot is not None and robot.simulation:
        return
    if ('SIM' in site_purposes(db, version.org_id, version.floor_ids)
            or moved_factory_simulation(db, version)):
        fail(409, SIM_SCENARIO_NO_ASSIGN, '시뮬 시나리오는 시뮬 탭에서 바로 실행합니다')


def moved_factory_simulation(db, version):
    approved_yard = select(MapVersion.id).where(
        MapVersion.org_id == version.org_id, MapVersion.id.in_(version.map_version_ids),
        MapVersion.provenance == 'HUMAN', MapVersion.image_sha256 == APPROVED_SHA).exists()
    # Preserve the simulation-only restriction when a demo scenario adopts
    # the UI1 yard. A scenario created directly on that yard may target real robots.
    prior_sim = (select(ScenarioVersion.id)
        .join(MapVersion, MapVersion.id == any_(ScenarioVersion.map_version_ids))
        .where(ScenarioVersion.org_id == version.org_id, ScenarioVersion.scenario_id == version.scenario_id,
               ScenarioVersion.number < version.number, MapVersion.org_id == version.org_id,
               MapVersion.provenance == 'SIMULATION', MapVersion.image_sha256 == SIMULATOR_SHA).exists())
    return bool(db.scalar(select(approved_yard & prior_sim)))


def simulation_only(db, version):
    return (db.scalar(select(MapVersion.id).where(
        MapVersion.org_id == version.org_id, MapVersion.id.in_(version.map_version_ids),
        MapVersion.provenance == 'SIMULATION').limit(1)) is not None
        or moved_factory_simulation(db, version))


def require_target(db, version, robot, fail):
    require_live_floors(db, version, fail)
    if not robot.simulation and simulation_only(db, version):
        fail(422, SIM_MAP_REQUIRES_SIM_ROBOT, '시뮬 지도 시나리오는 시뮬 로봇에만 배정하거나 실행할 수 있습니다.')
