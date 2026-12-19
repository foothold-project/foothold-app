"""S16 (11/29): server -> MuJoCo agent sim.charge (scheduler.py, demo BATTERY_SWAP slot)."""
from datetime import datetime, timezone

import pytest
from pydantic import TypeAdapter, ValidationError

from apps.contracts import models as C

SERVER_AGENT = TypeAdapter(C.ServerAgentMessage)
END = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)


def test_on_needs_the_slot_end_and_off_has_none():
    on = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': True, 'until': END.isoformat()})
    assert isinstance(on, C.AgentSimCharge) and on.until == END
    off = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None})
    assert off.on is False and off.until is None
    for bad in ({'t': 'sim.charge', 'on': True, 'until': None}, {'t': 'sim.charge', 'on': False, 'until': END.isoformat()},
                {'t': 'sim.charge', 'on': 1, 'until': END.isoformat()}, {'t': 'sim.charge', 'on': True}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python(bad)


SLOT = '3fd5a7d0-6b5e-5c2a-9719-56de1b331748'


def test_slot_and_swapped_are_slot_ids():
    """Codex VERIFY-AME2-C5 · C6: 교체 끝은 일회성 표시가 아니라 상태. on 은 칸 id (slot), swapped = 마지막 완료 교체 칸 id,
    on · off 모두. 칸 끝 시각은 id 가 아니다 (같은 끝의 다른 칸)."""
    on = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': True, 'until': END.isoformat(), 'slot': SLOT, 'swapped': SLOT})
    assert str(on.slot) == SLOT and str(on.swapped) == SLOT
    off = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None, 'swapped': SLOT})
    assert off.model_dump(mode='json') == {'t': 'sim.charge', 'on': False, 'until': None, 'slot': None, 'swapped': SLOT}
    assert SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None}).swapped is None
    for bad in ({'t': 'sim.charge', 'on': False, 'until': None, 'done': True},
                {'t': 'sim.charge', 'on': False, 'until': None, 'swapped': END.isoformat()},
                {'t': 'sim.charge', 'on': False, 'until': None, 'slot': SLOT}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python(bad)
