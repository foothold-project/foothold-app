"""로봇 추가 1 단위: 서버가 고른 시작 자리 (POST /v1/robots start) 가 MuJoCo 자식 FH_SIM_SPAWN 까지 간다.

틀린 자리는 몸을 만들기 전에 400 SIM_SPAWN_INVALID, 시작 자리를 못 쓰는 실행기는 409 SIM_SPAWN_UNSUPPORTED.
어느 쪽도 관리자를 실패 상태로 묶지 않는다.
"""
import asyncio
from dataclasses import replace
import subprocess
from uuid import uuid4

import pytest

from apps.simmgr.launcher import FakeLauncher
from apps.simmgr.service import Manager, SimError
from test_mujoco_launcher import launcher, settings, spawn_world


def run_add(tmp_path, monkeypatch, *, slot_spawn=None, start=None):
    async def run():
        cfg, launch = launcher(tmp_path, 'ready')
        slot = next(iter(cfg.slots.values()))
        cfg = replace(cfg, worlds={'collapsed-house-v2': spawn_world(tmp_path, monkeypatch)},
                      slots={**cfg.slots, slot.robot_id: replace(slot, spawns=slot_spawn)})
        launch.settings = cfg
        seen, original = {}, subprocess.Popen
        def spy(cmd, **kw):
            seen.update(kw['env'])
            return original(cmd, **kw)
        monkeypatch.setattr('apps.simmgr.mujoco_launcher.subprocess.Popen', spy)
        manager = Manager(cfg, launch)
        try:
            await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1, spawn=start)
        except SimError as error:
            return seen, error, manager.failed, dict(manager.robots)
        finally:
            await manager.close()
        return seen, None, manager.failed, dict(manager.robots)
    return asyncio.run(run())


def test_request_spawn_reaches_the_child(tmp_path, monkeypatch):
    seen, error, _, _ = run_add(tmp_path, monkeypatch, start=(0.25, 0.25, 1.5))
    assert error is None and seen['FH_SIM_SPAWN'] == '0.25,0.25,1.5'


def test_request_spawn_wins_over_the_slot_spawn(tmp_path, monkeypatch):
    seen, error, _, _ = run_add(tmp_path, monkeypatch, slot_spawn={'collapsed-house-v2': (0.25, 0.75, 0.0)},
                                start=(1.25, 0.25, -1.0))
    assert error is None and seen['FH_SIM_SPAWN'] == '1.25,0.25,-1.0'


def test_no_request_spawn_keeps_the_slot_spawn(tmp_path, monkeypatch):
    seen, error, _, _ = run_add(tmp_path, monkeypatch, slot_spawn={'collapsed-house-v2': (0.25, 0.75, 0.0)})
    assert error is None and seen['FH_SIM_SPAWN'] == '0.25,0.75,0.0'


@pytest.mark.parametrize('start', [(0.75, 0.75, 0.0), (1.6, 0.25, 0.0), (0.25, -0.1, 0.0)])
def test_bad_request_spawn_is_refused_before_any_process(tmp_path, monkeypatch, start):
    seen, error, failed, robots = run_add(tmp_path, monkeypatch, start=start)
    assert error is not None and (error.status, error.code) == (400, 'SIM_SPAWN_INVALID')
    assert seen == {} and not failed and robots == {}


def test_launcher_without_spawn_support_refuses_a_request_spawn(tmp_path):
    async def run():
        cfg = replace(settings(tmp_path), local_backend=None)
        manager = Manager(cfg, FakeLauncher())
        slot = next(iter(cfg.slots.values()))
        try:
            with pytest.raises(SimError) as caught:
                await manager.add('collapsed-house-v2', slot.robot_id, str(uuid4()), slot.org_id, 'x' * 32, 1,
                                  spawn=(0.0, 0.0, 0.0))
            assert (caught.value.status, caught.value.code) == (409, 'SIM_SPAWN_UNSUPPORTED')
            assert manager.robots == {} and not manager.failed
        finally:
            await manager.close()
    asyncio.run(run())
