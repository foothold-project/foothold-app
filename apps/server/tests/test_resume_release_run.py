"""모두 정지 → 모두 재개 → 돌려주기 뒤에도 임무는 계속 (8830 11/29 19:37:50 K-02 · 03 · 05 · 07 · 08).

예약 임무가 RUN lease 로 돌다가 총괄이 「모두 정지」 → 「모두 재개」 (take → unlock → 0 → resume, 결정 78) → 「돌려주기」
(lease.release). 고치기 전에는 돌려주기가 lease null → STOP 이라 에이전트가 임무를 PAUSED 로 세우고 10 분 뒤
CANCELED PAUSE_TIMEOUT. 규칙 (lead): 임무는 보든 안 보든 돈다. 사람이 직접 조종할 때만 선다. 그래서 돌고 있는
임무의 USER lease 를 놓으면 같은 lease 를 임무 몫 (RUN, 사람 없음) 으로 둔다 (A3 Arbiter.to_run 과 같은 길).
멈춘 임무를 손으로 몰다 놓으면 지금처럼 lease null → STOP."""
import itertools
from datetime import timedelta
from uuid import uuid4

import pytest

from apps.server.fh_server import scheduler as S
from apps.server.fh_server.leases import Actor, Arbiter
from .test_realtime import app_token, receive, reply, screen, send
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, run_ticks, slot_row  # noqa: F401


class Clock:
    def __init__(self):
        self.at = 0.0

    def __call__(self):
        return self.at


def _rig(going):
    clock, ids = Clock(), itertools.count()
    a = Arbiter(clock, lambda: str(next(ids)))
    a.run_continues = lambda robot: going
    owner = Actor('a', 'sa', 'ca')
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 1, stop_ref=1)
    return clock, a, owner


def _agent(effects):
    return [(e.body['t'], e.cause) for e in effects if e.target == 'agent']


def test_release_while_run_goes_hands_lease_to_run():
    clock, a, owner = _rig(True)
    lease = a.robot('r').holder.lease_id
    effects = a.release('r', owner)
    assert _agent(effects) == []  # nothing to the agent: the run keeps its lease and keeps going
    h = a.robot('r').holder
    assert (h.holder_type, h.actor, h.lease_id) == ('RUN', None, lease)
    mine = [e for e in effects if e.target == owner.connection]
    assert mine and mine[0].body['connection'] is None  # the releasing screen no longer holds
    clock.at += 700  # past the agent's 600 s pause timeout: a RUN holder never expires on a heartbeat
    assert _agent(a.tick()) == [] and a.robot('r').holder.holder_type == 'RUN'


def test_release_while_driving_still_stops():
    clock, a, owner = _rig(False)
    assert _agent(a.release('r', owner)) == [('lease', 'lease_release'), ('stop', 'lease_release')]
    assert a.robot('r').holder is None


def test_admin_return_to_nobody_while_run_goes_hands_lease_to_run():
    """총괄 회수 뒤 「돌려주기」 에 돌려받을 사람이 없으면 (놓기와 같음): 돌고 있는 임무는 계속."""
    clock, a, owner = _rig(True)
    boss = Actor('z', 'sz', 'cz', role='ORG_ADMIN')
    a.release('r', owner)  # now RUN; take it back as a person first
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    a.recall('r', boss)
    a.state('r', True, [0, 0, 0], 3, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == boss
    effects = a.return_('r', boss, reachable=lambda actor, granted: False)
    assert _agent(effects) == [] and a.robot('r').holder.holder_type == 'RUN'


def _pump_until(agent, cond, n=20):
    for _ in range(n):
        agent.pump()
        if cond():
            return True
    return False


def test_stop_all_resume_all_release_keeps_scheduled_run_running(demo, seeded):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    slot_id = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=3)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        from .test_realtime import hello
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        assert rt.arbiter.robot(rid).holder.holder_type == 'RUN'
        with screen(client, app_token(client)) as sc:
            send(sc, 'sub', robots=[rid], streams=['state'])
            # 모두 정지: a person's STOP latches; the agent pauses the run STOPPED_BY_USER.
            assert reply(sc, send(sc, 'stop', rid))['ok']
            agent.pump()
            assert agent.latched
            agent.run = {**agent.run, 'status': 'PAUSED', 'wait_reason': 'STOPPED_BY_USER'}
            agent.pump()
            # 모두 재개: take → unlock → 0 → resume under the person's USER lease.
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            assert _pump_until(agent, lambda: (rt.arbiter.robot(rid).holder or None) is not None
                               and rt.arbiter.robot(rid).holder.holder_type == 'USER')
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            assert reply(sc, send(sc, 'unlock', rid, lease_id=lease, stop_gen=agent.gen))['ok']
            assert _pump_until(agent, lambda: rt.arbiter.robot(rid).latched is False)
            assert reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run_id,
                                  screen_id=str(uuid4()), op='resume'))['ok']
            agent.pump()
            # (a) the mission runs again.
            assert agent.run['status'] == 'MOVING'
            assert _pump_until(agent, lambda: (rt.agents[rid].state.get('reported_run') or {}).get('status') == 'MOVING')
            # 돌려주기: release right after a fresh state.
            before = len(agent.seen)
            agent.pump()
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            # (b) nothing tells the agent to let go: no lease null, no STOP. The run stays MOVING under RUN.
            assert [f for f in agent.seen[before:] if f.get('t') in ('lease', 'stop')] == []
            h = rt.arbiter.robot(rid).holder
            assert h is not None and (h.holder_type, h.actor, h.lease_id) == ('RUN', None, lease)
            # Ten minutes and more later (the agent's PAUSE_TIMEOUT is 600 s): still running, slot STARTED.
            clock[0] += timedelta(minutes=11)
            run_ticks(client, sched, agent, 5)
            assert agent.run['status'] == 'MOVING'
            assert [f for f in agent.seen[before:] if f.get('t') in ('lease', 'stop')] == []
            assert slot_row(seeded, slot_id)['state'] == 'STARTED'
            # The run ends: its RUN lease goes back and the slot is DONE.
            agent.run = {**agent.run, 'status': 'COMPLETED'}
            assert run_ticks(client, sched, agent, 20, until=lambda: slot_row(seeded, slot_id)['state'] == 'DONE')
            assert rt.arbiter.robot(rid).holder is None


def test_release_while_paused_run_is_driven_by_hand_still_stops(demo, seeded):
    """멈춘 임무 (PAUSED) 를 손으로 몰다 놓으면 지금 규칙: lease null → STOP."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    slot_id = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=3)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        from .test_realtime import hello
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']  # takes over the run: it pauses
            assert _pump_until(agent, lambda: (rt.arbiter.robot(rid).holder or None) is not None
                               and rt.arbiter.robot(rid).holder.holder_type == 'USER')
            assert agent.run['status'] == 'PAUSED'
            lease = receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']
            agent.pump()
            before = len(agent.seen)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            got = [(f['t'], f.get('cause')) for f in agent.seen[before:] if f.get('t') in ('lease', 'stop')]
            assert got == [('lease', 'lease_release'), ('stop', 'lease_release')]
            assert rt.arbiter.robot(rid).holder is None
