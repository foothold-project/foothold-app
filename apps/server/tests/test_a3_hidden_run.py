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


def _snap(run_id, status):
    return {'run_id': run_id, 'status': status, 'step': 0, 'progress': {'done': 0, 'total': 2},
            'wait_reason': 'STOPPED_BY_USER' if status == 'PAUSED' else None, 'fail_code': None}


def _going(client, ag, rid, status='MOVING', projection=None):
    """에이전트가 지금 보고하는 임무 (reported_run, 잠김 아님). projection = 늦게 고쳐지는 self.runs 표에 남은 다른 상태."""
    rt = client.app.state.realtime
    run_id = str(uuid4())
    ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER', 'reported_run': _snap(run_id, status)})
    for _ in range(40):
        async def read():
            return (rt.agents[str(rid)].state.get('reported_run') or {}).get('status')
        if client.portal.call(read) == status:
            break
        time.sleep(.05)
    if projection:
        async def put():
            rt.runs[str(rid)] = {'run_id': run_id, 'status': projection}
        client.portal.call(put)
    return rt, run_id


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


@pytest.mark.parametrize('leave,projection', [('hidden', None), ('close', None), ('hidden', 'PAUSED')])
def test_rt_leaving_while_run_goes_keeps_run_and_stop_still_wins(demo_trial, seeded, leave, projection):
    """projection PAUSED = 표는 늦어 아직 멈춤이지만 에이전트는 이미 다시 돎 (Codex P1 거꾸로 방향): 임무 계속."""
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
                rt, run_id = _going(demo_trial, ag, rid, projection=projection)
                if leave == 'hidden':
                    send(ws, 'hidden', rid)  # the notice may come before the reply: read it first
                    gone = receive(ws, 'lease', predicate=lambda x: bool(x.get('holder')) and x['holder']['holder_type'] == 'RUN')
                    assert 'lease_id' not in gone
            _quiet(ag)
            h = rt.arbiter.robot(str(rid)).holder
            assert h.holder_type == 'RUN' and h.actor is None and h.lease_id == lease
            assert rt.handoffs[str(rid)] == (run_id, lease)
            # (c) 정지는 RUN 으로 넘긴 뒤에도 바로 에이전트로.
            assert reply(watcher, send(watcher, 'stop', rid))['ok']
            assert receive(ag, 'stop')['cause'] == 'user_stop'


@pytest.mark.parametrize('status,projection', [('PAUSED', None), ('PAUSED', 'MOVING')])
def test_rt_hidden_while_driving_stops_that_robot(demo_trial, seeded, status, projection):
    """잠기지 않은 채 멈춘 임무를 손으로 조종 중. projection MOVING = 표는 늦어 아직 돎 (Codex P1): 그래도 STOP."""
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            take(ws, ag, rid)
            ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER'})
            _unlatched(demo_trial, rid)
            _going(demo_trial, ag, rid, status=status, projection=projection)
            assert reply(ws, send(ws, 'hidden', rid))['ok']
            assert receive(ag, 'lease')['lease_id'] is None
            assert receive(ag, 'stop')['cause'] == 'screen_hidden'


def _bare():
    from apps.server.fh_server.realtime import Peer, Realtime
    rt = Realtime.__new__(Realtime)
    rt.clock = Clock()
    rt.arbiter = Arbiter(rt.clock, lambda: 'L')
    rt.arbiter.run_continues = rt.run_continues
    peer = Peer(socket=None)
    rt.runs, rt.agents, sent = {}, {'r': peer}, []
    rt.apply = lambda effects: sent.extend(effects)
    owner = Actor('a', 'sa', 'ca')
    rt.arbiter.take('r', owner)
    rt.arbiter.state('r', True, [0, 0, 0], 1, stop_ref=1)
    rt.arbiter.robot('r').latched = False
    from uuid import NAMESPACE_URL, uuid5
    peer.state = {'latched': False, 'phone_reported': True, 'reported_run': {'run_id': 'run-1', 'status': 'MOVING'},
                  'controller_device': str(uuid5(NAMESPACE_URL, 'fh-server-relay:r'))}
    peer.state_received_at = 0.0
    return rt, peer, owner, sent


def _live(rt, peer, run_id, status):
    peer.state['reported_run'] = {'run_id': run_id, 'status': status}
    rt.handoff_live('r')


def test_handed_run_lease_goes_back_when_that_run_pauses_or_ends():
    """넘긴 RUN lease 는 에이전트 지금 보고가 그 임무 (같은 run id) 의 멈춤 · 끝 · 사라짐을 말할 때만 비운다.
    늦은 기록 표 (self.runs) 의 PAUSED · 옛 임무 끝은 지금 lease 를 거두지 않는다 (Codex 304054fa P2 · r2 P1)."""
    rt, peer, owner, sent = _bare()
    rt.arbiter.hidden('r', owner)
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN' and rt.handoffs['r'] == ('run-1', 'L')
    _live(rt, peer, 'run-1', 'MOVING')
    for stale in ({'run_id': 'run-1', 'status': 'PAUSED'}, {'run_id': 'run-0', 'status': 'COMPLETED', 'lease_id': 'L'}):
        rt.runs['r'] = stale  # a lagging or replayed durable report
        rt.run_lease_end('r')
    assert sent == [] and rt.arbiter.robot('r').holder.holder_type == 'RUN'
    _live(rt, peer, 'run-1', 'PAUSED')
    assert [(e.body['t'], e.cause) for e in sent if e.target == 'agent'] == [('lease', 'run_paused'), ('stop', 'run_paused')]
    assert 'r' not in rt.handoffs


@pytest.mark.parametrize('status', ['FAILED', 'COMPLETED', None])
def test_handed_lease_goes_back_when_live_run_ends_without_durable_report(status):
    """PREPARING 중 실패처럼 기록 없이 끝나도 (Codex r2 P2) 지금 보고로 lease 를 비운다. 보고에서 사라져도 같음."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PREPARING'}
    rt.arbiter.hidden('r', owner)
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN'
    if status is None:
        peer.state['reported_run'] = None
        rt.handoff_live('r')
    else:
        _live(rt, peer, 'run-1', status)
    assert [(e.body['t'], e.cause) for e in sent if e.target == 'agent'] == [('lease', 'run_finished'), ('stop', 'run_finished')]
    assert rt.arbiter.robot('r').holder is None


def test_schedule_run_lease_path_unchanged():
    """예약 실행 RUN lease (넘김 아님): 멈춤으로는 비우지 않음 · 끝나면 예전처럼 반납."""
    rt, peer, owner, sent = _bare()
    from apps.server.fh_server.leases import Holder
    rt.arbiter.robot('r').holder = Holder(None, 'S', 0, 0, 'RUN')
    rt.runs['r'] = {'run_id': 'run-2', 'status': 'PAUSED', 'lease_id': 'S'}
    rt.run_lease_end('r'); rt.handoff_live('r')
    assert sent == []
    rt.runs['r']['status'] = 'COMPLETED'
    rt.run_lease_end('r')
    assert [e.cause for e in sent if e.target == 'agent'] == ['run_finished', 'run_finished']


@pytest.mark.parametrize('case', ['stale', 'latched', 'paused', 'queued_pause', 'queued_abort', 'phone_hub'])
def test_no_handoff_without_fresh_live_moving_report_or_with_queued_pause(case):
    """판정은 에이전트가 0.5 s 안에 보낸 reported_run 만 (Codex P1). 대기 중 pause/abort 가 있으면 넘기지 않고 STOP (Codex P2)."""
    rt, peer, owner, sent = _bare()
    rt.runs['r'] = {'run_id': 'run-1', 'status': 'MOVING'}  # the lagging projection always says moving
    if case == 'stale':
        rt.clock.at = 0.6
    elif case == 'latched':
        peer.state['latched'] = True
    elif case == 'paused':
        peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    elif case == 'phone_hub':
        peer.state['controller_device'] = 'a-phone-device'  # a phone-direct mission owns the Hub (Codex r2 P2)
    else:
        peer.queue.put_nowait({'t': 'run.control', 'op': case.split('_')[1], 'run_id': 'run-1', 'lease_id': 'L'})
    effects = rt.arbiter.hidden('r', owner)
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']
    assert rt.arbiter.robot('r').holder is None


def test_handoff_drops_queued_manual_input_and_send_gate_rechecks_holder():
    """Codex r3 P1: 넘길 때 대기 중 cmd · unlock 은 버리고, 보낼 때 USER holder · 같은 lease 를 다시 본다. STOP · run.control 은 남김."""
    rt, peer, owner, sent = _bare()
    for t in ('cmd', 'unlock', 'stop'):
        peer.queue.put_nowait({'t': t, 'lease_id': 'L'})
    rt.arbiter.hidden('r', owner)
    assert [item['t'] for item in peer.queue._queue] == ['stop']
    assert rt.blocked_agent_control(peer, {'t': 'cmd', 'lease_id': 'L', 'axes': [0.3, 0, 0]})
    assert rt.blocked_agent_control(peer, {'t': 'unlock', 'lease_id': 'L', 'stop_gen': 1})


def test_pause_taken_by_writer_but_not_sent_still_wins():
    """Codex r4 P1: 기록기가 대기열에서 꺼내 보냄 잠금을 기다리는 pause 도 넘김을 막는다 (STOP). 보낸 뒤엔 다시 넘김 가능."""
    rt, peer, owner, sent = _bare()
    peer.halts = {'req-1'}
    assert [e.body['t'] for e in rt.arbiter.hidden('r', owner) if e.target == 'agent'] == ['lease', 'stop']
    rt2, peer2, owner2, _ = _bare()
    peer2.halts = {'req-2'}
    peer2.run_replies = {}
    rt2.run_delivered(peer2, {'request_id': 'req-2'}, True)
    assert not peer2.halts
    rt2.arbiter.hidden('r', owner2)
    assert rt2.arbiter.robot('r').holder.holder_type == 'RUN'


def test_scheduler_release_spares_a_handed_lease():
    """Codex r5 P1: 예약 칸 정리 (_release) 는 떠난 사람이 다른 임무에 넘긴 lease 를 거두지 않는다."""
    from types import SimpleNamespace
    from apps.server.fh_server.scheduler import Scheduler
    rt, peer, owner, sent = _bare()
    rt.scheduled_runs = {}
    rt.arbiter.hidden('r', owner)
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN'
    Scheduler._release(SimpleNamespace(rt=rt), 'r', None)
    assert sent == [] and rt.arbiter.robot('r').holder.holder_type == 'RUN'


def _resumed(rt, peer, at=0.0):
    rt.clock.at = at
    peer.run_replies = {}
    rt.run_delivered(peer, {'t': 'run.control', 'op': 'resume', 'run_id': 'run-1', 'request_id': 'res-1'}, True)


def test_resume_just_sent_keeps_mission_when_leaving_before_next_report():
    """Codex r6 P2: 에이전트에 재개를 보낸 직후 (다음 state 전) 떠나도 재개한 임무는 계속. 지금 보고가 아직 PAUSED 여도
    재개 확인 창 (1 s) 안이면 넘기고, 창 안의 PAUSED 보고로는 lease 를 거두지 않는다. 손 입력은 버린다."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}  # the report predates the resume
    _resumed(rt, peer)
    peer.queue.put_nowait({'t': 'cmd', 'lease_id': 'L'})
    rt.clock.at = 0.05
    effects = rt.arbiter.hidden('r', owner)
    assert [e for e in effects if e.target == 'agent'] == []
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN' and rt.handoffs['r'] == ('run-1', 'L')
    assert list(peer.queue._queue) == []
    rt.clock.at = 0.15
    _live(rt, peer, 'run-1', 'PAUSED')  # one more report sent before the agent took the resume
    assert sent == [] and rt.arbiter.robot('r').holder.holder_type == 'RUN'
    _live(rt, peer, 'run-1', 'MOVING')  # confirmed
    rt.clock.at = 3.0
    _live(rt, peer, 'run-1', 'PAUSED')  # a later real pause (STOP · 모두 정지) gives the lease back at once
    assert [(e.body['t'], e.cause) for e in sent if e.target == 'agent'] == [('lease', 'run_paused'), ('stop', 'run_paused')]


def test_unconfirmed_resume_gives_lease_back_after_window():
    """재개가 확인되지 않으면 (에이전트가 거절 · 무시) 창이 지난 뒤 PAUSED 보고로 lease 를 비운다 (STOP)."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    _resumed(rt, peer)
    rt.arbiter.hidden('r', owner)
    rt.clock.at = 1.2
    peer.state_received_at = 1.2
    _live(rt, peer, 'run-1', 'PAUSED')
    assert [(e.body['t'], e.cause) for e in sent if e.target == 'agent'] == [('lease', 'run_paused'), ('stop', 'run_paused')]


@pytest.mark.parametrize('case', ['late', 'other_run', 'paused_after', 'queued_only'])
def test_resume_window_is_narrow(case):
    """창 밖 · 다른 임무 재개 · 재개 뒤 보낸 pause · 아직 보내지 않은 (대기열) 재개 는 지금 규칙 그대로 STOP."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    if case == 'queued_only':
        peer.queue.put_nowait({'t': 'run.control', 'op': 'resume', 'run_id': 'run-1', 'lease_id': 'L'})
    elif case == 'other_run':
        peer.run_replies = {}
        rt.run_delivered(peer, {'t': 'run.control', 'op': 'resume', 'run_id': 'run-9', 'request_id': 'x'}, True)
    else:
        _resumed(rt, peer)
        if case == 'paused_after':
            rt.run_delivered(peer, {'t': 'run.control', 'op': 'pause', 'run_id': 'run-1', 'request_id': 'p'}, True)
    rt.clock.at = 1.1 if case == 'late' else 0.05
    peer.state_received_at = rt.clock.at
    effects = rt.arbiter.hidden('r', owner)
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']


def test_stop_closes_resume_window():
    """STOP 이 재개 창을 닫아, 넘긴 뒤 STOP 으로 멈춘 PAUSED 보고는 바로 lease 를 비운다."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    _resumed(rt, peer)
    rt.clock.at = 0.05
    rt.arbiter.hidden('r', owner)
    from apps.server.fh_server.leases import Effect
    from apps.server.fh_server.realtime import Realtime
    rt.effect_depth, rt.owner_uncertain, rt.robot_changes = 0, False, set()
    peer.simulation = True
    rt.put, rt.finish_effects = (lambda peer, body: True), (lambda: None)
    Realtime.apply(rt, [Effect('agent', 'r', {'t': 'stop', 'by_user_id': None}, 'user_stop')])  # the real STOP path
    rt.apply = lambda effects: sent.extend(effects)
    assert 'resumed' not in peer.__dict__
    _live(rt, peer, 'run-1', 'PAUSED')
    assert [e.cause for e in sent if e.target == 'agent'] == ['run_paused', 'run_paused']


@pytest.mark.parametrize('case', ['rejected', 'driving'])
def test_rejected_resume_or_manual_drive_closes_window(case):
    """Codex r7 P2: 에이전트가 그 재개를 거절했다고 보고했거나 (run_result REJECTED, 같은 request id) 사람이
    다시 손으로 몰면 창을 닫는다. 그 뒤 숨기면 지금 규칙 그대로 lease null → STOP."""
    rt, peer, owner, sent = _bare()
    peer.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    _resumed(rt, peer)
    rt.clock.at = 0.05
    if case == 'rejected':
        rt.accept_resume_result(peer, {'request_id': 'other', 'op': 'resume', 'run_id': 'run-1',
                                       'status': 'REJECTED', 'code': 'RESUME_REJECTED'})
        assert peer.resumed  # another request's refusal does not close it
        rt.accept_resume_result(peer, {'request_id': 'res-1', 'op': 'resume', 'run_id': 'run-1',
                                       'status': 'REJECTED', 'code': 'RESUME_REJECTED'})
    else:
        rt.manual_input(peer, (0.4, 0, 0))
    effects = rt.arbiter.hidden('r', owner)
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']


@pytest.mark.parametrize('case', ['pause_then_drive', 'pause_only', 'drive_only', 'axes_held'])
def test_recent_pause_or_manual_drive_blocks_handoff_on_stale_moving(case):
    """Codex r8 P1: 보고가 아직 MOVING 이어도 방금 (1 s 안) 보낸 pause · abort 나 0 이 아닌 손 입력이 있으면
    넘기지 않는다 (lease null → STOP). 손 입력이 남아 있어도 같다."""
    rt, peer, owner, sent = _bare()
    peer.run_replies = {}
    if case.startswith('pause'):
        rt.run_delivered(peer, {'t': 'run.control', 'op': 'pause', 'run_id': 'run-1', 'request_id': 'p'}, True)
    rt.clock.at = 0.05
    if case in ('pause_then_drive', 'drive_only'):
        rt.manual_input(peer, (0.4, 0, 0))
        rt.manual_input(peer, (0, 0, 0))
    elif case == 'axes_held':
        peer.server_drive_axes = (0.4, 0, 0)
    rt.clock.at = 0.3
    peer.state_received_at = 0.3  # a fresh frame that still says MOVING
    effects = rt.arbiter.hidden('r', owner)
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']


def test_pause_then_resume_still_hands_off_and_old_pause_expires():
    """pause 뒤 resume 을 보냈으면 재개 창이 이긴다. 1 s 넘은 pause · 손 입력은 넘김을 막지 않는다."""
    rt, peer, owner, sent = _bare()
    peer.run_replies = {}
    rt.run_delivered(peer, {'t': 'run.control', 'op': 'pause', 'run_id': 'run-1', 'request_id': 'p'}, True)
    rt.manual_input(peer, (0.4, 0, 0)); rt.manual_input(peer, (0, 0, 0))
    rt.clock.at = 1.5
    peer.state_received_at = 1.5
    rt.arbiter.hidden('r', owner)
    assert rt.arbiter.robot('r').holder.holder_type == 'RUN'
    rt2, peer2, owner2, _ = _bare()
    peer2.run_replies = {}
    peer2.state['reported_run'] = {'run_id': 'run-1', 'status': 'PAUSED'}
    rt2.run_delivered(peer2, {'t': 'run.control', 'op': 'pause', 'run_id': 'run-1', 'request_id': 'p'}, True)
    rt2.clock.at = 0.1
    rt2.run_delivered(peer2, {'t': 'run.control', 'op': 'resume', 'run_id': 'run-1', 'request_id': 'r'}, True)
    rt2.clock.at = 0.2
    rt2.arbiter.hidden('r', owner2)
    assert rt2.arbiter.robot('r').holder.holder_type == 'RUN'
