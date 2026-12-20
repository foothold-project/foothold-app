"""MujocoLauncher: a real child process per robot; RUNNING only after the agent says it reached the server.

The child here is a plain Python stand-in for ``python -m foothold_agent.mujoco_bridge``
(no Node, MuJoCo, server or robot). It follows the same readiness contract:
write its own pid to FH_SIM_READY_FILE after the server connection opens.
"""
import asyncio
import json
from dataclasses import replace
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import uuid4

import pytest

from apps.simmgr.config import Settings, Slot, World
from apps.simmgr.launcher import FakeLauncher
from apps.simmgr.mujoco_launcher import MujocoLauncher
from apps.simmgr.service import Manager, SimError

FAKE_AGENT = r'''
import os, signal, subprocess, sys, time
mode, delay = sys.argv[1], float(sys.argv[2])
ready = os.environ['FH_SIM_READY_FILE']
assert os.environ['FOOTHOLD_AGENT_TOKEN'] and os.environ['FH_SIM_MAP']
if mode == 'stubborn':
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
# Grandchild like the Node physics child; it must not outlive remove().
kid = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])
open(os.path.join(os.path.dirname(ready), 'grandchild.pid'), 'w').write(str(kid.pid))
time.sleep(delay)
if mode == 'die':
    sys.exit(3)
if mode in ('ready', 'stubborn', 'die_after'):
    tmp = ready + '.tmp'
    open(tmp, 'w').write(str(os.getpid()))
    os.replace(tmp, ready)
if mode == 'die_after':
    time.sleep(.3)
    sys.exit(4)
while True:
    time.sleep(.05)
'''


def settings(tmp_path):
    org = str(uuid4())
    slots = [Slot(str(uuid4()), org, '/private/key', '/private/replay-' + str(i), 9433 + i) for i in range(2)]
    return Settings({'collapsed-house-v2': World('collapsed-house-v2', Path('/private/a.sdf'), Path('/private/a.yaml'))},
                    {s.robot_id: s for s in slots}, 'x' * 32, run_dir=str(tmp_path / 'runs'),
                    local_backend='mujoco')


def launcher(tmp_path, mode, delay=0.0, **kw):
    script = tmp_path / 'fake_agent.py'
    script.write_text(FAKE_AGENT)
    cfg = settings(tmp_path)
    kw.setdefault('ready_timeout', 5)
    kw.setdefault('stop_timeout', 1)
    return cfg, MujocoLauncher(cfg, command=[sys.executable, str(script), mode, str(delay)],
                               env={'FH_SIM_SRC': str(tmp_path)}, **kw)


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    # A zombie still answers kill(0); it is gone for our purpose once reaped or Z.
    try:
        return Path(f'/proc/{pid}/stat').read_text().split(')')[-1].split()[0] != 'Z'
    except OSError:
        return False


def wait_gone(pid, seconds=3):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if not alive(pid):
            return True
        time.sleep(.02)
    return False


def add(manager, cfg, owner=None):
    slot = next(iter(cfg.slots.values()))
    return slot, manager.add('collapsed-house-v2', slot.robot_id, owner or str(uuid4()), slot.org_id, 'x' * 32, 1)


def test_running_only_after_child_readiness(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready', delay=.6)
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        task = asyncio.create_task(pending)
        await asyncio.sleep(.3)
        early = await manager.listing(slot.org_id)
        assert [r['state'] for r in early] == ['STARTING']
        pid = launch.children[slot.robot_id].pid
        assert alive(pid)
        started = time.monotonic()
        row = await task
        assert time.monotonic() - started >= .2
        assert row['state'] == 'RUNNING' and row['launcher'] == 'mujoco-local'
        assert [r['state'] for r in await manager.listing(slot.org_id)] == ['RUNNING']
        await manager.close()
    asyncio.run(run())


def test_child_exit_before_readiness_is_not_running(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'die', delay=.2)
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        with pytest.raises(RuntimeError):
            await pending
        assert [r['state'] for r in await manager.listing(slot.org_id)] == ['ERROR']
    asyncio.run(run())


def test_child_death_after_running_leaves_running(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'die_after')
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        assert (await pending)['state'] == 'RUNNING'
        await asyncio.sleep(.8)
        rows = await manager.listing(slot.org_id)
        assert [r['state'] for r in rows] == ['ERROR']
        # A dead child is cleaned and reaped; the slot is free again.
        assert await manager.remove(slot.robot_id, 1) is False
        assert await manager.listing(slot.org_id) == []
        await manager.close()
    asyncio.run(run())


def test_readiness_timeout_is_not_running_and_child_is_reaped(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'never', ready_timeout=.5)
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        started = time.monotonic()
        with pytest.raises(RuntimeError):
            await pending
        assert time.monotonic() - started < 4
        assert [r['state'] for r in await manager.listing(slot.org_id)] == ['ERROR']
        grandchild = int((Path(cfg.run_dir) / slot.robot_id / 'grandchild.pid').read_text())
        assert wait_gone(grandchild)
        # Failed start: the owner's DELETE is the confirmed cleanup that frees the manager.
        assert await manager.remove(slot.robot_id, 1) is False
        with pytest.raises(SimError) as error:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_GENERATION_STALE'  # fenced generation, not SIM_UNAVAILABLE
    asyncio.run(run())


@pytest.mark.parametrize('mode', ['ready', 'stubborn'])
def test_remove_kills_child_and_grandchild_by_pid(tmp_path, mode):
    async def run():
        cfg, launch = launcher(tmp_path, mode, stop_timeout=.5)
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        assert (await pending)['state'] == 'RUNNING'
        pid = launch.children[slot.robot_id].pid
        grandchild = int((Path(cfg.run_dir) / slot.robot_id / 'grandchild.pid').read_text())
        assert alive(pid) and alive(grandchild)
        assert await manager.remove(slot.robot_id, 1) is False
        assert not alive(pid) and wait_gone(grandchild)
        assert slot.robot_id not in launch.children
        assert not (Path(cfg.run_dir) / slot.robot_id / 'ready').exists()
        await manager.close()
    asyncio.run(run())


def test_ready_file_from_another_pid_is_not_readiness(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'never', ready_timeout=.6)
        slot = next(iter(cfg.slots.values()))
        folder = Path(cfg.run_dir) / slot.robot_id
        folder.mkdir(parents=True)
        (folder / 'ready').write_text('1')  # stale file: launcher must start fresh
        manager = Manager(cfg, launch)
        with pytest.raises(RuntimeError):
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
    asyncio.run(run())


def test_unknown_mujoco_map_is_rejected_before_any_process(tmp_path):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        # warehouse/f1 now maps to the MuJoCo 'warehouse' map; an id not in mobile/sim/maps.json is refused.
        cfg = replace(cfg, worlds={'nowhere/f1': World('nowhere/f1', Path('/p/a'), Path('/p/b'))})
        launch.settings = cfg
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        with pytest.raises(SimError) as error:
            await manager.add('nowhere/f1', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_WORLD_INVALID' and launch.children == {}
    asyncio.run(run())


def test_fake_launcher_still_prepared(tmp_path):
    async def run():
        cfg = replace(settings(tmp_path), local_backend=None)
        manager = Manager(cfg)
        assert isinstance(manager.launcher, FakeLauncher)
        slot, pending = add(manager, cfg)
        row = await pending
        assert row['state'] == 'PREPARED' and row['launcher'] == 'fake'
    asyncio.run(run())


def test_settings_choose_mujoco_backend_and_reject_with_native(tmp_path, monkeypatch):
    monkeypatch.setenv('FH_SIM_SRC', str(tmp_path))
    cfg = settings(tmp_path)
    assert isinstance(Manager(cfg).launcher, MujocoLauncher)
    with pytest.raises(ValueError):
        replace(cfg, local_backend='gazebo')
    with pytest.raises(ValueError):
        replace(cfg, local_backend='mujoco', real=True, runtime_seconds=300, source='s', ros_setup='r')


def test_mujoco_map_name_drops_spawn_floor_and_uses_dashes():
    """Server catalog keys for connected worlds carry the spawn floor (plant_a/l1); mobile/sim maps.json uses plant-a."""
    from apps.simmgr.mujoco_launcher import mujoco_map
    assert mujoco_map('plant_a/l1') == 'plant-a'
    assert mujoco_map('plant_a') == 'plant-a'
    assert mujoco_map('collapsed-house-v2') == 'collapsed-house-v2'


def test_plant_a_server_map_bindings_reach_the_mujoco_agent(tmp_path):
    """plant_a: the server's approved SIMULATION bindings must reach the agent env (server run.start path)."""
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        cfg = replace(cfg, worlds={'plant_a/l1': World('plant_a/l1', Path('/p/a'), Path('/p/b'))})
        launch.settings = cfg
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        bindings = [dict(world_id='plant_a', ros_floor_id='l1', floor_id=str(uuid4()), map_version_id=str(uuid4()),
                         image_sha256='a' * 64, source_pgm_sha256='b' * 64)]
        seen = {}
        original = launch.add
        async def spy(s, credentials):
            seen.update(credentials)
            return await original(s, credentials)
        launch.add = spy
        await manager.add('plant_a', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1, 'l1', bindings)
        assert list(seen['map_bindings']) == bindings
        await manager.close()
    asyncio.run(run())


@pytest.mark.parametrize('world', ['sim_empty', 'sim_obstacles', 'sim_empty/f1'])
def test_environment_world_bindings_reach_the_mujoco_agent(tmp_path, world):
    """빈 공간 · 장애물: 서버 승인 판이 에이전트까지 가야 지도 위 위치가 나온다 (빠지면 factory_site 11/28 처럼 null)."""
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        cfg = replace(cfg, worlds={world: World(world, Path('/p/a'), Path('/p/b'))})
        launch.settings = cfg
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        bindings = [dict(world_id=world.partition('/')[0], ros_floor_id='f1', floor_id=str(uuid4()),
                         map_version_id=str(uuid4()), image_sha256='a' * 64, source_pgm_sha256='b' * 64)]
        seen = {}
        original = launch.add
        async def spy(s, credentials):
            seen.update(credentials)
            return await original(s, credentials)
        launch.add = spy
        await manager.add(world, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1, None, bindings)
        assert list(seen['map_bindings']) == bindings
        await manager.close()
    asyncio.run(run())


@pytest.mark.parametrize('count, backend, ok', [(8, 'mujoco', True), (9, 'mujoco', False), (3, None, False), (2, None, True)])
def test_robot_cap_eight_for_mujoco_two_otherwise(tmp_path, count, backend, ok):
    org = str(uuid4())
    slots = {s.robot_id: s for s in (Slot(str(uuid4()), org, '/k', f'/r{i}', 9433 + i) for i in range(count))}
    make = lambda: Settings({'collapsed-house-v2': World('collapsed-house-v2', Path('/a'), Path('/b'))}, slots, 'x' * 32,
                            run_dir=str(tmp_path), local_backend=backend, max_robots=count)
    if ok:
        assert make().max_robots == count
    else:
        with pytest.raises(ValueError):
            make()


def test_owner_limit_default_one_robot(tmp_path):
    async def run():
        cfg = replace(settings(tmp_path), local_backend=None)
        manager = Manager(cfg)
        owner = str(uuid4())
        a, b = list(cfg.slots.values())[:2]
        await manager.add('collapsed-house-v2', a.robot_id, owner, a.org_id, 'x' * 32, 1)
        with pytest.raises(SimError) as error:
            await manager.add('collapsed-house-v2', b.robot_id, owner, b.org_id, 'x' * 32, 1)
        assert error.value.code == 'SIM_OWNER_LIMIT'
    asyncio.run(run())


def test_owner_limit_two_for_local_demo_then_refused(tmp_path):
    """demo-day 11/28 (app-design-lx 12:41): MuJoCo local may let one person hold several robots; above it refused."""
    async def run():
        org = str(uuid4())
        slots = {s.robot_id: s for s in (Slot(str(uuid4()), org, '/k', f'/r{i}', 9433 + i) for i in range(3))}
        cfg = Settings({'collapsed-house-v2': World('collapsed-house-v2', Path('/a'), Path('/b'))}, slots, 'x' * 32,
                       run_dir=str(tmp_path), local_backend='mujoco', max_robots=3, max_per_owner=2)
        manager = Manager(cfg, FakeLauncher())  # owner rule only; no child process
        owner = str(uuid4())
        a, b, c = slots.values()
        await manager.add('collapsed-house-v2', a.robot_id, owner, org, 'x' * 32, 1)
        await manager.add('collapsed-house-v2', b.robot_id, owner, org, 'x' * 32, 1)
        with pytest.raises(SimError) as error:
            await manager.add('collapsed-house-v2', c.robot_id, owner, org, 'x' * 32, 1)
        assert error.value.code in ('SIM_OWNER_LIMIT', 'SIM_CAPACITY')
    asyncio.run(run())


@pytest.mark.parametrize('per_owner, backend, ok', [(3, 'mujoco', True), (8, 'mujoco', True), (9, 'mujoco', False),
                                                     (0, 'mujoco', False), (2, None, False), (1, None, True)])
def test_owner_limit_above_one_only_for_mujoco_local(tmp_path, per_owner, backend, ok):
    org = str(uuid4())
    slots = {s.robot_id: s for s in (Slot(str(uuid4()), org, '/k', f'/r{i}', 9433 + i) for i in range(2))}
    make = lambda: Settings({'collapsed-house-v2': World('collapsed-house-v2', Path('/a'), Path('/b'))}, slots, 'x' * 32,
                            run_dir=str(tmp_path), local_backend=backend, max_per_owner=per_owner)
    if ok:
        assert make().max_per_owner == per_owner
    else:
        with pytest.raises(ValueError):
            make()


def test_step_stats_file_only_when_asked(tmp_path, monkeypatch):
    """Measurement tap (policy step wall time) goes to the slot folder only with FH_SIM_STEP_STATS=1."""
    async def run(flag):
        (tmp_path / flag).mkdir()
        cfg, launch = launcher(tmp_path / flag, 'ready')
        launch.base_env = {**launch.base_env, **({'FH_SIM_STEP_STATS': '1'} if flag == 'on' else {})}
        seen = {}
        original = subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        slot, pending = add(manager, cfg)
        await pending
        await manager.close()
        return seen.get('FH_SIM_STEP_STATS'), slot
    path, slot = asyncio.run(run('on'))
    assert path is not None and path.endswith(slot.robot_id + '/step-stats.jsonl')
    assert asyncio.run(run('off'))[0] is None


def test_factory_site_map_name_is_listed_and_neighbours_are_refused(tmp_path):
    """공장 터: 서버 키 factory_site/f1 -> MuJoCo 지도 factory-site (maps.json 에 있음). 비슷한 이름은 목록에 없어 거절."""
    from apps.simmgr.mujoco_launcher import mujoco_map, mujoco_maps
    assert mujoco_map('factory_site/f1') == 'factory-site' and 'factory-site' in mujoco_maps()

    async def run():
        _, launch = launcher(tmp_path, 'ready')
        await launch.start_world(World('factory_site/f1', Path('/p/a'), Path('/p/b')))
        assert launch.world.id == 'factory_site/f1'
        for key in ('factory_site_x/f1', 'factory/f1', 'site/f1'):
            cfg, launch = launcher(tmp_path, 'ready')
            cfg = replace(cfg, worlds={key: World(key, Path('/p/a'), Path('/p/b'))})
            launch.settings = cfg
            manager = Manager(cfg, launch)
            slot = next(iter(cfg.slots.values()))
            with pytest.raises(SimError) as error:
                await manager.add(key, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
            assert error.value.code == 'SIM_WORLD_INVALID' and launch.children == {}
    asyncio.run(run())


def spawn_world(tmp_path, monkeypatch):
    """저장소 worlds.json 자리 (WORLDS) 에 3 x 2 칸 0.5 m 지도: 가운데 윗줄 한 칸만 막힘 (원점 (0, 0), 위가 0 행).
    카탈로그 World 의 map_file 은 local_up 처럼 없는 자리: 시작 자리 검사는 그것을 읽지 않는다."""
    from apps.server.fh_server.map_files import gray_png
    root = tmp_path / 'worlds'
    (root / 'tiny/maps').mkdir(parents=True)
    (root / 'tiny/maps/m.png').write_bytes(gray_png(3, 2, bytes([254, 0, 254, 254, 254, 254])))
    (root / 'tiny/maps/m.yaml').write_text('image: m.png\nresolution: 0.5\norigin: [0.0, 0.0, 0.0]\nnegate: 0\n'
                                           'occupied_thresh: 0.65\nfree_thresh: 0.196\nmode: trinary\n')
    (root / 'worlds.json').write_text(json.dumps({'worlds': {'collapsed-house-v2/f1': {
        'world_id': 'collapsed-house-v2', 'gt_map': 'tiny/maps/m.yaml'}}}))
    monkeypatch.setattr('apps.simmgr.mujoco_launcher.WORLDS', root)
    return World('collapsed-house-v2', Path('/nonexistent/mujoco'), Path('/nonexistent/mujoco'))


def spawn_env(tmp_path, monkeypatch, spawns, **add):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        slot = next(iter(cfg.slots.values()))
        cfg = replace(cfg, worlds={'collapsed-house-v2': spawn_world(tmp_path, monkeypatch)},
                      slots={**cfg.slots, slot.robot_id: replace(slot, spawns=spawns)})
        launch.settings = cfg
        seen = {}
        original = subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1, **add)
        finally:
            await manager.close()
        return seen
    return asyncio.run(run())


def test_sim_objects_reach_the_child_as_boxes(tmp_path, monkeypatch):
    """23 시뮬 물체: 서버가 보낸 상자 (SimPlacedObject) 는 FH_SIM_OBJECTS 로 (apps/simagent/objects.mjs), 없으면 키 없음."""
    (tmp_path / 'a').mkdir(); (tmp_path / 'b').mkdir()
    box = dict(id='pump', name='새 펌프', x=2.0, y=-1.0, yaw=0.3, sx=1.2, sy=0.8, h=1.5, z=0.0)
    seen = spawn_env(tmp_path / 'a', monkeypatch, None, objects=[box])
    assert json.loads(seen['FH_SIM_OBJECTS']) == [dict(x=2.0, y=-1.0, z=0.0, yaw=0.3, sx=1.2, sy=0.8, h=1.5)]
    assert 'FH_SIM_OBJECTS' not in spawn_env(tmp_path / 'b', monkeypatch, None)


def test_terrain_objects_carry_their_shape(tmp_path, monkeypatch):
    """지도 편집 「지형 추가」 의 계단 · 경사 (이름 「계단 n」 · 「경사 n」) 는 kind 를 함께 넘김 (objects.mjs 가 그 모양으로 세움)."""
    st = dict(id='s', name='계단 1', x=1.0, y=0.0, yaw=0.0, sx=2.5, sy=1.2, h=0.6, z=0.0)
    rp = dict(id='r', name='경사 2', x=3.0, y=0.0, yaw=0.0, sx=2.0, sy=1.2, h=0.3, z=0.0)
    seen = spawn_env(tmp_path, monkeypatch, None, objects=[st, rp])
    assert [o.get('kind') for o in json.loads(seen['FH_SIM_OBJECTS'])] == ['stairs', 'ramp']


def test_slot_without_spawn_keeps_the_world_spawn(tmp_path, monkeypatch):
    assert 'FH_SIM_SPAWN' not in spawn_env(tmp_path, monkeypatch, None)


def test_slot_without_map_bindings_still_gets_its_robot_id(tmp_path, monkeypatch):
    """11/29: robot id is the per-robot thermal key; without it every slot would share seed:0."""
    seen = spawn_env(tmp_path, monkeypatch, None)
    assert 'FH_SIM_MAP_BINDINGS' not in seen
    assert seen['FH_SIM_ROBOT_ID'] and seen['FH_SIM_ROBOT_ID'] != seen.get('FH_SIM_ORG_ID')


def weak_env(tmp_path, monkeypatch, setting):
    """One slot started with FH_SIM_WEAK_JOINTS = setting(robot id of that slot)."""
    from apps.simmgr.mujoco_launcher import weak_joints
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        slot = next(iter(cfg.slots.values()))
        launch.weak = weak_joints(setting(slot.robot_id))
        seen, original = {}, subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        finally:
            await manager.close()
        return slot.robot_id, seen
    return asyncio.run(run())


def test_weak_joint_only_for_the_named_robot(tmp_path, monkeypatch):
    """11/29 demo weak joint: FH_SIM_WEAK_JOINTS names robots; only that slot's child gets FH_SIM_WEAK_JOINT."""
    from apps.simmgr.mujoco_launcher import weak_joints
    for name, setting, want in (('none', lambda r: None, None), ('named', lambda r: f'{r}:warn,other-robot:caution', 'warn'),
                                ('caution', lambda r: f'other-robot:warn,{r}:caution', 'caution'),
                                ('other', lambda r: 'other-robot:warn', None)):
        (tmp_path / name).mkdir()
        robot, seen = weak_env(tmp_path / name, monkeypatch, setting)
        assert seen['FH_SIM_ROBOT_ID'] == robot and seen.get('FH_SIM_WEAK_JOINT') == want, name
        assert 'FH_SIM_WEAK_JOINTS' not in seen
    assert weak_joints(None) == {} and weak_joints('') == {}
    assert weak_joints(' a:warn , b:caution ') == {'a': 'warn', 'b': 'caution'}
    for bad in ('a', 'a:danger', ':warn', 'a:warn,a:caution', 'a:WARN'):
        with pytest.raises(ValueError):
            weak_joints(bad)


def fixed_env(tmp_path, monkeypatch, named):
    """One slot started with FH_SIM_FIXED_ROBOTS = named(robot id of that slot)."""
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        slot = next(iter(cfg.slots.values()))
        launch.fixed = frozenset(named(slot.robot_id))
        seen, original = {}, subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        finally:
            await manager.close()
        return seen
    return asyncio.run(run())


def test_fixed_flag_only_for_the_named_fixed_sims(tmp_path, monkeypatch):
    """12/07 ame2-why §6-1: FH_SIM_FIXED_ROBOTS names the fixed sims; only those children get FH_SIM_FIXED=1."""
    from apps.simmgr.mujoco_launcher import MujocoLauncher
    for name, named, want in (('named', lambda r: {r, 'other'}, '1'), ('other', lambda r: {'other'}, None), ('none', lambda r: (), None)):
        (tmp_path / name).mkdir()
        seen = fixed_env(tmp_path / name, monkeypatch, named)
        assert seen.get('FH_SIM_FIXED') == want, name
        assert 'FH_SIM_FIXED_ROBOTS' not in seen
    cfg, _ = launcher(tmp_path / 'named', 'ready')
    got = MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path), 'FH_SIM_FIXED_ROBOTS': ' a , b,,'})
    assert got.fixed == {'a', 'b'}
    assert MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path)}).fixed == frozenset()


def test_weak_joints_setting_is_read_from_the_simmgr_environment(tmp_path):
    from apps.simmgr.mujoco_launcher import MujocoLauncher
    cfg = settings(tmp_path)
    assert MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path), 'FH_SIM_WEAK_JOINTS': 'r1:caution'}).weak == {'r1': 'caution'}
    with pytest.raises(ValueError):
        MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path), 'FH_SIM_WEAK_JOINTS': 'r1:hot'})


def test_slot_spawn_reaches_the_child_environment(tmp_path, monkeypatch):
    seen = spawn_env(tmp_path, monkeypatch, {'collapsed-house-v2': (0.25, 0.25, 1.5)})
    assert seen['FH_SIM_SPAWN'] == '0.25,0.25,1.5'


def test_spawn_for_another_world_is_not_used(tmp_path, monkeypatch):
    """공장 터 값을 가진 로봇이 다른 세계로 들어가면 칸을 쓰지 않는다 (막힌 값이어도 그 세계 검사에 가지 않음)."""
    seen = spawn_env(tmp_path, monkeypatch, {'factory_site/f1': (0.75, 0.75, 0.0)})
    assert 'FH_SIM_SPAWN' not in seen


@pytest.mark.parametrize('spawn', [(0.75, 0.75, 0.0),            # 막힌 칸 (가운데 윗줄)
                                   (1.6, 0.25, 0.0), (0.25, -0.1, 0.0),   # 지도 밖
                                   (float('nan'), 0.25, 0.0), (0.25, 0.25)])
def test_blocked_outside_or_malformed_spawn_is_refused_before_any_process(tmp_path, monkeypatch, spawn):
    with pytest.raises(Exception) as caught:
        spawn_env(tmp_path, monkeypatch, {'collapsed-house-v2': spawn})
    assert '시작 자리' in str(caught.value)


def test_spawn_world_without_a_repository_map_is_refused(tmp_path, monkeypatch):
    with pytest.raises(Exception) as caught:
        async def run():
            cfg, launch = launcher(tmp_path, 'ready')
            spawn_world(tmp_path, monkeypatch)
            slot = next(iter(cfg.slots.values()))
            cfg = replace(cfg, worlds={'warehouse': World('warehouse', Path('/x'), Path('/x'))},
                          slots={**cfg.slots, slot.robot_id: replace(slot, spawns={'warehouse': (1.0, 1.0, 0.0)})})
            launch.settings = cfg
            monkeypatch.setattr('apps.simmgr.mujoco_launcher.mujoco_maps', lambda: {'warehouse'})
            manager = Manager(cfg, launch)
            try:
                await manager.add('warehouse', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
            finally:
                await manager.close()
        asyncio.run(run())
    assert '시작 자리' in str(caught.value)


def test_factory_site_bindings_and_single_floor_reach_the_mujoco_agent(tmp_path, monkeypatch):
    """factory_site/f1 on the local MuJoCo backend (11/28 15:35, location null after the move): the server's
    approved SIMULATION binding reaches the agent env, and with no spawn_floor_id (one-floor world) the one
    binding's ros_floor_id becomes FH_SIM_SPAWN_FLOOR (the agent default 'l1' would match nothing)."""
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        cfg = replace(cfg, worlds={'factory_site/f1': World('factory_site/f1', Path('/p/a'), Path('/p/b'))})
        launch.settings = cfg
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        bindings = [dict(world_id='factory_site', ros_floor_id='f1', floor_id=str(uuid4()), map_version_id=str(uuid4()),
                         image_sha256='a' * 64, source_pgm_sha256='b' * 64)]
        seen = {}
        original = subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        try:
            await manager.add('factory_site/f1', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1, None, bindings)
        finally:
            await manager.close()
        assert json.loads(seen['FH_SIM_MAP_BINDINGS']) == bindings
        assert seen['FH_SIM_SPAWN_FLOOR'] == 'f1'
    asyncio.run(run())


def vitals_env(tmp_path, monkeypatch, vitals, base=None):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        if base:
            launch.base_env = {**launch.base_env, **base}
        seen, original = {}, subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1,
                              vitals=vitals)
        finally:
            await manager.close()
        return seen
    return asyncio.run(run())


def test_same_body_restart_vitals_reach_the_child_environment(tmp_path, monkeypatch):
    """11/29 재기동: 서버가 보낸 마지막 배터리 · 관절 온도 · 쉰 시간이 그 몸의 환경으로만 간다."""
    joints = [52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, None]
    seen = vitals_env(tmp_path, monkeypatch, {'battery_soc': 73.25, 'joint_temp_c': joints, 'rest_s': 600.5},
                      base={'FH_SIM_BATTERY_START': '100'})
    assert seen['FH_SIM_BATTERY_START'] == '73.25'
    assert seen['FH_SIM_JOINT_TEMP_START'] == '52,51,50,49,48,47,46,45,44,43,42,'
    assert seen['FH_SIM_REST_S'] == '600.5'


def test_no_vitals_keeps_the_configured_start(tmp_path, monkeypatch):
    seen = vitals_env(tmp_path, monkeypatch, None, base={'FH_SIM_BATTERY_START': '90'})
    assert seen['FH_SIM_BATTERY_START'] == '90'
    assert 'FH_SIM_JOINT_TEMP_START' not in seen and 'FH_SIM_REST_S' not in seen
    # battery unknown, joints known: battery stays the configured start, never invented
    (tmp_path / 'b').mkdir()
    seen = vitals_env(tmp_path / 'b', monkeypatch, {'battery_soc': None, 'joint_temp_c': [40] * 12, 'rest_s': 0})
    assert 'FH_SIM_BATTERY_START' not in seen and seen['FH_SIM_JOINT_TEMP_START'] == ','.join(['40'] * 12)


def test_demo_clock_and_start_battery_only_for_named_robots(tmp_path, monkeypatch):
    """mai 11/30 21:05: FH_SIM_TIME_SCALES · FH_SIM_BATTERY_STARTS name demo robots; only those slots get
    FH_SIM_TIME_SCALE (child --time-scale) · FH_SIM_BATTERY_START. A same-body restart (vitals) keeps its own battery."""
    from apps.simmgr.mujoco_launcher import robot_numbers
    assert robot_numbers(None, 'X', 1, 120) == {} and robot_numbers(' a:30 , b:1 ', 'X', 1, 120) == {'a': 30.0, 'b': 1.0}
    for bad in ('a', 'a:0', 'a:121', ':3', 'a:3,a:4', 'a:x'):
        with pytest.raises(ValueError):
            robot_numbers(bad, 'X', 1, 120)

    async def run(named):
        cfg, launch = launcher(tmp_path, 'ready')
        slot = next(iter(cfg.slots.values()))
        launch.time_scale = {slot.robot_id: 30.0} if named else {'other': 30.0}
        launch.battery_start = {slot.robot_id: 55.0} if named else {}
        seen, original = {}, subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        finally:
            await manager.close()
        return seen
    seen = asyncio.run(run(True))
    assert seen['FH_SIM_TIME_SCALE'] == '30.0' and seen['FH_SIM_BATTERY_START'] == '55.0'
    seen = asyncio.run(run(False))
    assert 'FH_SIM_TIME_SCALE' not in seen and 'FH_SIM_BATTERY_START' not in seen
    from apps.simmgr.mujoco_launcher import MujocoLauncher
    got = MujocoLauncher(settings(tmp_path), env={'FH_SIM_SRC': str(tmp_path), 'FH_SIM_TIME_SCALES': 'r1:30', 'FH_SIM_BATTERY_STARTS': 'r1:85'})
    assert got.time_scale == {'r1': 30.0} and got.battery_start == {'r1': 85.0}


def test_same_world_slots_share_one_peer_folder_and_remove_clears_own_pose(tmp_path, monkeypatch):
    """같은 세계 다른 로봇 보이기 (apps/simagent/peers.mjs): 슬롯마다 같은 세계 폴더 · 자기 id · 몸 수 (슬롯 수 − 1)."""
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        seen = []
        original = subprocess.Popen
        def spy(cmd, **kw):
            seen.append(dict(kw['env']))
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        a, b = list(cfg.slots.values())
        await manager.add('collapsed-house-v2', a.robot_id, str(uuid4()), a.org_id, 'x' * 32, 1)
        await manager.add('collapsed-house-v2', b.robot_id, str(uuid4()), b.org_id, 'x' * 32, 1)
        folder = Path(seen[0]['FH_SIM_PEERS_DIR'])
        assert folder == Path(seen[1]['FH_SIM_PEERS_DIR']) and folder.is_dir()
        assert folder.stat().st_mode & 0o777 == 0o700
        assert [e['FH_SIM_PEER_ID'] for e in seen] == [a.robot_id, b.robot_id]
        assert [e['FH_SIM_PEER_BODIES'] for e in seen] == ['1', '1']
        (folder / f'{a.robot_id}.json').write_text('{}')  # the child's own pose file
        await manager.remove(a.robot_id, 1)
        assert not (folder / f'{a.robot_id}.json').exists()
        await manager.close()
        return folder
    folder = asyncio.run(run())
    assert 'collapsed-house-v2' in folder.name


def test_peer_folder_is_per_world(tmp_path):
    cfg, launch = launcher(tmp_path, 'ready')
    w = lambda i: World(i, Path('/x'), Path('/y'))
    assert launch.peers_dir(w('plant_a/l1'), 'o1') != launch.peers_dir(w('plant_a/l2'), 'o1')
    assert launch.peers_dir(w('a_b/c'), 'o1') != launch.peers_dir(w('a/b_c'), 'o1')
    assert launch.peers_dir(w('plant_a/l1'), 'o1') != launch.peers_dir(w('plant_a/l1'), 'o2')  # another org never shares
    assert launch.peers_dir(w('x'), 'a/b') != launch.peers_dir(w('b/x'), 'a')


def test_maps_dir_outside_the_repository_lists_its_maps_and_reaches_the_child(tmp_path, monkeypatch):
    """장애물 경기장 (11/29): 큰 높이장은 저장소 밖 FH_SIM_MAPS_DIR (maps.json + <id>/) 에 둔다. 그 목록의 지도만
    더 받아들이고, 값은 아이 환경으로 그대로 간다. 목록에 없는 이름 · 그 폴더 없이는 예전처럼 거절."""
    extra = tmp_path / 'sim_worlds'
    extra.mkdir()
    (extra / 'maps.json').write_text(json.dumps([{'id': 'obstacle-arena', 'name': '장애물 경기장'}]))

    async def run(env_extra, key):
        folder = tmp_path / key.replace('/', '_')
        folder.mkdir(exist_ok=True)
        cfg, launch = launcher(folder, 'ready')
        launch = MujocoLauncher(cfg, command=launch.command, env={'FH_SIM_SRC': str(tmp_path), **env_extra},
                                ready_timeout=5, stop_timeout=1)
        cfg = replace(cfg, worlds={key: World(key, Path('/nonexistent/mujoco'), Path('/nonexistent/mujoco'))})
        launch.settings = cfg
        seen = {}
        original = subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        try:
            await manager.add(key, slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1)
        finally:
            await manager.close()
        return seen

    seen = asyncio.run(run({'FH_SIM_MAPS_DIR': str(extra)}, 'obstacle_arena'))
    assert seen['FH_SIM_MAP'] == 'obstacle-arena' and seen['FH_SIM_MAPS_DIR'] == str(extra)
    for env_extra, key in (({}, 'obstacle_arena'), ({'FH_SIM_MAPS_DIR': str(extra)}, 'obstacle_arena_x'),
                           ({'FH_SIM_MAPS_DIR': str(tmp_path / 'missing')}, 'obstacle_arena')):
        with pytest.raises(SimError) as error:
            asyncio.run(run(env_extra, key))
        assert error.value.code == 'SIM_WORLD_INVALID'
    # 저장소 목록 지도는 그 폴더가 있어도 그대로
    assert asyncio.run(run({'FH_SIM_MAPS_DIR': str(extra)}, 'factory_site/f1'))['FH_SIM_MAP'] == 'factory-site'


def test_obstacle_arena_fleet_spawns_pass_the_repository_map_and_walls_are_refused():
    """장애물 경기장 로봇마다 출발 자리 (import_arena fleet_spawns: 출발점 줄 2 m 간격 8 자리) 는 저장소 SIM 판
    (obstacle_arena/maps/f1.yaml) 의 빈 칸이라 그대로 가고, 벽 · 금지 칸은 거절된다."""
    from apps.simmgr.mujoco_launcher import spawn_arg
    world = World('obstacle_arena/f1', Path('/nonexistent/mujoco'), Path('/nonexistent/mujoco'))
    spots = [[63.5 + 2.0 * ((k + 1) // 2) * (1 if k % 2 else -1), -83.0, 1.5708] for k in range(8)]
    assert sorted(s[0] for s in spots) == [57.5, 59.5, 61.5, 63.5, 65.5, 67.5, 69.5, 71.5]
    for spot in spots:
        assert spawn_arg(world, spot) == f'{spot[0]!r},-83.0,1.5708'
    for blocked in ([26.0, -71.0, 0.0], [116.0, -71.0, 0.0]):   # oa-34 좁은 통로 벽 · 관제 · 충전 칸
        with pytest.raises(Exception) as caught:
            spawn_arg(world, blocked)
        assert '빈 칸이 아님' in str(caught.value)


def test_terrain_course_body_starts_full_not_from_saved_vitals(tmp_path, monkeypatch):
    """FIX-LIST 13: 지형 코스 시뮬 (충전 일정 없음) 은 저장된 배터리 0 대신 가득 찬 배터리로 뜬다. 다른 월드는 vitals 그대로."""
    import apps.simmgr.mujoco_launcher as L
    monkeypatch.setattr(L, 'FULL_START_WORLDS', frozenset({'collapsed-house-v2'}))  # 시험 월드를 지형 코스 자리에
    seen = vitals_env(tmp_path, monkeypatch, {'battery_soc': 0.0, 'joint_temp_c': None, 'rest_s': 301.87})
    assert seen['FH_SIM_BATTERY_START'] == '100.0'
    monkeypatch.undo()
    assert L.FULL_START_WORLDS == frozenset({'obstacle_arena'})


def test_terrain_course_full_start_matches_the_catalogue_world_with_its_floor():
    """카탈로그 · 운영 FH_SIM_WORLD 의 월드 id 는 층이 붙는다. 785ffcf22 는 층 없는 id 만 보아 K-10 이 30 % 로 떴다.
    12/06 학습 지형 시뮬은 장애물 경기장 하나 (팀장 05:25): 옛 지형 코스는 더 이상 가득 찬 배터리 월드가 아니다."""
    from apps.simmgr.mujoco_launcher import full_start
    assert full_start('obstacle_arena/f1') and full_start('obstacle_arena')
    assert not full_start('terrain_course/f1')
    assert not full_start('factory_site/f1') and not full_start('terrain')


def test_sim_agent_gets_the_hipan_canon_folder_by_default(tmp_path, monkeypatch):
    """12/05 Codex final4 막음 1: 설정 없이 띄운 시뮬도 START 목표 길에 HiPAN 정본 폴더. 준 값이 이기고, 폴더가 없으면 넣지 않는다."""
    from apps.simmgr import mujoco_launcher as ml
    cfg = settings(tmp_path)
    canon = tmp_path/'hipan-m3200-onnx'
    canon.mkdir()
    monkeypatch.setattr(ml, 'HIPAN_DEFAULT', str(canon))
    assert 'FH_HIPAN_MODEL' in ml.SIM_KEYS
    assert MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path)}).base_env['FH_HIPAN_MODEL'] == str(canon)
    given = MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path), 'FH_HIPAN_MODEL': '/given/model'})
    assert given.base_env['FH_HIPAN_MODEL'] == '/given/model'
    monkeypatch.setattr(ml, 'HIPAN_DEFAULT', str(tmp_path/'missing'))
    assert 'FH_HIPAN_MODEL' not in MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path)}).base_env


def test_ort_telemetry_switch_reaches_child_only_when_given(tmp_path):
    """데모 스택이 준 ORT_DISABLE_TELEMETRY 만 시뮬 자식까지 간다. 안 주면 키도 없다 (운영 그대로)."""
    from apps.simmgr import mujoco_launcher as ml
    cfg = settings(tmp_path)
    assert 'ORT_DISABLE_TELEMETRY' in ml.SIM_KEYS
    assert 'ORT_DISABLE_TELEMETRY' not in MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path)}).base_env
    given = MujocoLauncher(cfg, env={'FH_SIM_SRC': str(tmp_path), 'ORT_DISABLE_TELEMETRY': '1'})
    assert given.base_env['ORT_DISABLE_TELEMETRY'] == '1'
