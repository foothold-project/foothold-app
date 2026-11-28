"""띄운 몸의 담당만 바꾸기 (11/29, 서버 PATCH /robots/{id} 담당 바꾸기가 부름)."""
import asyncio
from uuid import uuid4

import pytest

from apps.simmgr.launcher import FakeLauncher
from apps.simmgr.service import Manager, SimError
from pathlib import Path

from apps.simmgr.config import Settings, Slot, World


def settings():
    org = str(uuid4())
    slots = [Slot(str(uuid4()), org, '/private/key', '/private/replay-0', 9433)]
    return Settings({'a': World('a', Path('/private/a.sdf'), Path('/private/a.yaml'))},
                    {s.robot_id: s for s in slots}, 'x' * 32)


def test_reassign_changes_only_owner_and_checks_previous_and_generation():
    async def run():
        cfg = settings(); launch = FakeLauncher(); manager = Manager(cfg, launch)
        slot = next(iter(cfg.slots.values()))
        old, new = str(uuid4()), str(uuid4())
        await manager.add('a', slot.robot_id, old, slot.org_id, 'x' * 32, 3)
        events = list(launch.events)
        for args, code in (((2, old, new), 'SIM_GENERATION_MISMATCH'), ((3, new, new), 'SIM_SLOT_BUSY'),
                           ((3, old, 'not-a-uuid'), 'SIM_IDENTITY_INVALID')):
            with pytest.raises(SimError) as error:
                await manager.reassign(slot.robot_id, *args)
            assert error.value.code == code
        assert manager.robots[slot.robot_id].owner == old
        moved = await manager.reassign(slot.robot_id, 3, old, new)
        assert moved['owner_id'] == new and moved['generation'] == 3
        assert [r['owner_id'] for r in await manager.listing(slot.org_id)] == [new]
        assert launch.events == events  # 몸은 다시 띄우지 않았다
        with pytest.raises(SimError) as error:
            await manager.reassign(str(uuid4()), 1, old, new)
        assert error.value.code == 'SIM_SLOT_NOT_FOUND'
    asyncio.run(run())


def test_reassign_repeated_after_lost_reply_is_accepted():
    """답을 잃은 서버가 같은 바꾸기를 다시 보내면 이미 바뀐 것으로 받는다 (Codex f3b7e8c4 P1)."""
    async def run():
        cfg = settings(); manager = Manager(cfg, FakeLauncher())
        slot = next(iter(cfg.slots.values()))
        old, new = str(uuid4()), str(uuid4())
        await manager.add('a', slot.robot_id, old, slot.org_id, 'x' * 32, 3)
        await manager.reassign(slot.robot_id, 3, old, new)
        again = await manager.reassign(slot.robot_id, 3, old, new)
        assert again['owner_id'] == new
        with pytest.raises(SimError) as error:
            await manager.reassign(slot.robot_id, 2, old, new)
        assert error.value.code == 'SIM_GENERATION_MISMATCH'
    asyncio.run(run())
