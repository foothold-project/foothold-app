"""GET /v1/worlds names each world's environment (site · empty · obstacles) from the contract table."""
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from apps.simmgr.api import create_app
from apps.simmgr.config import Settings, Slot, World
from apps.simmgr.launcher import FakeLauncher


def test_worlds_listing_carries_env():
    org = str(uuid4()); slot = Slot(str(uuid4()), org, '/private/key', '/private/replay', 9433)
    worlds = {w: World(w, Path('/private/a.sdf'), Path('/private/a.yaml'), w) for w in
              ('factory_site/f1', 'sim_empty', 'sim_obstacles', 'terrain_course/f1', 'plant_a/l1', 'plant_a/l2')}
    cfg = Settings(worlds, {slot.robot_id: slot}, 'x' * 32)
    with TestClient(create_app(cfg, FakeLauncher()), client=('127.0.0.1', 9438)) as client:
        catalog = client.get('/v1/worlds', params={'org_id': org}, headers={'Authorization': 'Bearer ' + cfg.secret}).json()
    assert {w['id']: w['env'] for w in catalog['worlds']} == {
        'factory_site/f1': 'site', 'sim_empty': 'empty', 'sim_obstacles': 'obstacles', 'terrain_course/f1': 'course', 'plant_a': 'site'}
