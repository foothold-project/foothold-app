"""A3 (팀장 11/29 19:10): 임무는 사람이 보든 안 보든 돈다. 직접 조종 중에 화면을 떠나면 그 로봇만 그 자리에 선다.

탭 숨김 · 화면 닫힘 · 심장 박동 끊김 때 그 로봇의 임무가 돌고 있으면 같은 lease 를 임무 몫 (RUN, 사람 없음) 으로
넘긴다. 에이전트에는 아무것도 보내지 않는다 (lease 가 그대로라 임무가 끊기지 않음). 임무가 없거나 멈춰 있으면 지금
규칙 그대로 (lease null → STOP). STOP 은 언제나 이긴다."""
import itertools

import pytest

from apps.server.fh_server.leases import Actor, Arbiter


class Clock:
    def __init__(self):
        self.at = 0.0

    def __call__(self):
        return self.at


@pytest.fixture
def rig():
    clock = Clock()
    ids = itertools.count()
    a = Arbiter(clock, lambda: str(next(ids)))
    going = {'r': False}
    a.run_continues = lambda robot: going.get(robot, False)
    owner, other = Actor('a', 'sa', 'ca'), Actor('b', 'sb', 'cb')
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 1, stop_ref=1)
    assert a.robot('r').holder.actor == owner
    return clock, a, owner, other, going


def agent(effects):
    return [e.body for e in effects if e.target == 'agent']


def test_hidden_while_run_goes_hands_lease_to_run_without_stop(rig):
    """(a) 모두 재개 뒤 (USER lease 로 임무가 돎) 탭 숨김 → 임무 계속."""
    c, a, owner, other, going = rig
    lease = a.robot('r').holder.lease_id
    going['r'] = True
    effects = a.hidden('r', owner)
    assert agent(effects) == []  # no lease null, no STOP: the run keeps its lease
    h = a.robot('r').holder
    assert h.holder_type == 'RUN' and h.actor is None and h.lease_id == lease
    # The screen that left learns it no longer holds (no lease id), and everyone sees RUN.
    mine = [e for e in effects if e.target == owner.connection]
    assert mine and mine[0].body['holder']['holder_type'] == 'RUN' and mine[0].body['connection'] is None
    assert any(e.target == 'screens' and e.body['holder']['holder_type'] == 'RUN' for e in effects)
    assert [e.body['op'] for e in effects if e.target == 'audit'] == ['RELEASE']
    # A RUN holder never expires on a person's heartbeat.
    c.at += 60
    assert agent(a.tick()) == []
    assert a.robot('r').holder.holder_type == 'RUN'


def test_hidden_while_driving_stops_that_robot(rig):
    """(b) 직접 조종 중 (임무 없음 · 멈춘 임무) 탭 숨김 → 그 로봇만 섬 (지금 규칙)."""
    c, a, owner, other, going = rig
    a.take('q', owner)
    a.state('q', True, [0, 0, 0], 1, stop_ref=1)
    going['q'] = True  # another robot's run is not this one's
    effects = a.hidden('r', owner)
    assert agent(effects) == [{'t': 'lease', 'lease_id': None, 'holder_type': None},
                              {'t': 'stop', 'by_user_id': 'a', 'stop_ref': 2}]
    assert [e.cause for e in effects if e.target == 'agent'] == ['screen_hidden'] * 2
    assert a.robot('r').holder is None
    assert a.robot('q').holder.actor == owner


def test_stop_beats_run_holder_after_handoff(rig):
    """(c) 재개 뒤 정지 · 모두 정지 즉시 먹힘: RUN 으로 넘긴 뒤에도 STOP 은 바로 에이전트로."""
    c, a, owner, other, going = rig
    going['r'] = True
    a.hidden('r', owner)
    effects = a.stop('r', other)
    assert agent(effects) == [{'t': 'stop', 'by_user_id': 'b', 'stop_ref': 2}]


def test_take_and_request_after_handoff_follow_run_rules(rig):
    """(d) 넘긴 뒤 다시 조종: 담당자 · 총괄은 RUN 을 넘겨받는 안전 넘김 (lease null → STOP → 0 확인)."""
    c, a, owner, other, going = rig
    going['r'] = True
    a.hidden('r', owner)
    effects = a.take('r', owner)
    assert agent(effects)[0] == {'t': 'lease', 'lease_id': None, 'holder_type': None}
    assert agent(effects)[1]['t'] == 'stop'
    a.state('r', True, [0, 0, 0], 2, stop_ref=2)
    assert a.robot('r').holder.actor == owner and a.robot('r').holder.holder_type == 'USER'


def test_heartbeat_loss_while_run_goes_hands_to_run(rig):
    """화면이 조용히 사라짐 (15 s 심장 박동 없음): 임무가 돌면 임무 계속, 아니면 지금처럼 EXPIRE STOP."""
    c, a, owner, other, going = rig
    going['r'] = True
    c.at += 15
    effects = a.tick()
    assert agent(effects) == []
    assert a.robot('r').holder.holder_type == 'RUN'
    going['r'] = False
    a.take('q', owner)
    a.state('q', True, [0, 0, 0], 1, stop_ref=1)
    c.at += 15
    effects = a.tick()
    assert [e.body['t'] for e in effects if e.target == 'agent' and e.robot == 'q'] == ['lease', 'stop']


def test_default_arbiter_keeps_old_rule():
    """run_continues 를 걸지 않은 Arbiter (다른 부르는 곳) 는 예전 그대로 정지."""
    a = Arbiter(Clock(), lambda: 'x')
    owner = Actor('a', 'sa', 'ca')
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 1, stop_ref=1)
    assert [e['t'] for e in agent(a.hidden('r', owner))] == ['lease', 'stop']


# -- 실시간 층 (서버 소켓 · 시뮬 · 데모 로봇): 탭 숨김 · 화면 닫힘 · 정지 --
import time  # noqa: E402
from uuid import uuid4  # noqa: E402

from .test_realtime import app_token, receive, reply, screen, send, state, take  # noqa: E402
from .test_run_relay import demo_trial, hello, trial  # noqa: E402,F401


def _going(client, rid, status='MOVING'):
    rt = client.app.state.realtime
    async def put():
        rt.runs[str(rid)] = {'run_id': str(uuid4()), 'status': status}
    client.portal.call(put)
    return rt


def _unlatched(client, rid):
    rt = client.app.state.realtime
    for _ in range(40):
        async def read():
            return rt.arbiter.robot(str(rid)).latched
        if client.portal.call(read) is False:
            return
        time.sleep(.05)
    pytest.fail('agent state latched=false never reached the arbiter')


def _quiet(ag, timeout=.4):
    """에이전트에 lease · stop 이 오지 않음 (ping · 원격 측정은 무시)."""
    with pytest.raises(BaseException):
        receive(ag, predicate=lambda x: x.get('t') in ('lease', 'stop'), timeout=timeout)


@pytest.mark.parametrize('leave', ['hidden', 'close'])
def test_rt_leaving_while_run_goes_keeps_run_and_stop_still_wins(demo_trial, seeded, leave):
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as watcher:
            with screen(demo_trial, app_token(demo_trial)) as ws:
                lease = take(ws, ag, rid)
                ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER'})
                _unlatched(demo_trial, rid)
                rt = _going(demo_trial, rid)
                if leave == 'hidden':
                    send(ws, 'hidden', rid)  # the notice may come before the reply: read it first
                    gone = receive(ws, 'lease', predicate=lambda x: bool(x.get('holder')) and x['holder']['holder_type'] == 'RUN')
                    assert 'lease_id' not in gone
            _quiet(ag)
            h = rt.arbiter.robot(str(rid)).holder
            assert h.holder_type == 'RUN' and h.actor is None and h.lease_id == lease
            assert rt.runs[str(rid)]['lease_id'] == lease
            # (c) 정지는 RUN 으로 넘긴 뒤에도 바로 에이전트로.
            assert reply(watcher, send(watcher, 'stop', rid))['ok']
            assert receive(ag, 'stop')['cause'] == 'user_stop'


def test_rt_hidden_while_driving_stops_that_robot(demo_trial, seeded):
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            take(ws, ag, rid)
            ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER'})
            _unlatched(demo_trial, rid)
            _going(demo_trial, rid, status='PAUSED')  # 잠기지 않은 채 멈춘 임무를 손으로 조종 중
            assert reply(ws, send(ws, 'hidden', rid))['ok']
            assert receive(ag, 'lease')['lease_id'] is None
            assert receive(ag, 'stop')['cause'] == 'screen_hidden'


def test_handed_run_lease_goes_back_when_that_run_pauses_or_ends():
    """넘긴 RUN lease 는 그 임무가 멈추면 (STOP · 모두 정지) 비워 사람이 조종권을 받아 재개한다 (모두 재개).
    예약 실행의 RUN lease (넘김 아님) 는 멈춤으로 비우지 않는다 (예전 그대로 · 끝날 때만)."""
    from types import SimpleNamespace
    from apps.server.fh_server.realtime import Peer, Realtime
    rt = Realtime.__new__(Realtime)
    rt.clock = Clock()
    rt.arbiter = Arbiter(rt.clock, lambda: 'L')
    rt.arbiter.run_continues = rt.run_continues
    rt.runs, rt.agents, sent = {}, {'r': Peer(socket=None)}, []
    rt.apply = lambda effects: sent.extend(effects)
    owner = Actor('a', 'sa', 'ca')
    rt.arbiter.take('r', owner)
    rt.arbiter.state('r', True, [0, 0, 0], 1, stop_ref=1)
    rt.arbiter.robot('r').latched = False
    rt.runs['r'] = {'run_id': 'run-1', 'status': 'MOVING'}
    rt.arbiter.hidden('r', owner)
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN'
    rt.runs['r']['status'] = 'MOVING'
    rt.run_lease_end('r')
    assert sent == []
    rt.runs['r']['status'] = 'PAUSED'
    rt.run_lease_end('r')
    assert [(e.body['t'], e.cause) for e in sent if e.target == 'agent'] == [('lease', 'run_paused'), ('stop', 'run_paused')]
    # 예약 실행 RUN lease (넘김 표시 없음 · 다른 임무): 멈춤으로는 비우지 않음
    sent.clear()
    from apps.server.fh_server.leases import Holder
    rt.arbiter.robot('r').holder = Holder(None, 'S', 0, 0, 'RUN')
    rt.runs['r'] = {'run_id': 'run-2', 'status': 'PAUSED', 'lease_id': 'S', 'handoff': 'run-1'}
    rt.run_lease_end('r')
    assert sent == []
    rt.runs['r']['status'] = 'COMPLETED'
    rt.run_lease_end('r')
    assert [e.cause for e in sent if e.target == 'agent'] == ['run_finished', 'run_finished']
