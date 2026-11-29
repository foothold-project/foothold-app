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
