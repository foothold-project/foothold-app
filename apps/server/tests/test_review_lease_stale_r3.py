"""Codex 12/04 00:23 3차 검토 시험 (r3-check test_r3_independent_server.py). 계약 시험은 고친 뒤 기대 (통과) 로 뒤집음."""
import asyncio
import time
from dataclasses import replace
from threading import Event
from uuid import uuid4

import pytest
from pydantic import TypeAdapter, ValidationError

from apps.contracts import models as C
from .test_realtime import agent, app_token, receive_open, reply, screen, send, state, take
from .test_realtime_review import run
from .test_review_lease_stale_2327 import probe_reply
from .test_server_drive import trial


@pytest.mark.parametrize('duration', [1.0, 1.4])
def test_slow_real_screen_reads_during_drive(trial, seeded, monkeypatch, duration):
    """Use the real ReadAhead/refresh/watch path and delay both screen worker lanes."""
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    delay = Event()
    slow_finished = Event()
    original_load = relay.load_policy_batch

    def slow_load(lane):
        if delay.is_set():
            time.sleep(duration)
            # End the injected delay after already-started reads finish;
            # the first completed result still has an old read-start stamp.
            slow_finished.set()
        return original_load(lane)

    monkeypatch.setattr(relay, 'load_policy_batch', slow_load)
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as ws:
            lease = take(ws, ag, rid)

            async def wait_for_stale():
                delay.set()
                screen_peer, = relay.screens.values()
                async with asyncio.timeout(2):
                    while relay.clock() - screen_peer.policy.checked < .82:
                        await asyncio.sleep(.008)
                return relay.clock() - screen_peer.policy.checked, relay.arbiter.robot(rid).holder

            age, holder = run(trial, wait_for_stale)
            print(f'screen_age={age:.3f} holder_at_stale={bool(holder)}')
            stale = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1.5, 0, 0]))
            print(f'cmd_while_stale={stale.get("error", {}).get("code")}')
            assert not stale['ok'] and stale['error']['code'] == 'POLICY_STALE', stale

            async def wait_for_recovery():
                screen_peer, = relay.screens.values()
                async with asyncio.timeout(2):
                    while not slow_finished.is_set():
                        await asyncio.sleep(.01)
                    held_at_slow_completion = relay.arbiter.robot(rid).holder
                    delay.clear()
                    while relay.clock() - screen_peer.policy.checked > .2:
                        await asyncio.sleep(.01)
                return held_at_slow_completion, relay.arbiter.robot(rid).holder

            held_after_slow, recovered = run(trial, wait_for_recovery)
            print(f'delay={duration:.1f}s holder_at_slow_completion={bool(held_after_slow)} holder_at_recovery={bool(recovered)}')
            assert all(h is not None and h.lease_id == lease for h in (holder, held_after_slow, recovered))
            sent = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=[1.5, 0, 0]))
            assert sent['ok'], sent
            outbound = receive_open(ag, 'cmd')
            assert outbound['lease_id'] == lease and outbound['seq'] == 1 and outbound['axes'][0] > 0, outbound
            print(f'recovered_cmd=same_lease seq={outbound["seq"]} vx={outbound["axes"][0]}')
            assert reply(ws, send(ws, 'stop', rid))['ok']
            assert receive_open(ag, 'stop', predicate=lambda frame: frame['cause'] == 'user_stop')


def prepare_goal(trial, seeded, ag, ws):
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    lease = take(ws, ag, rid)
    report = state(3)
    report['latched'] = False
    ag.send_json(report)

    async def ready():
        async with asyncio.timeout(1):
            while relay.agents[rid].state.get('latched') is not False:
                await asyncio.sleep(.01)

    run(trial, ready)
    goal_id = str(uuid4())
    result = reply(ws, send(ws, 'goal', rid, lease_id=lease, goal_id=goal_id,
                            frame='odom', map_version_id=None, floor_id=None, x=5, y=0, yaw=None))
    assert result['ok'], result
    assert receive_open(ag, 'goal')['goal_id'] == goal_id
    return relay, rid, lease, goal_id


def test_live_goal_auth_matches_published_contract(trial, seeded):
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda f: f['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            _, _, _, goal_id = prepare_goal(trial, seeded, ag, ws)
            outbound = receive_open(ag, 'goal.auth')
            assert outbound['goal_id'] == goal_id
            adapter = TypeAdapter(C.ServerAgentMessage)
            adapter.validate_python({'t': 'goal.cancel', 'goal_id': goal_id, 'reason': 'CANCELLED'})
            parsed = adapter.validate_python(outbound)
            assert parsed.t == 'goal.auth' and str(parsed.goal_id) == goal_id
            assert 0 <= outbound['ttl_ms'] <= 500 and outbound['seq'] >= 0


def test_queued_goal_auth_is_sent_after_policy_limit(trial, seeded, monkeypatch):
    """Hold the real send lock across the threshold and watch the mock robot wire."""
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda f: f['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            relay, rid, lease, goal_id = prepare_goal(trial, seeded, ag, ws)
            assert receive_open(ag, 'goal.auth')['goal_id'] == goal_id
            # goal.auth 로 목표를 세우는 에이전트 (262dfe921): 서버 ping 에 짝 맞춘 답에 probe (real_auth_grace)
            probe_reply(ag)
            assert relay.agents[rid].__dict__.get('goal_gate')

            async def hold():
                agent_peer = relay.agents[rid]
                screen_peer, = relay.screens.values()
                original_put = relay.put
                queued = asyncio.Event()
                await agent_peer.send_lock.acquire()
                captured = {}

                def capture(peer, body):
                    result = original_put(peer, body)
                    if result and peer is agent_peer and body.get('t') == 'goal.auth' and not queued.is_set():
                        captured['stamp'] = screen_peer.policy.checked
                        captured['queued_at'] = relay.clock()
                        queued.set()
                    return result

                monkeypatch.setattr(relay, 'put', capture)
                try:
                    async with asyncio.timeout(1):
                        await queued.wait()
                    async def freeze(peer, **kwargs):
                        peer.policy = replace(peer.policy, checked=captured['stamp'])
                    monkeypatch.setattr(relay, 'refresh_policy', freeze)
                    await freeze(screen_peer)
                    await asyncio.sleep(max(0, captured['stamp'] + .67 - relay.clock()))
                    assert relay.arbiter.robot(rid).holder.lease_id == lease
                    assert not relay.goal_motion_fresh(rid, agent_peer)
                    return (captured['queued_at'] - captured['stamp'],
                            relay.clock() - screen_peer.policy.checked)
                finally:
                    agent_peer.send_lock.release()

            enqueue_age, release_age = run(trial, hold)
            assert reply(ws, send(ws, 'stop', rid))['ok']
            frame = receive_open(ag, None, predicate=lambda f: f['t'] == 'goal.auth'
                                 or (f['t'] == 'stop' and f.get('cause') == 'user_stop'))
            print(f'policy_age_queued={enqueue_age:.3f} policy_age_release={release_age:.3f} next_wire={frame["t"]}')
            if frame['t'] != 'stop':
                assert receive_open(ag, 'stop', predicate=lambda message: message['cause'] == 'user_stop')
            assert frame['t'] == 'stop', frame
