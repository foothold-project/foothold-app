"""시뮬 로봇: 권한 스냅샷 읽기가 늦기만 하면 조종권을 DB_RETRY_GRACE 까지 둔다 (팀장 11/28).

읽기가 늦는 동안 cmd 는 지금처럼 POLICY_STALE · ROBOT_AUTH_PENDING 으로 막히고 STOP 은 통과한다.
실기 로봇은 3 초 (REAL_AUTH_STALE_S · 12/03 23:27) 에 뺏고, 권한이 실제로 바뀐 결과(거부 · 담당 변경)는 시뮬도 바로 뺏는다.
"""
import asyncio
from dataclasses import replace
from types import SimpleNamespace
from uuid import uuid4

import pytest

from apps.server.fh_server.leases import Actor
from apps.server.fh_server.realtime import DB_RETRY_GRACE, REAL_AUTH_STALE_S, Peer
from .test_realtime import agent, app_token, receive_open, reply, rt, screen, send, take
from .test_realtime_r2 import temporary_db_error
from .test_realtime_review import Sink, run


def hold(rt, rid, actor):
    rt.arbiter.take(rid, actor)
    rt.arbiter.state(rid, True, [0, 0, 0], 1, rt.arbiter.robot(rid).stop_ref)
    assert rt.arbiter.robot(rid).holder is not None


def record_revokes(rt, monkeypatch):
    causes = []
    original = rt.arbiter.revoke
    def revoke(robot, actor=None, op='RELEASE', *, cause=None, **kw):  # kw: notice (11/29 D11)
        causes.append(cause)
        return original(robot, actor, op, cause=cause, **kw)
    monkeypatch.setattr(rt.arbiter, 'revoke', revoke)
    return causes


def agent_watch(client, rt, monkeypatch, rid, *, simulation, ages, denial=False, peers=None):
    """가짜 시계로 에이전트 인증 나이를 ages 로 옮기며, 각 나이에서 조종권이 남았는지 본다."""
    clock = [1000.0]
    monkeypatch.setattr(rt, 'clock', lambda: clock[0])
    monkeypatch.setattr(rt, 'policy_pipelines', {})
    causes = record_revokes(rt, monkeypatch)
    seen = []
    async def check():
        peer = Peer(Sink(), auth_checked=clock[0], last_rx=clock[0], last_ping=clock[0], simulation=simulation)
        rt.agents[rid] = peer
        if peers is not None:
            peers.append(peer)
        hold(rt, rid, Actor(str(uuid4()), str(uuid4()), 'grace'))
        async def failing():
            await asyncio.sleep(0)
            raise temporary_db_error()
        alive = asyncio.create_task(asyncio.Event().wait())
        latest = {rid: (rt.api_error(403, 'FORBIDDEN', 'revoked'), peer)} if denial else None
        pending = SimpleNamespace(task=alive, latest=latest, stamp=clock[0], next=failing)
        saved, rt.agent_pipeline = rt.agent_pipeline, pending
        task = asyncio.create_task(rt._agent_watch(rid, peer, pending))
        try:
            for age in ages:
                clock[0] = 1000.0 + age
                peer.last_rx = peer.last_ping = clock[0]  # 링크는 살아 있다: 읽기만 늦다
                await asyncio.sleep(.05)
                seen.append((rt.arbiter.robot(rid).holder is not None, list(peer.socket.closed)))
        finally:
            task.cancel()
            alive.cancel()
            await asyncio.gather(task, alive, return_exceptions=True)
            rt.agent_pipeline = saved
            rt.agents.pop(rid, None)
            rt.arbiter.revoke(rid, op=None)
    run(client, check)
    return seen, causes


def test_a_sim_agent_snapshot_0_6s_old_keeps_lease(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    seen, causes = agent_watch(client, rt, monkeypatch, rid, simulation=True, ages=[.6, 2.0, 4.5])
    assert seen == [(True, [])] * 3, seen
    assert 'agent_policy_stale' not in causes


def test_b_sim_agent_snapshot_past_grace_expires_lease_but_keeps_link(client, seeded, rt, monkeypatch, caplog):
    """8830 12/04 04:53: a slow auth read under PC load closed ten simulation links 1013. The lease still
    expires at DB_RETRY_GRACE, but the simulation link stays open and waits for the next refresh."""
    rid = str(seeded['robots']['mine'])
    peers = []
    seen, causes = agent_watch(client, rt, monkeypatch, rid, simulation=True,
                               ages=[.6, DB_RETRY_GRACE + .1, DB_RETRY_GRACE + 20], peers=peers)
    assert seen[0] == (True, [])
    assert seen[1:] == [(False, [])] * 2, seen
    assert causes.count('agent_policy_stale') == 1
    assert peers[0].close_reason is None and peers[0].auth_wait_since is not None
    assert sum('simulation link kept, waiting' in r.getMessage() for r in caplog.records) == 1


def test_b2_real_agent_past_grace_closes_1013_with_reason(client, seeded, rt, monkeypatch, caplog):
    rid = str(seeded['robots']['mine'])
    peers = []
    seen, causes = agent_watch(client, rt, monkeypatch, rid, simulation=False, ages=[DB_RETRY_GRACE + .1], peers=peers)
    assert seen == [(False, [1013])], seen
    assert peers[0].close_reason == 'auth_refresh_stale'
    assert any('closed 1013 (auth_refresh_stale)' in r.getMessage() for r in caplog.records)


def test_c_real_agent_snapshot_keeps_lease_until_3s_then_expires(client, seeded, rt, monkeypatch):
    """Go2 X 12/03 22:58 · 22:59: 8830 이벤트 루프가 수백 ms 멈춰 실기 인증 읽기가 0.5 초를 넘자 조종 시작 2 초 만에
    EXPIRE (agent_policy_stale). 실기도 3 초 이어서 확인하지 못할 때만 뺏는다 (팀장 「버벅임마다 잠기면 안 된다」 23:27)."""
    rid = str(seeded['robots']['mine'])
    seen, causes = agent_watch(client, rt, monkeypatch, rid, simulation=False, ages=[.6, 1.5, 2.9, REAL_AUTH_STALE_S + .1])
    assert seen[:3] == [(True, [])] * 3, seen
    assert seen[3][0] is False, seen
    assert causes.count('agent_policy_stale') == 1


def test_d_sim_agent_denial_revokes_immediately(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    seen, causes = agent_watch(client, rt, monkeypatch, rid, simulation=True, ages=[0], denial=True)
    assert seen == [(False, [4403])], seen
    assert 'agent_auth_revoked' in causes


def screen_watch(client, rt, monkeypatch, rid, *, simulation, ages, mode='stale', changed=False, mark=None):
    """mark: 'changes' robot_changes · 'deleted' deleted_robots · 'closing' 에이전트 닫히는 중.
    mode: 'stale' 낡은 스냅샷이 성공으로 옴 · 'db' 읽기 실패 · 'deny' 스냅샷 결과가 O_OWN 없음."""
    clock = [1000.0]
    monkeypatch.setattr(rt, 'clock', lambda: clock[0])
    causes = record_revokes(rt, monkeypatch)
    actor = rt.identity(app_token(client), {}, 'grace-screen')
    base = rt.load_policy(actor)
    checked = [clock[0]]
    async def refresh(peer, **kwargs):
        await asyncio.sleep(0)
        if mode == 'db':
            raise temporary_db_error()
        rights = base.rights
        if mode == 'deny':
            rights = {key: frozenset(v - {'O_OWN'}) for key, v in base.rights.items()}
        peer.policy = replace(base, rights=rights, checked=checked[0])
    monkeypatch.setattr(rt, 'refresh_policy', refresh)
    seen = []
    async def check():
        peer = Peer(Sink(), actor=actor, policy=replace(base, checked=clock[0]))
        rt.agents[rid] = Peer(Sink(), auth_checked=clock[0], last_rx=clock[0], last_ping=clock[0],
                              simulation=simulation)
        hold(rt, rid, actor)
        if changed:
            rt.robot_changed_at[(rid, actor.user)] = clock[0] + .001
        if mark == 'changes':
            rt.robot_changes.add(rid)
        elif mark == 'deleted':
            rt.deleted_robots.add(rid)
        elif mark == 'closing':
            rt.agents[rid].closing = True
        task = asyncio.create_task(rt.screen_watch(peer))
        try:
            for age in ages:
                clock[0] = checked[0] + age
                rt.agents[rid].auth_checked = rt.agents[rid].last_rx = rt.agents[rid].last_ping = clock[0]
                await asyncio.sleep(.05)
                seen.append((rt.arbiter.robot(rid).holder is not None, list(peer.socket.closed)))
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            rt.agents.pop(rid, None)
            rt.robot_changed_at.pop((rid, actor.user), None)
            rt.robot_changes.discard(rid)
            rt.deleted_robots.discard(rid)
            rt.arbiter.revoke(rid, op=None)
    run(client, check)
    return seen, causes


@pytest.mark.parametrize('mode', ['stale', 'db'])
def test_e_sim_screen_snapshot_0_6s_old_keeps_lease(client, seeded, rt, monkeypatch, mode):
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=True, ages=[.6, 2.0, 4.5], mode=mode)
    assert seen == [(True, [])] * 3, seen
    assert 'screen_policy_stale' not in causes


@pytest.mark.parametrize('mode', ['stale', 'db'])
def test_e_sim_screen_snapshot_past_grace_revokes_as_before(client, seeded, rt, monkeypatch, mode):
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=True,
                                ages=[.6, DB_RETRY_GRACE + .1], mode=mode)
    assert seen[0] == (True, [])
    assert seen[1][0] is False, seen


@pytest.mark.parametrize('mode', ['stale', 'db'])
def test_e_real_screen_snapshot_keeps_lease_until_3s_then_revokes(client, seeded, rt, monkeypatch, mode):
    """팀장 12/03 23:10: 실기도 화면 권한 읽기가 한 번 늦었다고 뺏지 않고 REAL_AUTH_STALE_S 이어서 늦을 때만."""
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=False,
                                ages=[.6, 2.0, 2.9, REAL_AUTH_STALE_S + .1], mode=mode)
    assert seen[:3] == [(True, [])] * 3, seen
    assert seen[3][0] is False, seen
    assert 'screen_policy_stale' in causes


def test_e_sim_screen_denial_revokes_immediately(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=True, ages=[0], mode='deny')
    assert seen == [(False, [])], seen
    assert 'access_revoked' in causes


def test_e_sim_screen_owner_change_revokes_immediately(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=True, ages=[0], changed=True)
    assert seen == [(False, [])], seen
    assert 'screen_policy_stale' in causes


@pytest.mark.parametrize('mark', ['changes', 'deleted', 'closing'])
def test_e_sim_screen_marked_robot_not_spared(client, seeded, rt, monkeypatch, mark):
    """검토 G3 · G7: 담당 변경 중 · 삭제됨 · 에이전트가 닫히는 중인 시뮬은 유예 없이 지금처럼 뺏는다."""
    rid = str(seeded['robots']['mine'])
    seen, causes = screen_watch(client, rt, monkeypatch, rid, simulation=True, ages=[.6], mark=mark)
    assert seen[0][0] is False, (seen, causes)


# 선 위 (wire): 유예 동안 cmd 는 503 으로 막히고 STOP 은 지나간다.

def test_a_wire_sim_agent_stale_keeps_lease_rejects_cmd_passes_stop(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        original_policy = rt.load_policy_batch
        def acl_only(lane):
            batch = original_policy(lane)
            batch.agents = None
            return batch
        def unavailable():
            raise temporary_db_error()
        monkeypatch.setattr(rt, 'load_policy_batch', acl_only)
        monkeypatch.setattr(rt, 'load_agent_batch', unavailable)
        async def age():
            peer = rt.agents[rid]
            assert peer.simulation
            # 고장 전에 읽어 둔 read-ahead 결과가 빠질 때까지 기다린 뒤 인증을 낡게 둔다.
            await asyncio.sleep(.5)
            peer.auth_checked = rt.clock() - .7
            await asyncio.sleep(.2)
            assert rt.clock() - peer.auth_checked > .6, '읽기 실패가 이어져 인증이 낡은 상태여야 한다'
            assert rt.arbiter.robot(rid).holder is not None
            assert not peer.closing
        run(client, age)
        result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1, 0, 0]))
        assert not result['ok'] and result['error']['code'] == 'ROBOT_AUTH_PENDING', result
        assert reply(ws, send(ws, 'stop', rid))['ok']
        receive_open(ag, 'stop', timeout=.5)


def test_e_wire_sim_screen_stale_keeps_lease_rejects_cmd_passes_stop(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        original = rt.refresh_policy
        async def old_snapshot(peer, **kwargs):
            await asyncio.sleep(.01)
            peer.policy = replace(peer.policy, checked=rt.clock() - .7)
        monkeypatch.setattr(rt, 'refresh_policy', old_snapshot)
        async def wait():
            await asyncio.sleep(.3)
            assert rt.arbiter.robot(rid).holder is not None
            # 선 위 cmd 도 낡은 스냅샷을 보게 화면의 policy 를 낡게 둔다.
            for peer in rt.screens.values():
                peer.policy = replace(peer.policy, checked=rt.clock() - .7)
        run(client, wait)
        result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[1, 0, 0]))
        assert not result['ok'] and result['error']['code'] == 'POLICY_STALE', result
        assert reply(ws, send(ws, 'stop', rid))['ok']
        receive_open(ag, 'stop', timeout=.5)
        monkeypatch.setattr(rt, 'refresh_policy', original)


def test_f_real_agent_auth_late_screen_fresh_keeps_lease_refuses_motion(client, seeded, rt, monkeypatch):
    """Codex 23:17 반려 재현: 화면 정책은 신선하고 에이전트 인증 읽기만 0.7 초 늦다. 화면 감시의 O_OWN 검사가
    field_approved (0.5 초) 로 조종권을 access_revoked 로 뺏으면 안 된다. 그 사이 움직임은 ROBOT_AUTH_PENDING 으로
    막히고 현장 승인은 지워지지 않는다. 3 초를 넘으면 화면 감시도 뺏는다 (승인 비움 · access_revoked)."""
    from apps.server.fh_server.realtime import LeaseError
    rid = str(seeded['robots']['mine'])
    clock = [1000.0]
    monkeypatch.setattr(rt, 'clock', lambda: clock[0])
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_enabled=True))
    causes = record_revokes(rt, monkeypatch)
    actor = rt.identity(app_token(client), {}, 'grace-real-agent')
    base = rt.load_policy(actor)
    async def refresh(peer, **kwargs):
        await asyncio.sleep(0)
        peer.policy = replace(base, checked=clock[0])
    monkeypatch.setattr(rt, 'refresh_policy', refresh)
    seen, refused = [], []
    async def check():
        peer = Peer(Sink(), actor=actor, policy=replace(base, checked=clock[0]))
        agent_peer = Peer(Sink(), auth_checked=clock[0], last_rx=clock[0], last_ping=clock[0], simulation=False)
        rt.agents[rid] = agent_peer
        rt.field_approvals[rid] = actor.user
        hold(rt, rid, actor)
        task = asyncio.create_task(rt.screen_watch(peer))
        try:
            for age in (.7, 1.5, 2.9, REAL_AUTH_STALE_S + .1):
                clock[0] = agent_peer.auth_checked + age
                agent_peer.last_rx = agent_peer.last_ping = clock[0]
                await asyncio.sleep(.05)
                held = rt.arbiter.robot(rid).holder is not None
                seen.append(held)
                if held:
                    try:
                        rt.cached_access(peer, [rid], 'O_OWN')
                        refused.append(None)
                    except LeaseError as error:
                        refused.append(error.code)
                    assert rt.field_approvals.get(rid) is not None
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            rt.agents.pop(rid, None)
            rt.field_approvals.pop(rid, None)
            rt.arbiter.revoke(rid, op=None)
    run(client, check)
    assert seen == [True, True, True, False], (seen, causes)
    assert refused == ['ROBOT_AUTH_PENDING'] * 3, refused
