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


def test_done_only_on_the_slot_end_off():
    """Codex VERIFY-AME2-C4: done=true 는 예약기가 칸 끝에 낸 off 에만 (고정 시뮬 교체 끝). 기본 false, on 에는 없다."""
    done = SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None, 'done': True})
    assert done.done is True
    assert SERVER_AGENT.validate_python({'t': 'sim.charge', 'on': False, 'until': None}).done is False
    for bad in ({'t': 'sim.charge', 'on': True, 'until': END.isoformat(), 'done': True},
                {'t': 'sim.charge', 'on': False, 'until': None, 'done': 1}):
        with pytest.raises(ValidationError):
            SERVER_AGENT.validate_python(bad)
