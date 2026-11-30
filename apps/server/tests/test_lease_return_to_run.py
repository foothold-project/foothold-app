"""조종 끝 · 임무에 돌려주기 (시안 proposal-1130 1 절 표 「이어 간 뒤 조종권을 임무에 돌려주기」 · mai 권장 안, 팀장 미확정).

시안 표의 흐름 그대로: 임무 (RUN) 가 쥐고 걷는 중 → 사람이 조종권을 받음 (run_takeover, 임무 PAUSED) →
「임무 이어 가기」 (run.control resume + lease_id) → 사람이 조종권을 놓음 (lease.release). 놓을 때 임무가 돌고
있으면 같은 lease 를 임무 (RUN) 가 다시 쥐고 정지 잠금은 없다. 그 일은 누가 · 언제 돌려줬는지 사건으로 남는다.

표의 「조종 끝내기」 줄: 이어 가지 않고 놓으면 지금 규칙 그대로 (서버 변경 없음, 화면만 바뀜). 표는 「정지 잠금」 이라
적었지만 지금 서버는 lease null → STOP(cause lease_release) 이고 lease_release 는 HOLD_CAUSES 라 에이전트는 0 으로
세우기만 하고 잠그지 않는다 (팀장 11/28 19:24). 시험은 지금 코드의 규칙을 지킨다: 임무 PAUSED · 쥔 사람 없음.
정지 (빨간 단추) 는 누구 것이든 바로 몸을 잠그고, 돌려주기로 풀리지 않는다.
다른 사람 · 다른 연결의 놓기, 지난 lease 로 보낸 이어 가기는 돌려주기를 일으키지 못한다.
"""
import time
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import scheduler as S
from apps.server.fh_server.models import Event, LeaseLog
from .test_realtime import app_token, drain_audit, hello, receive, reply, screen, send
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import FakeAgent, T0, add_slot, agent_ws, demo, run_ticks, slot_row  # noqa: F401

HANDBACK = 'RUN_HANDBACK'


def _pump_until(agent, cond, n=20):
    for _ in range(n):
        agent.pump()
        if cond():
            return True
    return False


def _holder(rt, rid):
    return rt.arbiter.robot(rid).holder


def _start_run(client, sched, clock, seeded):
    """임무 (RUN) 가 쥐고 걷는 로봇 하나 (조종 전 그림)."""
    rid = str(seeded['robots']['mine'])
    slot_id = add_slot(seeded, synthetic_assignment(seeded))
    clock[0] = T0 + timedelta(minutes=3)
    return rid, slot_id


def _take_during_run(rt, agent, sc, rid):
    """조종 시작 (담당자): 임무를 PAUSED 로 두고 조종권을 넘김 (run_takeover)."""
    assert reply(sc, send(sc, 'lease.take', rid))['ok']
    assert _pump_until(agent, lambda: _holder(rt, rid) is not None and _holder(rt, rid).holder_type == 'USER')
    assert agent.run['status'] == 'PAUSED' and not agent.latched
    return receive(sc, 'lease', predicate=lambda m: m.get('lease_id'))['lease_id']


def _resume(rt, agent, sc, rid, lease, run_id):
    assert reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run_id,
                          screen_id=str(uuid4()), op='resume'))['ok']
    agent.pump()
    assert agent.run['status'] == 'MOVING'
    assert _pump_until(agent, lambda: (rt.agents[rid].state.get('reported_run') or {}).get('status') == 'MOVING')
    agent.pump()  # a fresh state right before the release (the real agent streams it at 10 Hz)


def _lease_frames(agent, before):
    return [(f['t'], f.get('cause')) for f in agent.seen[before:] if f.get('t') in ('lease', 'stop')]


def _events(seeded, code):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with DBSession(engine) as db:
            return [(e.code, e.user_id, e.at, e.message, e.message_code, e.message_params, e.data)
                    for e in db.scalars(select(Event).where(Event.code == code))]
    finally:
        engine.dispose()


def _release_logs(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with DBSession(engine) as db:
            return [(r.user_id, r.end_reason) for r in db.scalars(select(LeaseLog).where(LeaseLog.op == 'RELEASE'))]
    finally:
        engine.dispose()


def _wait_events(seeded, code, n=1, timeout=4.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        rows = _events(seeded, code)
        if len(rows) >= n:
            return rows
        time.sleep(.05)
    return _events(seeded, code)


def test_a_take_resume_release_gives_lease_back_to_run_without_latch(demo, seeded):
    """(a) 표 「이어 간 뒤 조종권을 임무에 돌려주기」: 놓으면 임무 (RUN) 가 같은 lease 를 다시 쥐고 계속 걷는다."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(rt, agent, sc, rid)
            _resume(rt, agent, sc, rid, lease, run_id)
            before = len(agent.seen)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _lease_frames(agent, before) == []  # no lease null, no STOP to the robot
            h = _holder(rt, rid)
            assert (h.holder_type, h.actor, h.lease_id) == ('RUN', None, lease)
            assert not agent.latched and rt.arbiter.robot(rid).latched is False
            # Past the agent's 600 s pause timeout: the mission still walks, the slot is still running.
            clock[0] += timedelta(minutes=11)
            run_ticks(client, sched, agent, 5)
            assert agent.run['status'] == 'MOVING' and not agent.latched
            assert _lease_frames(agent, before) == []
            assert slot_row(seeded, slot_id)['state'] == 'STARTED'


def test_b_handback_is_recorded_with_who_and_when(demo, seeded):
    """(b) 돌려준 일은 사건으로: 누가 (user_id · 이름) · 언제 (at · 문장 머리 시각) · 어느 로봇. 문장은 사건 문장 결
    (RUN_PAUSE_TAKEOVER 「{robot} 실행을 일시정지하고 {person}님이 조종권을 받았습니다.」 의 짝)."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(rt, agent, sc, rid)
            _resume(rt, agent, sc, rid, lease, run_id)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _holder(rt, rid).holder_type == 'RUN'
    rows = _wait_events(seeded, HANDBACK)
    assert len(rows) == 1, rows
    code, user, at, message, message_code, params, data = rows[0]
    assert user == seeded['users']['one'] and at is not None
    assert message_code == HANDBACK and params['person'] == 'one' and params['robot']
    assert data.get('reason') == 'manual'  # mai 18:16: the row carries why (RunHandbackReason), the web tells them apart
    assert message.endswith(f"one님이 {params['robot']} 조종권을 실행에 돌려주었습니다.")  # the person's sentence, not AUTO
    assert '연결이 끊겨' not in message
    # The plain «조종을 끝냈습니다» RELEASE event is not written for the same act (one row, one meaning).
    assert _events(seeded, 'RELEASE') == []
    # The lease history keeps a RELEASE row for the person, with the reason.
    assert (seeded['users']['one'], 'manual') in _release_logs(seeded)


def test_c_release_without_resume_still_latches(demo, seeded):
    """(c) 표 「조종 끝내기」: 이어 가지 않고 놓으면 지금처럼 lease null → STOP (0 으로 섬, 임무 PAUSED) · 돌려주기 사건 없음."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        with screen(client, app_token(client)) as sc:
            _take_during_run(rt, agent, sc, rid)
            agent.pump()
            before = len(agent.seen)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _lease_frames(agent, before) == [('lease', 'lease_release'), ('stop', 'lease_release')]
            # Today's rule (HOLD_CAUSES, owner 11/28 19:24): lease_release stands the robot at zero without a
            # latch; the mission stays PAUSED (the agent's 600 s PAUSE_TIMEOUT) and nobody holds the lease.
            assert _holder(rt, rid) is None and agent.run['status'] == 'PAUSED' and not agent.latched
    assert _wait_events(seeded, 'RELEASE')
    drain_audit(client, client.app.state.realtime)
    assert _events(seeded, HANDBACK) == []


def test_d_stop_latches_and_is_not_undone_by_the_return(demo, seeded):
    """(d) 정지는 누구 것이든 바로 잠그고, 돌려주기가 풀지 않는다.
    1) 이어 간 뒤 사람이 쥔 채 다른 사람 (총괄) 이 정지 → 놓아도 임무에 돌아가지 않음 (잠긴 채 lease null → STOP).
    2) 돌려준 뒤 (RUN) 정지 → 바로 잠김, 잠금을 푸는 것은 아무것도 가지 않음."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc, screen(client, app_token(client, 'admin')) as boss:
            lease = _take_during_run(rt, agent, sc, rid)
            _resume(rt, agent, sc, rid, lease, run_id)
            before = len(agent.seen)
            assert reply(boss, send(boss, 'stop', rid))['ok']
            agent.pump()
            assert agent.latched and ('stop', 'user_stop') in _lease_frames(agent, before)
            agent.run = {**agent.run, 'status': 'PAUSED', 'wait_reason': 'STOPPED_BY_USER'}
            assert _pump_until(agent, lambda: rt.arbiter.robot(rid).latched is True)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _holder(rt, rid) is None and agent.latched
            assert not any(f.get('t') == 'unlock' for f in agent.seen[before:])
    drain_audit(client, client.app.state.realtime)
    assert _events(seeded, HANDBACK) == []


def test_d2_stop_after_handback_latches_at_once(demo, seeded):
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc, screen(client, app_token(client, 'two')) as two:
            lease = _take_during_run(rt, agent, sc, rid)
            _resume(rt, agent, sc, rid, lease, run_id)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _holder(rt, rid).holder_type == 'RUN'
            before = len(agent.seen)
            assert reply(two, send(two, 'stop', rid))['ok']  # a non-owner's STOP still counts
            agent.pump()
            assert agent.latched and ('stop', 'user_stop') in _lease_frames(agent, before)
            run_ticks(client, sched, agent, 5)
            assert agent.latched and not any(f.get('t') == 'unlock' for f in agent.seen[before:])


def test_e_other_user_or_other_connection_release_cannot_trigger_return(demo, seeded):
    """(e) 놓기는 쥔 연결만: 다른 사람 · 같은 사람의 다른 화면이 보낸 lease.release 는 거절되고 아무것도 바뀌지 않음."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc, screen(client, app_token(client, 'two')) as two, \
                screen(client, app_token(client)) as same_user_other_screen:
            lease = _take_during_run(rt, agent, sc, rid)
            _resume(rt, agent, sc, rid, lease, run_id)
            before = len(agent.seen)
            for other in (two, same_user_other_screen):
                assert not reply(other, send(other, 'lease.release', rid))['ok']
                agent.pump()
                h = _holder(rt, rid)
                assert (h.holder_type, h.lease_id, h.actor.user) == ('USER', lease, str(seeded['users']['one']))
            assert _lease_frames(agent, before) == []
            # Checked while the holder's screen is still open: closing it later is the automatic
            # disconnect handback (RUN_HANDBACK_AUTO), not something the refused releases caused.
            drain_audit(client, rt)
            assert _events(seeded, HANDBACK) == []


def test_e2_resume_with_stale_lease_does_not_open_return(demo, seeded):
    """(e) 지난 lease 로 보낸 이어 가기는 거절되고, 그 뒤 놓기는 지금 규칙 그대로 (lease null → STOP · 돌려주기 없음)."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            _take_during_run(rt, agent, sc, rid)
            stale = str(uuid4())
            assert not reply(sc, send(sc, 'run.control', rid, lease_id=stale, run_id=run_id,
                                      screen_id=str(uuid4()), op='resume'))['ok']
            agent.pump()
            assert agent.run['status'] == 'PAUSED'
            assert not any(f.get('t') == 'run.control' for f in agent.seen)
            agent.pump()
            before = len(agent.seen)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _lease_frames(agent, before) == [('lease', 'lease_release'), ('stop', 'lease_release')]
            # Today's rule (HOLD_CAUSES, owner 11/28 19:24): lease_release stands the robot at zero without a
            # latch; the mission stays PAUSED (the agent's 600 s PAUSE_TIMEOUT) and nobody holds the lease.
            assert _holder(rt, rid) is None and agent.run['status'] == 'PAUSED' and not agent.latched
    drain_audit(client, client.app.state.realtime)
    assert _events(seeded, HANDBACK) == []


# -- 자동 넘김 (mai 18:16): 탭 숨김 · 화면 닫힘 · 심장 박동 끊김 (· 기간 끝) 도 RUN_HANDBACK, 까닭으로 문장을 나눈다 --
# 사람이 놓기 단추로 = RUN_HANDBACK 「{person}님이 {robot} 조종권을 실행에 돌려주었습니다.」 (까닭 manual)
# 자동 = message_code RUN_HANDBACK_AUTO 「연결이 끊겨 {robot} 조종권이 실행으로 돌아갔습니다.」 (까닭 hidden · disconnect
# · heartbeat). 사건 행 data.reason 과 lease_log end_reason 이 같은 까닭 값.
import pytest  # noqa: E402

from apps.server.fh_server.leases import Actor, Arbiter  # noqa: E402
from apps.server.fh_server.models import now  # noqa: E402
from .test_a3_hidden_run import Clock, _going, _quiet, _unlatched  # noqa: E402
from .test_realtime import state, take  # noqa: E402
from .test_run_relay import demo_trial, trial  # noqa: E402,F401

AUTO = '연결이 끊겨 {robot} 조종권이 실행으로 돌아갔습니다.'


def _robot_name(seeded):
    from apps.server.fh_server.models import Robot
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with DBSession(engine) as db:
            return db.get(Robot, seeded['robots']['mine']).name
    finally:
        engine.dispose()


def _auto_row(seeded, reason):
    rows = _wait_events(seeded, HANDBACK)
    assert len(rows) == 1, rows
    code, user, at, message, message_code, params, data = rows[0]
    assert user == seeded['users']['one'] and at is not None  # who let go stays on the row
    assert message_code == 'RUN_HANDBACK_AUTO' and data.get('reason') == reason
    assert message.endswith(AUTO.format(robot=_robot_name(seeded)))
    assert _events(seeded, 'RELEASE') == []
    assert (seeded['users']['one'], reason) in _release_logs(seeded)


@pytest.mark.parametrize('leave,reason', [('hidden', 'hidden'), ('close', 'disconnect')])
def test_auto_hidden_or_closed_screen_records_auto_handback(demo_trial, seeded, leave, reason):
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            lease = take(ws, ag, rid)
            ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER'})
            _unlatched(demo_trial, rid)
            rt, run_id = _going(demo_trial, ag, rid)
            if leave == 'hidden':
                send(ws, 'hidden', rid)
                receive(ws, 'lease', predicate=lambda x: bool(x.get('holder')) and x['holder']['holder_type'] == 'RUN')
        _quiet(ag)
        h = rt.arbiter.robot(str(rid)).holder
        assert (h.holder_type, h.actor, h.lease_id) == ('RUN', None, lease)
        drain_audit(demo_trial, rt)
    _auto_row(seeded, reason)


def test_auto_hidden_while_driving_paused_run_keeps_todays_rule(demo_trial, seeded):
    """RUN 에 넘길 임무가 없으면 (멈춘 임무를 손으로 조종) 지금 규칙: lease null → STOP(screen_hidden), 사건 RELEASE."""
    rid = seeded['robots']['mine']
    with demo_trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop')
        with screen(demo_trial, app_token(demo_trial)) as ws:
            take(ws, ag, rid)
            ag.send_json({**state(3, stop_ref=ag.stop_ref), 'latched': False, 'mode': 'USER'})
            _unlatched(demo_trial, rid)
            rt, _ = _going(demo_trial, ag, rid, status='PAUSED')
            assert reply(ws, send(ws, 'hidden', rid))['ok']
            assert receive(ag, 'lease')['lease_id'] is None
            assert receive(ag, 'stop')['cause'] == 'screen_hidden'
        drain_audit(demo_trial, rt)
    assert _wait_events(seeded, 'RELEASE') and _events(seeded, HANDBACK) == []


def _arbiter(going):
    clock = Clock()
    a = Arbiter(clock, lambda: 'L')
    a.run_continues = lambda robot: going
    owner = Actor('a', 'sa', 'ca')
    a.take('r', owner)
    a.state('r', True, [0, 0, 0], 1, stop_ref=1)
    return clock, a


def _audits(effects):
    return [e.body for e in effects if e.target == 'audit']


def test_auto_heartbeat_loss_records_auto_handback_and_renders(client, seeded):
    """심장 박동 5 s 넘게 끊김 (11/30 23:29, 예전 15 s): RUN 으로 넘기고 RUN_HANDBACK · 까닭 heartbeat. 그 감사 행을 서버 기록 길로 써서 문장까지 본다."""
    clock, a = _arbiter(True)
    clock.at += 15
    effects = a.tick()
    assert [e for e in effects if e.target == 'agent'] == [] and a.robot('r').holder.holder_type == 'RUN'
    (body,) = _audits(effects)
    assert (body['op'], body['code'], body['reason'], body['data']) == ('RELEASE', HANDBACK, 'heartbeat', {'reason': 'heartbeat'})
    from apps.server.fh_server.realtime import Effect
    rid = str(seeded['robots']['mine'])
    out = client.app.state.realtime.record(Effect('audit', rid, {**body, 'user_id': str(seeded['users']['one']),
                                                                 'session_id': None, 'at': now()}))
    assert out['code'] == HANDBACK and out['message_code'] == 'RUN_HANDBACK_AUTO' and out['data'].get('reason') == 'heartbeat'
    assert out['message'].endswith(AUTO.format(robot=_robot_name(seeded)))
    assert (seeded['users']['one'], 'heartbeat') in _release_logs(seeded)


def test_auto_period_end_records_period_handback(client, seeded):
    """기간 (H1 · TODAY) 끝으로 RUN 에 넘어가면 까닭 period_end, 문장은 기간 끝 (연결은 끊기지 않았으므로)."""
    clock, a = _arbiter(True)
    a.robot('r').holder.until = clock.at + 1
    clock.at += 2
    effects = a.tick()
    (body,) = _audits(effects)
    assert (body['code'], body['reason'], body['data']) == (HANDBACK, 'period_end', {'reason': 'period_end'})
    from apps.server.fh_server.realtime import Effect
    rid = str(seeded['robots']['mine'])
    out = client.app.state.realtime.record(Effect('audit', rid, {**body, 'user_id': str(seeded['users']['one']),
                                                                 'session_id': None, 'at': now()}))
    assert out['message_code'] == 'RUN_HANDBACK_PERIOD_END' and out['data'].get('reason') == 'period_end'
    assert out['message'].endswith(f'요청한 기간이 끝나 {_robot_name(seeded)} 조종권이 실행으로 돌아갔습니다.')
    assert '연결이 끊겨' not in out['message']


@pytest.mark.parametrize('period', [False, True])
def test_auto_heartbeat_or_period_without_running_mission_keeps_todays_rule(period):
    clock, a = _arbiter(False)
    if period:
        a.robot('r').holder.until = clock.at + 1
    clock.at += 15
    effects = a.tick()
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']
    assert a.robot('r').holder is None
    assert [b['op'] for b in _audits(effects)] == ['EXPIRE'] and all(b.get('code') != HANDBACK for b in _audits(effects))


def test_auto_reason_variants_render_their_own_sentence():
    from apps.server.fh_server import event_messages as M
    from apps.contracts import messages as R
    assert set(R.EVENT_MESSAGE_PARAMS) >= {'RUN_HANDBACK', 'RUN_HANDBACK_AUTO', 'RUN_HANDBACK_PERIOD_END'}
    params = {'time': '14:02', 'robot': '나비', 'person': '한별'}
    assert M.render_ko('RUN_HANDBACK', params) == '14:02 한별님이 나비 조종권을 실행에 돌려주었습니다.'
    assert M.render_ko('RUN_HANDBACK_AUTO', params) == '14:02 연결이 끊겨 나비 조종권이 실행으로 돌아갔습니다.'
    assert M.render_ko('RUN_HANDBACK_PERIOD_END', params) == '14:02 요청한 기간이 끝나 나비 조종권이 실행으로 돌아갔습니다.'


def test_contract_lists_handback_reasons():
    from typing import get_args
    from apps.contracts import models as C
    assert set(get_args(C.TOP['RunHandbackReason'])) == {'manual', 'hidden', 'disconnect', 'heartbeat', 'period_end'}


# 조종 끝내기 = 반드시 고름 (팀장 18:59 · OWNER-1859): 「임무 이어 하기」 (run.control resume) 또는 「충전 자리로」
# (run.control return) 를 보낸 뒤 lease.release. 고른 일이 에이전트에 닿고 (reply ok) 바로 놓아도, 에이전트의 다음
# 보고 (MOVING) 를 기다리지 않고 임무 (RUN) 가 조종권을 다시 쥔다. 둘 다 정지 · lease null 을 로봇에 보내지 않는다.

def _choose_then_release(rt, agent, sc, rid, lease, run_id, op):
    agent.pump()  # a fresh PAUSED state (the real agent streams it at 10 Hz)
    assert reply(sc, send(sc, 'run.control', rid, lease_id=lease, run_id=run_id,
                          screen_id=str(uuid4()), op=op))['ok']
    before = len(agent.seen)
    assert reply(sc, send(sc, 'lease.release', rid))['ok']  # before the agent reports the new status
    return before


def test_end_control_choice_return_to_charge_hands_back_to_run(demo, seeded):
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(rt, agent, sc, rid)
            before = _choose_then_release(rt, agent, sc, rid, lease, run_id, 'return')
            agent.pump()
            assert _lease_frames(agent, before) == []  # no lease null, no STOP: the robot walks to its charge spot
            h = _holder(rt, rid)
            assert (h.holder_type, h.actor, h.lease_id) == ('RUN', None, lease)
            assert [f['op'] for f in agent.seen if f.get('t') == 'run.control'] == ['return']
    rows = _wait_events(seeded, HANDBACK)
    assert len(rows) == 1 and rows[0][6].get('reason') == 'manual'


def test_end_control_choice_resume_hands_back_without_waiting_for_moving(demo, seeded):
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(rt, agent, sc, rid)
            before = _choose_then_release(rt, agent, sc, rid, lease, run_id, 'resume')
            agent.pump()
            assert _lease_frames(agent, before) == []
            assert _holder(rt, rid).holder_type == 'RUN'


def test_end_control_return_refused_by_agent_keeps_todays_stop(demo, seeded):
    """에이전트가 그 복귀를 거절하면 (RESUME_REJECTED 등) 창은 닫힌다: 놓으면 지금 규칙 (lease null → 0 으로 섬)."""
    client, sched, clock = demo
    rid, slot_id = _start_run(client, sched, clock, seeded)
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
        run_id = str(S.run_id_for(slot_id))
        with screen(client, app_token(client)) as sc:
            lease = _take_during_run(rt, agent, sc, rid)
            agent.pump()
            ident = send(sc, 'run.control', rid, lease_id=lease, run_id=run_id, screen_id=str(uuid4()), op='return')
            assert reply(sc, ident)['ok']
            agent.run_result = dict(request_id=ident, op='return', run_id=run_id, status='REJECTED',
                                    code='RESUME_REJECTED')
            assert _pump_until(agent, lambda: 'resumed' not in rt.agents[rid].__dict__)
            before = len(agent.seen)
            assert reply(sc, send(sc, 'lease.release', rid))['ok']
            agent.pump()
            assert _lease_frames(agent, before) == [('lease', 'lease_release'), ('stop', 'lease_release')]
            assert _holder(rt, rid) is None
