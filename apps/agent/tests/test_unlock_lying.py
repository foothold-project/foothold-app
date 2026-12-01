"""K-03 (12/01): a STOP on a sim lying at 0 % battery must still be released by 「조종 시작」.

Lying (or empty battery) means policy_running is false. That gates motion, never the unlock itself.
"""
import pytest

from foothold_agent.link.session import Session
from foothold_agent.safety.core import SCHEMA, Z


def state(policy, stop):
    return dict(schema=SCHEMA, episode=0, stop_requested=stop, reset_in_progress=False,
                policy_running=policy, posture='LYING' if not policy else 'STANDING',
                battery_soc=0.0 if not policy else 80.0, battery_empty=not policy)


@pytest.mark.parametrize('policy', [False, True], ids=['lying-empty', 'standing-normal'])
def test_stop_then_start_unlocks(policy):
    t = [0.]
    s = Session(now=lambda: t[0])
    s.connect()
    s.receive(dict(t='lease', lease_id='L', holder_type='USER'))
    s.on_robot_state(state(policy, True))
    s.receive(dict(t='stop'))
    s.on_robot_state(state(policy, True))
    assert s.core.latch
    result = s.receive(dict(t='unlock', lease_id='L', stop_gen=s.core.stop_gen))
    assert s._state()['unlock_refused'] is None
    assert any(m.kind == 'unlock' for m in result.motion)
    t[0] += .1
    s.on_robot_state(state(policy, False))  # sim answers the resume line
    assert not s.core.latch
    s.core.intent, s.core.intent_t, s.core.need_neutral = (0.5, 0., 0.), t[0], False
    if not policy:
        assert s.core.applied() == Z  # lying: still no motion until it stands


def test_lying_sim_link_lost_still_refuses():
    t = [0.]
    s = Session(now=lambda: t[0])
    s.connect()
    s.receive(dict(t='lease', lease_id='L', holder_type='USER'))
    s.on_robot_state(state(False, True))
    s.receive(dict(t='stop'))
    s.on_robot_state(state(False, True))
    for _ in range(50):  # 시뮬 상태만 끊김 · 서버 링크는 살아 있음
        t[0] += .1
        s.receive(dict(t='ping'))
    s.receive(dict(t='unlock', lease_id='L', stop_gen=s.core.stop_gen))
    assert s._state()['unlock_refused']['reason'] == 'STATE_STALE' and s.core.latch
