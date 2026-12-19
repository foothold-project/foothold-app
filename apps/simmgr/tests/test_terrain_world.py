"""만든 지형 세계 (terrain-<sha256 32>): 서버가 FH_SIM_TERRAIN_DIR 에 쓴 spec 을 확인하고, 자식을 띄우기 전에
apps/simagent/terrain-world.mjs (브라우저와 같은 buildTerrain) 로 지도 폴더를 만든다. 거절은 모두 만들기 전이라 관리자를 잠그지 않는다.

Node 는 실제로 부른다 (세계 만들기). 로봇 자식은 test_mujoco_launcher 와 같은 파이썬 대역이다 (MuJoCo · 서버 없음)."""
import asyncio
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from uuid import uuid4

import pytest

from apps.simmgr.service import Manager, SimError
from test_mujoco_launcher import launcher

pytestmark = pytest.mark.skipif(shutil.which('node', path=os.defpath) is None, reason='node 없음')

SPEC = {'schema': 'fh_custom_terrain/1', 'id': 't-test', 'name': '합성 지형', 'size': [8, 6], 'spawn': [-2.5, 0, 0],
        'items': [{'kind': 'ramp', 'x': 1, 'y': 0, 'yaw': 0, 'length': 2, 'width': 1.5, 'h': 0.3}]}


def write_spec(folder, spec=SPEC, data=None):
    data = data if data is not None else json.dumps(spec, sort_keys=True, separators=(',', ':')).encode()
    world_id = 'terrain-' + hashlib.sha256(data).hexdigest()[:32]
    folder.mkdir(exist_ok=True)
    (folder / (world_id + '.json')).write_bytes(data)
    return world_id


def terrain_launcher(tmp_path, monkeypatch):
    cfg, launch = launcher(tmp_path, 'ready')
    cfg = replace(cfg, terrain_dir=str(tmp_path / 'terrains'))
    launch.settings = cfg
    seen, original = {}, subprocess.Popen
    def spy(cmd, **kw):
        if 'FOOTHOLD_AGENT_TOKEN' in kw['env']:  # the robot child, not the terrain build
            seen.update(kw['env'])
        return original(cmd, **kw)
    monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
    return cfg, launch, seen


def test_terrain_world_builds_its_folder_for_the_child_and_removes_it_after(tmp_path, monkeypatch):
    async def run():
        cfg, launch, seen = terrain_launcher(tmp_path, monkeypatch)
        world_id = write_spec(tmp_path / 'terrains')
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        row = await manager.add(world_id, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        assert row['state'] == 'RUNNING' and row['world_id'] == world_id and row['expires_at'] is not None
        folder = Path(seen['FH_SIM_MAPS_DIR'])
        assert seen['FH_SIM_MAP'] == world_id and folder == tmp_path / 'runs' / 'terrains' / world_id
        assert json.loads((folder / 'maps.json').read_text()) == [{'id': world_id, 'name': '합성 지형'}]
        grid = json.loads(Path(seen['FH_SIM_MEDIA_MAP_JSON']).read_text())
        assert (grid['w'], grid['h'], grid['spawn_xyyaw']) == (160, 120, [-2.5, 0, 0])
        assert (folder / world_id / (world_id + '.xml')).read_text().startswith('<mujoco model="custom-terrain">')
        await manager.remove(slot.robot_id, 1)
        assert not folder.exists()
        assert (tmp_path / 'terrains' / (world_id + '.json')).is_file()  # the server's spec stays (restart restore)
        await manager.close()
    asyncio.run(run())


def refused(tmp_path, monkeypatch, world_id, code):
    async def run():
        cfg, launch, seen = terrain_launcher(tmp_path, monkeypatch)
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        with pytest.raises(SimError) as error:
            await manager.add(world_id, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        assert error.value.code == code and launch.children == {} and seen == {}
        assert not manager.failed and manager.runs == {}
        assert not (tmp_path / 'runs' / 'terrains' / world_id).exists()
        # Not latched: an ordinary world still starts afterwards.
        row = await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 2)
        assert row['state'] == 'RUNNING'
        await manager.close()
    asyncio.run(run())


def test_spec_that_fails_validate_terrain_is_refused_before_any_child(tmp_path, monkeypatch):
    world_id = write_spec(tmp_path / 'terrains', {**SPEC, 'spawn': [1, 0, 0]})  # spawn on the ramp
    refused(tmp_path, monkeypatch, world_id, 'SIM_WORLD_INVALID')


def test_changed_spec_bytes_are_refused_by_sha256(tmp_path, monkeypatch):
    world_id = write_spec(tmp_path / 'terrains')
    path = tmp_path / 'terrains' / (world_id + '.json')
    path.write_bytes(path.read_bytes().replace(b'0.3', b'0.4'))
    refused(tmp_path, monkeypatch, world_id, 'SIM_WORLD_INVALID')


def test_symlinked_spec_is_refused(tmp_path, monkeypatch):
    world_id = write_spec(tmp_path / 'elsewhere')
    (tmp_path / 'terrains').mkdir()
    (tmp_path / 'terrains' / (world_id + '.json')).symlink_to(tmp_path / 'elsewhere' / (world_id + '.json'))
    refused(tmp_path, monkeypatch, world_id, 'SIM_WORLD_INVALID')


def test_oversized_spec_is_refused(tmp_path, monkeypatch):
    world_id = write_spec(tmp_path / 'terrains', data=b' ' * 65537)
    refused(tmp_path, monkeypatch, world_id, 'SIM_WORLD_INVALID')


@pytest.mark.parametrize('world_id', ['terrain-' + '0' * 32, 'terrain-' + '0' * 31, 'terrain-../../x'])
def test_missing_or_malformed_terrain_world_is_not_found(tmp_path, monkeypatch, world_id):
    (tmp_path / 'terrains').mkdir()
    refused(tmp_path, monkeypatch, world_id, 'SIM_WORLD_NOT_FOUND')


def test_without_terrain_dir_a_terrain_world_is_not_found(tmp_path, monkeypatch):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        world_id = write_spec(tmp_path / 'terrains')
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        with pytest.raises(SimError) as error:
            await manager.add(world_id, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_WORLD_NOT_FOUND' and launch.children == {}
    asyncio.run(run())


def test_terrain_dir_only_absolute_and_only_for_mujoco(tmp_path):
    cfg, _ = launcher(tmp_path, 'ready')
    assert replace(cfg, terrain_dir=str(tmp_path)).terrain_dir == str(tmp_path)
    with pytest.raises(ValueError):
        replace(cfg, terrain_dir='relative/terrains')
    with pytest.raises(ValueError):
        replace(cfg, terrain_dir=str(tmp_path), local_backend=None)
