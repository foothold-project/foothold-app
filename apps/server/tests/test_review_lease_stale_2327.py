"""Codex 12/03 23:59 2차 검토 재현 시험 (r2-check test_review_server.py) + 목표 주행 맥박 goal.auth."""
import asyncio
from dataclasses import replace
from uuid import uuid4

import pytest
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Robot
from .test_realtime import agent, app_token, receive_open, reply, rt, screen, send, take
from .test_realtime_r2 import temporary_db_error
from .test_realtime_review import run
from .test_server_drive import trial


@pytest.mark.parametrize('kind,expected', [
    ('agent', 'ROBOT_AUTH_PENDING'),
    ('screen', 'POLICY_STALE'),
    ('screen_db', 'POLICY_STALE'),
])
def test_real_wire_preserves_holder_blocks_new_move_and_delivers_stop(trial, seeded, monkeypatch, kind, expected):
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            start = relay.clock()
            if kind == 'agent':
                original = relay.load_policy_batch
                def policy_only(lane):
                    batch = original(lane)
                    batch.agents = None
                    return batch
                def unavailable():
                    raise temporary_db_error()
                monkeypatch.setattr(relay, 'load_policy_batch', policy_only)
                monkeypatch.setattr(relay, 'load_agent_batch', unavailable)
            else:
                async def stale(peer, **kwargs):
                    if kind == 'screen_db':
                        raise temporary_db_error()
                    peer.policy = replace(peer.policy, checked=start)
                monkeypatch.setattr(relay, 'refresh_policy', stale)
            async def age():
                await asyncio.sleep(.74)
                agent_peer = relay.agents[rid]
                screen_peer, = relay.screens.values()
                stamp = relay.clock()
                assert (stamp - agent_peer.auth_checked > .5) == (kind == 'agent')
                assert (stamp - screen_peer.policy.checked > .5) == (kind != 'agent')
            run(trial, age)
            result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1.5, 0, 0]))
            stopped = reply(ws, send(ws, 'stop', rid))
            assert stopped['ok'], stopped
            assert receive_open(ag, 'stop', predicate=lambda m: m['cause'] == 'user_stop')['cause'] == 'user_stop'
            assert relay.arbiter.robot(rid).holder is not None, result
            assert not result['ok'] and result['error']['code'] == expected, result


@pytest.mark.parametrize('kind', ['screen', 'agent'])
def test_real_queued_cmd_never_leaves_after_auth_is_stale(trial, seeded, monkeypatch, kind):
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            async def setup():
                agent_peer = relay.agents[rid]
                await agent_peer.send_lock.acquire()
                start = relay.clock()
                async def stale(peer, **kwargs):
                    peer.policy = replace(peer.policy, checked=start)
                if kind == 'screen':
                    monkeypatch.setattr(relay, 'refresh_policy', stale)
                else:
                    original = relay.load_policy_batch
                    def policy_only(lane):
                        batch = original(lane)
                        batch.agents = None
                        return batch
                    def unavailable():
                        raise temporary_db_error()
                    monkeypatch.setattr(relay, 'load_policy_batch', policy_only)
                    monkeypatch.setattr(relay, 'load_agent_batch', unavailable)
            run(trial, setup)
            try:
                result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1.5, 0, 0]))
                assert result['ok'], result
                async def age():
                    await asyncio.sleep(.65)
                    screen_peer, = relay.screens.values()
                    agent_peer = relay.agents[rid]
                    stale_age = relay.clock() - (screen_peer.policy.checked
                                                 if kind == 'screen' else agent_peer.auth_checked)
                    fresh_age = relay.clock() - (agent_peer.auth_checked
                                                 if kind == 'screen' else screen_peer.policy.checked)
                    assert .5 < stale_age < 3
                    assert fresh_age <= .5
                    return relay.arbiter.robot(rid).holder is not None
                held_during_release = run(trial, age)
            finally:
                async def release():
                    relay.agents[rid].send_lock.release()
                run(trial, release)
            async def let_writer_send():
                await asyncio.sleep(.08)
            run(trial, let_writer_send)
            assert reply(ws, send(ws, 'stop', rid))['ok']
            observed = receive_open(ag, None, predicate=lambda frame: frame['t'] == 'cmd'
                                    or (frame['t'] == 'stop' and frame['cause'] == 'user_stop'))
            assert observed['t'] == 'stop', (kind, held_during_release, observed)


@pytest.mark.parametrize('demo', [False, True])
def test_sim_and_demo_wire_stale_screen_keeps_holder(trial, seeded, monkeypatch, demo):
    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    with DBSession(trial.app.state.engine) as db:
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.simulation = True
        robot.demo = demo
        db.commit()
    with agent(trial, seeded) as ag, screen(trial, app_token(trial)) as ws:
        lease = take(ws, ag, rid)
        start = relay.clock()
        async def stale(peer, **kwargs):
            peer.policy = replace(peer.policy, checked=start - .72)
        monkeypatch.setattr(relay, 'refresh_policy', stale)
        async def check():
            await asyncio.sleep(.08)
            assert relay.agents[rid].simulation
            assert relay.arbiter.robot(rid).holder is not None
        run(trial, check)
        result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1, 0, 0]))
        assert not result['ok'] and result['error']['code'] == 'POLICY_STALE', result
        assert reply(ws, send(ws, 'stop', rid))['ok']
        receive_open(ag, 'stop', predicate=lambda m: m['cause'] == 'user_stop')



def probe_reply(ag, matched=True):
    """262dfe921 처럼 서버가 보낸 ping 에 같은 ping_id 로 답하며 probe 를 싣는다. matched=False 면 짝 없는 ping_id."""
    server_ping = receive_open(ag, 'ping', timeout=3)
    ag.send_json({'t': 'ping', 'ping_id': server_ping['ping_id'] if matched else str(uuid4()), 'probe': 1})
    assert receive_open(ag, 'rtt.echo')['probe'] == 1


def test_unmatched_probe_does_not_buy_3s_for_a_goal(trial, seeded, monkeypatch):
    """Codex 12/04 재검증 반려: 서버 ping 과 짝이 없는 probe 는 goal_gate 를 켜지 않는다. 진행 목표는 기준처럼 0.5 초 회수."""
    from .test_realtime import state

    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            report = state(3)
            report['latched'] = False
            ag.send_json(report)
            probe_reply(ag, matched=False)
            async def ready():
                async with asyncio.timeout(1):
                    while relay.agents[rid].state.get('latched') is not False:
                        await asyncio.sleep(.01)
            run(trial, ready)
            assert not relay.agents[rid].__dict__.get('goal_gate')
            goal_id = str(uuid4())
            assert reply(ws, send(ws, 'goal', rid, lease_id=lease, goal_id=goal_id, frame='odom',
                                  map_version_id=None, floor_id=None, x=5, y=0, yaw=None))['ok']
            assert receive_open(ag, 'goal')['goal_id'] == goal_id
            original = relay.load_policy_batch
            def policy_only(lane):
                batch = original(lane)
                batch.agents = None
                return batch
            def no_batch():
                raise temporary_db_error()
            started = relay.clock()
            monkeypatch.setattr(relay, 'load_policy_batch', policy_only)
            monkeypatch.setattr(relay, 'load_agent_batch', no_batch)
            dropped = receive_open(ag, 'lease', predicate=lambda m: m['lease_id'] is None, timeout=2)
            assert dropped['cause'] in ('agent_policy_stale', 'access_revoked'), dropped
            assert relay.clock() - started < 1.0
            assert relay.arbiter.robot(rid).holder is None


@pytest.mark.parametrize('kind,expected', [('screen', 'POLICY_STALE'), ('agent', 'ROBOT_AUTH_PENDING')])
def test_goal_keeps_ping_during_auth_grace_then_gets_revocation(trial, seeded, monkeypatch, kind, expected):
    from .test_realtime import state

    rid = str(seeded['robots']['mine'])
    relay = trial.app.state.realtime
    with agent(trial, seeded) as ag:
        receive_open(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            report = state(3)
            report['latched'] = False
            ag.send_json(report)
            # goal.auth 로 목표를 세우는 에이전트 (262dfe921): 서버 ping 에 짝 맞춘 답에 probe. 옛 에이전트 목표는 0.5 초 회수
            probe_reply(ag)
            async def ready():
                async with asyncio.timeout(1):
                    while (relay.agents[rid].state.get('latched') is not False
                           or not relay.agents[rid].__dict__.get('goal_gate')):
                        await asyncio.sleep(.01)
            run(trial, ready)
            goal_id = str(uuid4())
            reply_goal = reply(ws, send(ws, 'goal', rid, lease_id=lease, goal_id=goal_id,
                                         frame='odom', map_version_id=None, floor_id=None, x=5, y=0, yaw=None))
            assert reply_goal['ok'], reply_goal
            assert receive_open(ag, 'goal')['goal_id'] == goal_id
            # 인증이 신선한 동안은 목표 주행 맥박이 간다
            assert receive_open(ag, 'goal.auth')['goal_id'] == goal_id
            assert relay.goal_motion_fresh(rid, relay.agents[rid])
            screen_peer, = relay.screens.values()
            started = relay.clock()
            async def unavailable(peer, **kwargs):
                raise temporary_db_error()
            if kind == 'screen':
                monkeypatch.setattr(relay, 'refresh_policy', unavailable)
            else:
                original = relay.load_policy_batch
                def policy_only(lane):
                    batch = original(lane)
                    batch.agents = None
                    return batch
                def no_batch():
                    raise temporary_db_error()
                monkeypatch.setattr(relay, 'load_policy_batch', policy_only)
                monkeypatch.setattr(relay, 'load_agent_batch', no_batch)
            async def stale():
                await asyncio.sleep(.74)
                checked = screen_peer.policy.checked if kind == 'screen' else relay.agents[rid].auth_checked
                assert .5 < relay.clock() - checked < 3
            run(trial, stale)
            # 0.5 초를 넘으면 맥박을 멈춘다: 에이전트는 목표를 0 으로 붙잡는다 (조종권 · 목표는 3 초까지 그대로)
            assert not relay.goal_motion_fresh(rid, relay.agents[rid])
            for _ in range(3):
                frame = receive_open(ag, None, predicate=lambda m: m['t'] in
                                     ('ping', 'goal.cancel', 'lease', 'stop'))
                assert frame['t'] == 'ping', frame
                if relay.clock() - started > 0.8:
                    break
            assert relay.clock() - started < 3
            ag.send_json({'t': 'ping', 'ping_id': frame['ping_id']})
            assert relay.arbiter.robot(rid).holder.lease_id == lease
            assert relay.goals[rid] == goal_id
            assert reply(ws, send(ws, 'goal.cancel', rid, goal_id=goal_id))['error']['code'] == expected
            dropped = receive_open(ag, 'lease', timeout=4)
            assert dropped['lease_id'] is None and dropped['cause'] in (
                {'screen_policy_stale'} if kind == 'screen' else {'agent_policy_stale', 'access_revoked'}), dropped
            assert receive_open(ag, 'stop')['cause'] == dropped['cause']
            assert relay.arbiter.robot(rid).holder is None


