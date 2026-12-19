from dataclasses import replace
from uuid import uuid4
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
from apps.contracts import models as C
from apps.server.fh_server.models import Event
from apps.server.fh_server.leases import LeaseError
from apps.server.fh_server.voice import result
from .test_server_drive import trial
from .test_server_drive_flag_stop import relay
from .test_posture import prepare
from .test_realtime import agent, app_token, drain_audit, hello, receive, reply, rt, screen, send, state, take


def test_action_owner_relay_result_and_individual_audit(trial, seeded):
    rid = seeded['robots']['mine']
    with trial.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, app_token(trial)) as ws, screen(trial, app_token(trial)) as other:
            lease = take(ws, ag, rid)
            ids = []
            for action in ('Hello', 'Sit'):
                ident = send(ws, 'action', rid, lease_id=lease, action=action)
                ids.append(ident)
                assert reply(ws, ident)['ok']
                frame = receive(ag, 'action')
                assert frame['request_id'] == ident and frame['action'] == action
            ident = send(other, 'action', rid, lease_id=lease, action='Hello')
            assert reply(other, ident)['error']['code'] == 'LEASE_MISMATCH'
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            result = dict(request_id=ids[-1], action='Sit', status='FAILED', code='SDK_REJECTED', sdk_code=73, mode=None, enabled=None)
            ag.send_json(state(3, action_result=result, control='LOWLEVEL'))
            shown = receive(ws, 'state', predicate=lambda m: m.get('action_result') is not None)
            assert shown['action_result'] == result and shown['control'] == 'LOWLEVEL'
            realtime = trial.app.state.realtime
            drain_audit(trial, realtime)
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        events = db.scalars(select(Event).where(Event.robot_id == rid, Event.code == 'GO2_ACTION')).all()
        assert len(events) == 2
        assert {e.data['action'] for e in events} == {'Hello', 'Sit'}
        assert all(e.user_id is not None for e in events)
        # 한국어 글은 앱 단추 이름과 같게 (12/06 19:52 실기: 「악수」 단추가 사건에 「인사」 로 적힘): Hello → 악수 · Sit → 앉기.
        # Greet → 인사 (단추 「인사」). 값 (data.action) 은 코드 그대로.
        korean = {'Hello': '동작 시험 악수를 요청했습니다', 'Sit': '동작 시험 앉기를 요청했습니다'}
        assert all(korean[e.data['action']] in e.message and e.data['action'] not in e.message
                   and '실제 동작 완료 확인 아님' in e.message for e in events)
    engine.dispose()


def test_action_labels_match_app_buttons():
    # 앱 단추 (apps/web/src/robotact.tsx ACTS) 와 사건 글의 동작 이름이 같은 짝 (12/06 19:52 실기 악수 · 인사 어긋남)
    from fh_server.event_messages import ACTION_KO
    assert {k: ACTION_KO[k] for k in ('Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet')} == {
        'Sit': '앉기', 'StandUp': '일어서기', 'StandDown': '엎드리기', 'Stretch': '기지개',
        'Hello': '악수', 'Heart': '하트', 'Greet': '인사'}


def test_sim_stock_action_websocket_owner_relay_and_result(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        ag.send_json(state(3, control='LOWLEVEL'))
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        receive(ws, 'state', predicate=lambda row: row.get('control') == 'LOWLEVEL')
        request_id = send(ws, 'action', rid, lease_id=lease, action='Greet')
        assert reply(ws, request_id)['ok']
        request = receive(ag, 'action')
        assert (request['request_id'], request['action'], request['lease_id']) == (request_id, 'Greet', lease)
        for status, code in [('RUNNING', 'STARTED'), ('SUCCEEDED', 'CONFIRMED')]:
            result = dict(request_id=request_id, action='Greet', status=status, code=code,
                          sdk_code=None, mode=None, enabled=None)
            ag.send_json(state(3, action_result=result, control='LOWLEVEL'))
            receive(ws, 'state', predicate=lambda row: row.get('action_result') == result)


@pytest.mark.parametrize('user', ['admin', 'two'])
def test_nonowner_action_rejected(trial, seeded, user):
    # 운영 결정 2026-11-28: 총괄은 소유 관문을 지나고 다음 관문(연결 없음)에 걸린다.
    with screen(trial, app_token(trial, user)) as ws:
        ident = send(ws, 'action', seeded['robots']['mine'], lease_id=str(uuid4()), action='Hello')
        code = reply(ws, ident)['error']['code']
        assert code == ('NOT_ROBOT_OWNER' if user == 'two' else 'ROBOT_OFFLINE'), code


def prepared(relay):
    realtime, rid, peer, actor, posture = prepare(relay)
    records = []
    realtime.queue_audit = lambda effect: records.append(effect) or True
    msg = C.ScreenAction(t='action', id='request', robot=rid, lease_id=posture.lease_id, action='Hello')
    return realtime, rid, peer, actor, msg, records


@pytest.mark.parametrize('action', ['Stretch', 'Hello', 'Heart', 'Greet'])
@pytest.mark.parametrize(('control', 'posture', 'applied', 'blocked'), [
    ('LOWLEVEL', 'STANDING', [0, 0, 0], None),
    ('LOWLEVEL', 'SITTING', [0, 0, 0], None),   # 실기: 에이전트 이어 하기 (demo-fix-1405)
    ('LOWLEVEL', 'STANDING', [.1, 0, 0], 'ACTION_MOVING'),
    ('FACTORY', 'STANDING', [0, 0, 0], None),
])
def test_voice_action_uses_button_gate(relay, action, control, posture, applied, blocked):
    realtime, rid, peer, actor, button, records = prepared(relay)
    peer.state.update(control=control, posture={'state': posture}, applied=applied)
    voice = result(action, action)
    assert voice.action == action
    assert voice.drive is voice.posture is voice.run_op is None

    for request_id, name in (('button', action), ('voice', voice.action)):
        req = C.ScreenAction(t='action', id=request_id, robot=rid, lease_id=button.lease_id, action=name)
        if blocked:
            with pytest.raises(LeaseError) as exc:
                realtime.send_action(rid, actor, req)
            assert exc.value.code == blocked
            assert peer.queue.empty() and not records
        else:
            realtime.send_action(rid, actor, req)
            sent = peer.queue.get_nowait()
            assert (sent['request_id'], sent['action']) == (request_id, action)


SHARED_GATES = ('connection', 'lease', 'changed', 'auth', 'owner', 'stale', 'applied', 'input', 'audit')


@pytest.mark.parametrize(('gate', 'simulation'), [
    *((gate, sim) for gate in SHARED_GATES for sim in (False, True)),
    ('approval', False), ('switch', False),
])
def test_action_server_gates(relay, gate, simulation):
    realtime, rid, peer, actor, msg, _ = prepared(relay)
    if gate == 'connection': actor = replace(actor, connection='different')
    if gate == 'lease': msg = msg.model_copy(update={'lease_id': uuid4()})
    if gate == 'approval': realtime.field_approved = lambda rid: False
    if gate == 'changed': realtime.robot_changes.add(rid)
    peer.simulation = simulation
    if gate == 'switch': peer.server_drive = False
    if gate == 'auth': peer.auth_checked = realtime.clock() - 10   # 단추 문턱 (2 초) 보다 낡음
    if gate == 'owner': realtime.owner_uncertain = True
    if gate == 'stale': peer.state_received_at = -10   # BUTTON_STATE_MAX_S (2 s) 를 넘는 낡은 상태
    if gate == 'applied': peer.state['applied'] = [.1,0,0]
    if gate == 'input': peer.server_drive_axes = (1.5,0,0)
    if gate == 'audit': realtime.queue_audit = lambda effect: False
    with pytest.raises(LeaseError): realtime.send_action(rid, actor, msg)
    assert peer.queue.empty()


def test_unsupported_sim_action_never_reaches_child(relay):
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = True
    with pytest.raises(LeaseError) as error:
        realtime.send_action(rid, actor, msg.model_copy(update={'action': 'Dance1'}))
    assert error.value.code == 'SIM_ACTION_UNSUPPORTED'
    assert peer.queue.empty() and not records


def test_sim_damp_reaches_child(relay):
    """팀장 11/30 13:40: 시뮬 · 데모 (데모는 시뮬 로봇, models.py robot_demo_simulation) 도 실기처럼 Damp (힘 빼기) 를 받는다."""
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = True
    realtime.send_action(rid, actor, msg.model_copy(update={'action': 'Damp', 'confirmed': True}))
    body = peer.queue.get_nowait()
    assert body['action'] == 'Damp' and body['confirmed'] is True
    assert records[0].body['data']['action'] == 'Damp'


@pytest.mark.parametrize(('transition', 'simulation'), [
    ('stop', False), ('release', False), ('approval', False), ('lease', False),
    ('stop', True), ('release', True), ('lease', True),
])
def test_queued_action_cannot_survive_stop_or_authority_change(relay, transition, simulation):
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = simulation
    realtime.send_action(rid, actor, msg)
    assert records[0].body['data']['action'] == 'Hello'
    body = peer.queue._queue[0]
    assert not realtime.blocked_agent_control(peer, body)
    if transition == 'stop': realtime.apply(realtime.arbiter.stop(rid, actor))
    elif transition == 'release': realtime.apply(realtime.arbiter.release(rid, actor))
    elif transition == 'approval': realtime.field_approved = lambda rid: False
    else: realtime.arbiter.robot(rid).holder.lease_id = 'changed'
    if transition in ('stop','release'):
        assert not any(m.get('t') == 'action' for m in peer.queue._queue)
    else:
        assert realtime.blocked_agent_control(peer, body)


@pytest.mark.parametrize('control', ['LOWLEVEL', 'FACTORY', None])
def test_lowlevel_control_allows_only_contract_list(relay, control):
    # 팀장 11/26 08:01: 저수준 중에는 LowlevelAction 만, 순정 (또는 옛 에이전트 · 칸 없음) 은 전부.
    from typing import get_args
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.state['control'] = control
    allowed = set(get_args(C.LowlevelAction)) | set(get_args(C.LowlevelQuery))
    for name in ('Hello', 'Sit', 'StandUp', 'Greet', 'Scrape', 'FrontFlip', 'CheckMode', 'AutoRecoveryGet', 'RecoveryStand'):
        while not peer.queue.empty(): peer.queue.get_nowait()
        req = C.ScreenAction(t='action', id='r-' + name, robot=rid, lease_id=msg.lease_id, action=name,
                             confirmed=name == 'FrontFlip')
        if control == 'LOWLEVEL' and name not in allowed:
            with pytest.raises(LeaseError) as e: realtime.send_action(rid, actor, req)
            assert e.value.code == 'LOWLEVEL_UNSUPPORTED' and peer.queue.empty()
        else:
            realtime.send_action(rid, actor, req)
            assert peer.queue._queue[-1]['action'] == name
    for action in ('stand_up', 'stand_down'):
        while not peer.queue.empty(): peer.queue.get_nowait()
        req = C.ScreenPosture(t='posture', id='p-' + action, robot=rid, lease_id=msg.lease_id, action=action)
        if control == 'LOWLEVEL' and action == 'stand_up':
            with pytest.raises(LeaseError) as e: realtime.send_posture(rid, actor, req)
            assert e.value.code == 'LOWLEVEL_UNSUPPORTED' and peer.queue.empty()
        else:
            realtime.send_posture(rid, actor, req)
            assert peer.queue._queue[-1]['action'] == action


def test_sim_rise_sit_reaches_child(relay):
    # 앉아 있는 시뮬 몸을 세우는 RiseSit 은 시뮬 허용 목록에 있다 (posture.mjs 앉아 유지 · 실기 LowlevelAction 과 같은 이름).
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = True
    realtime.send_action(rid, actor, msg.model_copy(update={'action': 'RiseSit'}))
    assert peer.queue.get_nowait()['action'] == 'RiseSit' and records


def test_real_robot_sitting_passes_actions_to_agent_chain(relay):
    # 12/08 실기 (demo-fix-1405): 실기는 앉음에서도 동작 · 자세를 에이전트로 보낸다 (에이전트가 RiseSit 뒤 이어 한다)
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = False
    peer.state['posture'] = dict(state='SITTING', mode=None)
    for name in ('Hello', 'Stretch', 'StandDown'):
        realtime.send_action(rid, actor, msg.model_copy(update={'id': name, 'action': name}))
        assert peer.queue.get_nowait()['action'] == name
    req = C.ScreenPosture(t='posture', id='p-down', robot=rid, lease_id=msg.lease_id, action='stand_down')
    realtime.send_posture(rid, actor, req)
    assert peer.queue.get_nowait()['action'] == 'stand_down'


@pytest.mark.parametrize('simulation', [True])
def test_sitting_allows_only_rise_sit(relay, simulation):
    # 앉아 유지 (posture SITTING): 앉은 자세에서 일어서기 (RiseSit) 만 보낸다. 다른 동작 · 앉기 · 일어서기 ·
    # 엎드리기 (순정 동작이든 자세 명령이든) 는 WRONG_POSTURE 로 막고 기록 · 줄에 넣지 않는다.
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.simulation = simulation
    peer.state['posture'] = dict(state='SITTING', mode=None)
    for name in ('Sit', 'StandUp', 'StandDown', 'Hello', 'Stretch'):
        with pytest.raises(LeaseError) as e:
            realtime.send_action(rid, actor, msg.model_copy(update={'id': name, 'action': name}))
        assert e.value.code == 'WRONG_POSTURE', name
    for action in ('stand_up', 'stand_down'):
        req = C.ScreenPosture(t='posture', id='p-' + action, robot=rid, lease_id=msg.lease_id, action=action)
        with pytest.raises(LeaseError) as e: realtime.send_posture(rid, actor, req)
        assert e.value.code == 'WRONG_POSTURE', action
    assert peer.queue.empty() and not records
    realtime.send_action(rid, actor, msg.model_copy(update={'id': 'rise', 'action': 'RiseSit'}))
    assert peer.queue.get_nowait()['action'] == 'RiseSit' and len(records) == 1


def test_unknown_posture_keeps_todays_gates(relay):
    # UNKNOWN (실기 순정 앉음 · 기울어짐 · 보고 없음) 은 지금처럼 서버가 막지 않고 에이전트가 판정한다.
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.state['posture'] = dict(state='UNKNOWN', mode=10)
    for name in ('Hello', 'StandUp', 'RiseSit'):
        realtime.send_action(rid, actor, msg.model_copy(update={'id': name, 'action': name}))
        assert peer.queue.get_nowait()['action'] == name
    req = C.ScreenPosture(t='posture', id='p', robot=rid, lease_id=msg.lease_id, action='stand_down')
    realtime.send_posture(rid, actor, req)
    assert peer.queue.get_nowait()['action'] == 'stand_down'


@pytest.mark.parametrize('control', ['LOWLEVEL', 'FACTORY', None])
def test_seven_app_actions_pass_every_mode(relay, control):
    # 팀장 12/01 00:09 · 00:35: 앱 일곱 동작은 Classic · Sports (순정) · START · AME-2 (저수준) 어디서도 서버가 거절하지 않는다.
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.state.update(control=control, posture={'state': 'STANDING'})
    for name in ('Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'):
        while not peer.queue.empty(): peer.queue.get_nowait()
        realtime.send_action(rid, actor, C.ScreenAction(t='action', id='s-' + name, robot=rid,
                                                        lease_id=msg.lease_id, action=name))
        assert peer.queue._queue[-1]['action'] == name


@pytest.mark.parametrize(('age', 'blocked'), [(1.2, None), (2.5, '로봇 상태를 아직 받지 못했습니다. 잠시 뒤 다시 누르세요.')])
def test_button_state_age_tolerates_loop_lag(relay, age, blocked):
    """Go2 X 12/06 15:2x: 8830 루프가 0.3 ~ 1.7 s 밀려 0.5 초 문턱에 엎드린 채 일어서기가 「이동 입력을 놓고」 로 거절됐다.
    상태 나이는 BUTTON_STATE_MAX_S (2 초) 까지 받고, 늦은 상태는 움직임 글을 쓰지 않는다 (몸 멈춤은 에이전트가 다시 봄)."""
    realtime, rid, peer, actor, msg, records = prepared(relay)
    peer.state_received_at = realtime.clock() - age
    if blocked:
        with pytest.raises(LeaseError) as exc:
            realtime.send_action(rid, actor, msg)
        assert exc.value.code == 'ACTION_MOVING' and blocked in str(vars(exc.value)) + str(exc.value)
    else:
        realtime.send_action(rid, actor, msg)
        assert peer.queue.get_nowait()['action'] == 'Hello'
