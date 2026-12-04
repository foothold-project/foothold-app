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



@pytest.mark.parametrize('probe', [True, False, 'unpaired'], ids=['rtt-agent', 'legacy-41073', 'unpaired-probe'])
@pytest.mark.parametrize('kind,expected', [('screen', 'POLICY_STALE'), ('agent', 'ROBOT_AUTH_PENDING')])
def test_goal_keeps_ping_during_auth_grace_then_gets_revocation(trial, seeded, monkeypatch, kind, expected, probe):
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
            async def ready():
                async with asyncio.timeout(1):
                    while relay.agents[rid].state.get('latched') is not False:
                        await asyncio.sleep(.01)
            run(trial, ready)
            if probe:   # 왕복을 재는 에이전트 (goal.auth 집행): ping 답에 순번을 싣는다. 옛 휠 41073e3a1 은 싣지 않는다
                # unpaired: 서버 ping 에 짝 없는 답의 probe 는 기능 표시가 아니다 (Codex 10 차 · 3 차 관문) → 옛 휠처럼
                ping_id = receive_open(ag, 'ping')['ping_id'] if probe is True else 'not-a-server-ping'
                ag.send_json({'t': 'ping', 'ping_id': ping_id, 'probe': 1})
                assert receive_open(ag, 'rtt.echo')['probe'] == 1
            probe = probe is True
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
            # 0.5 초를 넘으면 맥박을 멈추고, 서버가 진행 목표를 바로 세운다 (goal.cancel STOP · 모든 에이전트, Codex 12/04 3 차).
            # 조종권은 3 초까지 그대로
            assert not relay.goal_motion_fresh(rid, relay.agents[rid])
            stop = receive_open(ag, None, predicate=lambda m: m['t'] in ('goal.cancel', 'lease', 'stop'))
            if probe:
                # 팀장 12/04 02:42: 늦은 쪽 원인의 잠그지 않는 STOP 한 번 (사람 STOP 아님), goal.cancel 없음 · 목표 · 조종권 그대로
                late = 'screen_policy_stale' if kind == 'screen' else 'agent_policy_stale'
                assert stop['t'] == 'stop' and stop['cause'] == late, stop
                assert relay.goals[rid] == goal_id
            else:
                # Codex 9 차 반려 3: 옛 휠은 잠그지 않는 원인에 감속 (0.3 · 0.2 · 0.1 m/s) 을 거친다. 서버만 먼저 올려도
                # 9dcbb13e6 과 같이 잠그는 원인 없는 STOP (옛 휠은 바로 0) 이 먼저, 바로 뒤 goal.cancel STOP, 목표 지움
                assert stop['t'] == 'stop' and stop['cause'] == 'unknown', stop
                cancel = receive_open(ag, None, predicate=lambda m: m['t'] in ('goal.cancel', 'lease', 'stop'))
                assert cancel == {'t': 'goal.cancel', 'goal_id': goal_id, 'reason': 'STOP'}, cancel
                assert rid not in relay.goals
            assert relay.clock() - started < 3
            assert relay.arbiter.robot(rid).holder.lease_id == lease
            ag.send_json({'t': 'ping', 'ping_id': receive_open(ag, 'ping')['ping_id']})
            # 조종권은 남았지만 인증이 늦으니 새 목표 · 입력은 거절된다
            refused = reply(ws, send(ws, 'goal', rid, lease_id=lease, goal_id=str(uuid4()),
                                     frame='odom', map_version_id=None, floor_id=None, x=5, y=0, yaw=None))
            assert not refused['ok'] and refused['error']['code'] == expected, refused
            # 늦은 동안 STOP 을 다시 보내지 않고 goal.cancel 도 없다: 다음 안전 프레임은 3 초 회수의 lease null
            dropped = receive_open(ag, None, timeout=4, predicate=lambda m: m['t'] in ('goal.cancel', 'lease', 'stop'))
            assert dropped['t'] == 'lease', dropped
            assert dropped['lease_id'] is None and dropped['cause'] in (
                {'screen_policy_stale'} if kind == 'screen' else {'agent_policy_stale', 'access_revoked'}), dropped
            assert receive_open(ag, 'stop')['cause'] == dropped['cause']
            assert relay.arbiter.robot(rid).holder is None


