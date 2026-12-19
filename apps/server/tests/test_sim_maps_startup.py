"""Built-in world registration through the server lifespan and restricted DB role."""
import logging

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.server.fh_server import sim_maps, simulation
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.map_files import gray_png
from apps.server.fh_server.models import Site

from .test_maps import P, auth
from .test_sim_maps import counts

FLOORS = {"plant_a": {"l1", "l2", "l3"}, "sim_empty": {"f1"}, "sim_obstacles": {"f1"}}


@pytest.fixture
def settings(seeded, tmp_path, monkeypatch):
    class LocalCatalogue:
        def request(self, method, path, body=None):
            assert method == "GET" and path.startswith("/v1/worlds?")
            return {"worlds": [{"id": world, "name": world} for world in FLOORS],
                    "slots": [], "max_robots": 2, "launcher": "fake"}

    monkeypatch.setattr(simulation, "Relay", lambda *_: LocalCatalogue())
    return Settings(seeded["urls"]["app"], seeded["org"], files_root=str(tmp_path / "files"),
                    simmgr_url="fake-manager")


def world_floors(http):
    response = http.get(P + "/simulation/worlds", headers=auth(http))
    assert response.status_code == 200
    return {world["id"]: {floor["ros_floor_id"]: floor["map_version_id"] for floor in world["floors"]}
            for world in response.json()["worlds"]}


def test_startup_registers_worlds_and_preserves_existing_maps_on_restart(settings, monkeypatch):
    calls = []
    sync_worlds = sim_maps.sync_worlds

    def track_sync(*args, **kwargs):
        calls.append(True)
        return sync_worlds(*args, **kwargs)

    monkeypatch.setattr(sim_maps, "sync_worlds", track_sync)
    app = create_app(settings)
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.count()).select_from(Site)) == 0
    with TestClient(app, base_url="https://testserver") as http:
        first = world_floors(http)
        assert {world: set(floors) for world, floors in first.items()} == FLOORS
        assert all(version_id for floors in first.values() for version_id in floors.values())
        assert len(calls) == 1
        before = counts(http)
    with TestClient(create_app(settings), base_url="https://testserver") as http:
        assert world_floors(http) == first
        assert counts(http) == before
        assert len(calls) == 2

    load_worlds = sim_maps.load_worlds

    def revised_worlds(folder):
        prepared = load_worlds(folder)
        for index, (entry, meta, png, width, height, presets) in enumerate(prepared):
            if entry["world_id"] == "sim_empty":
                _, _, pixels = sim_maps.gray_pixels(png)
                pixels[0] = 205 if pixels[0] == 0 else 0
                prepared[index] = (entry, meta, gray_png(width, height, pixels), width, height, presets)
        return prepared

    monkeypatch.setattr(sim_maps, "load_worlds", revised_worlds)
    with TestClient(create_app(settings), base_url="https://testserver") as http:
        assert world_floors(http) == first
        assert counts(http) == before


def test_sync_failure_rolls_back_without_blocking_startup(settings, monkeypatch, caplog):
    def fail_sync(db, org_id, *args, **kwargs):
        db.add(Site(org_id=org_id, name="incomplete import", purpose="SIM"))
        db.flush()
        raise RuntimeError("synthetic-sensitive-value")

    monkeypatch.setattr(sim_maps, "sync_worlds", fail_sync)
    with caplog.at_level(logging.WARNING):
        with TestClient(create_app(settings), base_url="https://testserver") as http:
            assert world_floors(http) == {world: {} for world in FLOORS}
            assert counts(http) == [0] * 10
    warnings = [record for record in caplog.records if record.name == "apps.server.fh_server.api"
                and "world sync" in record.getMessage()]
    assert len(warnings) == 1
    assert not warnings[0].exc_info
    assert "synthetic-sensitive-value" not in caplog.text


def test_startup_leaves_sim_disabled_unchanged(seeded, tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(sim_maps, "sync_worlds", lambda *args, **kwargs: calls.append(True))
    config = Settings(seeded["urls"]["app"], seeded["org"], files_root=str(tmp_path / "files"))
    with TestClient(create_app(config), base_url="https://testserver") as http:
        response = http.get(P + "/simulation/worlds", headers=auth(http))
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "SIM_DISABLED"
        assert not calls
        assert counts(http) == [0] * 10
