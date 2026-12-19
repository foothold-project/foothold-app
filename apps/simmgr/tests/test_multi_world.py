"""World-scoped runs (팀장 12/02 15:20): MuJoCo keeps one run per world, so a robot in 빈 공간 starts while
the factory robots are up. Caps stay manager-wide; native/fake keep the single-world SIM_WORLD_BUSY rule."""
import asyncio
from dataclasses import replace
from pathlib import Path
import subprocess
from uuid import uuid4

import pytest

from apps.simmgr.config import Slot, World
from apps.simmgr.launcher import FakeLauncher
from apps.simmgr.service import Manager, SimError
from apps.simmgr.tests.test_mujoco_launcher import launcher, wait_gone

WORLDS = ('factory_site/f1', 'sim_empty/f1', 'sim_obstacles/f1')


def three_worlds(tmp_path, monkeypatch, count=4, **settings):
    cfg, launch = launcher(tmp_path, 'ready')
    org = next(iter(cfg.slots.values())).org_id
    slots = [Slot(str(uuid4()), org, '/private/key', '/private/replay-' + str(i), 9433 + i) for i in range(count)]
    cfg = replace(cfg, worlds={k: World(k, Path('/nonexistent/mujoco'), Path('/nonexistent/mujoco')) for k in WORLDS},
                  slots={s.robot_id: s for s in slots}, **settings)
    launch.settings = cfg
    maps = {}
    original = subprocess.Popen
    def spy(cmd, **kw):
        child = original(cmd, **kw)
        maps[child.pid] = kw['env']['FH_SIM_MAP']
        return child
    monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
    return cfg, launch, slots, maps


def test_mujoco_robots_in_three_worlds_at_once(tmp_path, monkeypatch):
    async def run():
        cfg, launch, slots, maps = three_worlds(tmp_path, monkeypatch, max_robots=4, max_per_owner=4)
        manager = Manager(cfg, launch)
        owner = str(uuid4())
        rows = []
        for slot, world in zip(slots, ('factory_site/f1', 'factory_site/f1', 'sim_empty/f1', 'sim_obstacles/f1')):
            rows.append(await manager.add(world, slot.robot_id, owner, slot.org_id, 'x' * 32, 1))
        assert [r['state'] for r in rows] == ['RUNNING'] * 4
        assert [r['world_id'] for r in rows] == ['factory_site/f1', 'factory_site/f1', 'sim_empty/f1', 'sim_obstacles/f1']
        assert set(manager.runs) == set(WORLDS)
        # every child got its own world's MuJoCo map
        assert sorted(maps[launch.children[s.robot_id].pid] for s in slots) == \
            ['factory-site', 'factory-site', 'sim-empty', 'sim-obstacles']
        await manager.close()
        assert manager.runs == {} and launch.worlds == {} and launch.children == {}
    asyncio.run(run())


def test_caps_stay_manager_wide_across_worlds(tmp_path, monkeypatch):
    async def run():
        cfg, launch, slots, _ = three_worlds(tmp_path, monkeypatch, max_robots=3, max_per_owner=2)
        manager = Manager(cfg, launch)
        one, two = str(uuid4()), str(uuid4())
        await manager.add('factory_site/f1', slots[0].robot_id, one, slots[0].org_id, 'x' * 32, 1)
        await manager.add('sim_empty/f1', slots[1].robot_id, one, slots[1].org_id, 'x' * 32, 1)
        with pytest.raises(SimError) as error:  # per-owner cap counts every world
            await manager.add('sim_obstacles/f1', slots[2].robot_id, one, slots[2].org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_OWNER_LIMIT'
        await manager.add('sim_obstacles/f1', slots[2].robot_id, two, slots[2].org_id, 'x' * 32, 1)
        with pytest.raises(SimError) as error:  # total cap counts every world
            await manager.add('factory_site/f1', slots[3].robot_id, two, slots[3].org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_ROBOT_LIMIT'
        assert 'sim_obstacles/f1' in manager.runs and len(launch.children) == 3
        await manager.close()
    asyncio.run(run())


def test_last_robot_closes_only_its_world_run(tmp_path, monkeypatch):
    async def run():
        cfg, launch, slots, _ = three_worlds(tmp_path, monkeypatch, max_robots=4, max_per_owner=4)
        manager = Manager(cfg, launch)
        owner = str(uuid4())
        await manager.add('factory_site/f1', slots[0].robot_id, owner, slots[0].org_id, 'x' * 32, 1)
        await manager.add('sim_empty/f1', slots[1].robot_id, owner, slots[1].org_id, 'x' * 32, 1)
        empty_task = manager.runs['sim_empty/f1'].expiry_task
        pid = launch.children[slots[1].robot_id].pid
        await manager.remove(slots[1].robot_id, 1)
        assert wait_gone(pid)
        await asyncio.sleep(0)
        assert set(manager.runs) == {'factory_site/f1'} and set(launch.worlds) == {'factory_site/f1'}
        assert empty_task.cancelled() or empty_task.done()
        rows = await manager.listing(slots[0].org_id)
        assert [(r['world_id'], r['state']) for r in rows] == [('factory_site/f1', 'RUNNING')]
        await manager.close()
    asyncio.run(run())


def test_world_deadline_removes_only_that_world(tmp_path, monkeypatch):
    async def run():
        cfg, launch, slots, _ = three_worlds(tmp_path, monkeypatch, max_robots=4, max_per_owner=4)
        manager = Manager(cfg, launch)
        owner = str(uuid4())
        await manager.add('factory_site/f1', slots[0].robot_id, owner, slots[0].org_id, 'x' * 32, 1)
        await manager.add('sim_empty/f1', slots[1].robot_id, owner, slots[1].org_id, 'x' * 32, 1)
        run_empty = manager.runs['sim_empty/f1']
        run_empty.expiry_task.cancel()
        await manager._expire_at(asyncio.get_running_loop().time(), 'sim_empty/f1')
        assert set(manager.robots) == {slots[0].robot_id} and set(manager.runs) == {'factory_site/f1'}
        assert [r['robot_id'] for r in manager.completions(slots[1].org_id)] == [slots[1].robot_id]
        assert not manager.failed
        await manager.close()
    asyncio.run(run())


def test_keep_world_has_no_deadline(tmp_path, monkeypatch):
    """팀장 12/03 04:03 「하나는 무조건 지형 코스에 띄워 놓는 로봇」: keep_worlds (기본 obstacle_arena · 12/06 옛 지형 코스 자리) 의 몸은 시간 만료가 없다.
    다른 세계는 그대로 runtime_seconds 뒤 만료."""
    async def run():
        cfg, launch, slots, maps = three_worlds(tmp_path, monkeypatch, max_robots=4, max_per_owner=4)
        cfg = replace(cfg, worlds={**cfg.worlds, 'obstacle_arena/f1': World('obstacle_arena/f1', Path('/nonexistent/mujoco'),
                                                                             Path('/nonexistent/mujoco'))})
        launch.settings = cfg
        outside = tmp_path / 'maps-site'   # 장애물 경기장 MuJoCo 월드는 저장소 밖 FH_SIM_MAPS_DIR (운영 maps-site 와 같은 꼴)
        outside.mkdir()
        (outside / 'maps.json').write_text('[{"id": "obstacle-arena", "name": "장애물 경기장"}]')
        launch.base_env['FH_SIM_MAPS_DIR'] = str(outside)
        assert cfg.keep_worlds == ('obstacle_arena',)
        manager = Manager(cfg, launch)
        owner = str(uuid4())
        kept = await manager.add('obstacle_arena/f1', slots[0].robot_id, owner, slots[0].org_id, 'x' * 32, 1)
        other = await manager.add('sim_empty/f1', slots[1].robot_id, owner, slots[1].org_id, 'x' * 32, 1)
        assert maps[launch.children[slots[0].robot_id].pid] == 'obstacle-arena'
        assert kept['expires_at'] is None and kept['remaining_s'] is None
        assert manager.runs['obstacle_arena/f1'].expiry_task is None and manager.runs['obstacle_arena/f1'].deadline is None
        assert other['expires_at'] is not None and other['remaining_s'] is not None
        assert manager.runs['sim_empty/f1'].expiry_task is not None
        listed = {r['robot_id']: r for r in await manager.listing(slots[0].org_id)}
        assert listed[slots[0].robot_id]['expires_at'] is None and listed[slots[0].robot_id]['state'] == 'RUNNING'
        await manager.close()
        assert manager.runs == {}
    asyncio.run(run())


def test_fake_launcher_keeps_single_world_busy():
    async def run():
        org = str(uuid4())
        slots = [Slot(str(uuid4()), org, '/k', '/r' + str(i), 9433 + i) for i in range(2)]
        from apps.simmgr.config import Settings
        cfg = Settings({k: World(k, Path('/p/' + k), Path('/p/m')) for k in ('a', 'b')},
                       {s.robot_id: s for s in slots}, 'x' * 32)
        manager = Manager(cfg, FakeLauncher())
        await manager.add('a', slots[0].robot_id, str(uuid4()), org, 'x' * 32, 1)
        with pytest.raises(SimError) as error:
            await manager.add('b', slots[1].robot_id, str(uuid4()), org, 'x' * 32, 1)
        assert error.value.code == 'SIM_WORLD_BUSY' and list(manager.runs) == ['a']
        await manager.close()
    asyncio.run(run())


def test_non_keep_world_stays_within_contract_at_week_runtime(tmp_path, monkeypatch):
    """Codex 12/06 막음: runtime_seconds 432000 (KEEP 무중단) 에서 KEEP 밖 시뮬을 띄우면 remaining_s 431997 이
    계약 상한 86400 을 넘어 POST 503 · 목록 GET 503 이 났다. KEEP 밖은 하루 상한으로 돌고 응답은 계약을 통과한다."""
    from apps.contracts import models as C
    async def run():
        cfg, launch, slots, maps = three_worlds(tmp_path, monkeypatch, max_robots=4, max_per_owner=4)
        cfg = replace(cfg, runtime_seconds=432000)
        launch.settings = cfg
        manager = Manager(cfg, launch)
        owner = str(uuid4())
        other = await manager.add('sim_empty/f1', slots[1].robot_id, owner, slots[1].org_id, 'x' * 32, 1)
        assert 0 < other['remaining_s'] <= 86400
        C.SimRobot.model_validate(other)
        rows = await manager.listing(slots[1].org_id)
        assert [r['robot_id'] for r in rows] == [slots[1].robot_id]
        for row in rows:
            C.SimRobot.model_validate(row)
        await manager.close()
    asyncio.run(run())
