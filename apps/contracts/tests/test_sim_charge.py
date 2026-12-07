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


def test_swapped_is_the_last_completed_swap_slot_on_every_frame():
    """Codex VERIFY-AME2-C5: 교체 끝은 일회성 표시 (done) 가 아니라 상태. swapped = 마지막 완료 교체 칸의 끝 (칸 id), on · off 모두."""
    on = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': True, 'until': END.isoformat(), 'swapped': END.isoformat()})
    assert on.swapped == END
    off = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None, 'swapped': END.isoformat()})
    assert off.swapped == END and off.model_dump(mode='json')['swapped'] == '2026-11-29T12:00:00Z'
    assert SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None}).swapped is None
    for bad in ({'t': 'sim.charge', 'on': False, 'until': None, 'done': True},
                {'t': 'sim.charge', 'on': False, 'until': None, 'swapped': 'x'}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python(bad)
