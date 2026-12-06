"""걷기 모드 전달 (11/28): 자세 요청과 같은 관문 · 멈춰 있을 때만 · 시뮬은 받아 에이전트가 정직하게 답한다."""
from dataclasses import replace
from uuid import uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.leases import LeaseError
from apps.server.fh_server import event_messages
from .test_server_drive import trial  # noqa: F401
from .test_server_drive_flag_stop import relay  # noqa: F401
from .test_realtime import app_token, hello, receive, reply, screen, send, state, take


def test_gait_history_records_observed_stages_once(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']

            def report(mode, posture, status=None, *, wait=True):
                gait = dict(gait=mode, available=['classic', 'start'])
                result = (dict(request_id=ident, gait='classic', status=status,
                               code='OK', sdk_code=None) if status else None)
                ag.send_json(unlatched(3, gait=gait, posture=dict(state=posture, mode=None), gait_result=result))
                if wait:
                    receive(ws, 'state', predicate=lambda m: (m.get('posture') or {}).get('state') == posture)

            report('start', 'STANDING')
            ident = send(ws, 'gait', rid, lease_id=lease, gait='classic')
            assert reply(ws, ident)['ok']
            assert receive(ag, 'gait')['request_id'] == ident
            report('start', 'SITTING', 'RUNNING')
            report('classic', 'STANDING', 'SUCCEEDED', wait=False)
            completed = receive(ws, 'event', predicate=lambda m: m['code'] == 'GAIT_CHANGED')
            report('classic', 'STANDING', 'SUCCEEDED')
    detail = trial.get('/api/v1/events/' + completed['id'], headers=owner).json()
    assert detail['user_id'] == str(seeded['users']['one'])
    assert (detail['data']['from'], detail['data']['to']) == ('start', 'classic')
    change = detail['data']['mode_change']
    assert change['screen'] == 'app_robot'
    assert [stage['step'] for stage in change['stages']] == ['STOPPED', 'SELECTED', 'SAT', 'STOOD']
    assert change['elapsed_ms'] >= 0
    items = trial.get('/api/v1/events', params={'code': 'GAIT_CHANGED'}, headers=owner).json()['items']
    assert [event['id'] for event in items] == [completed['id']]


def unlatched(gen, **kw):
    return dict(state(gen, **kw), latched=False)


def test_owner_gait_relays_to_agent_and_state_carries_mode(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws, screen(trial, owner) as second:
            lease = take(ws, ag, rid)
            ag.send_json(unlatched(3))
            ident = send(ws, 'gait', rid, lease_id=lease, gait='classic')
            assert reply(ws, ident)['ok']
            assert receive(ag, 'gait') == dict(t='gait', request_id=ident, lease_id=lease, gait='classic')
            denied = reply(second, send(second, 'gait', rid, lease_id=lease, gait='sport'))
            assert denied['error']['code'] == 'LEASE_MISMATCH'
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            ag.send_json(unlatched(3, gait=dict(gait='start', available=['classic']),
                gait_result=dict(request_id=ident, gait='classic', status='RUNNING', code='RUNNER_SENT', sdk_code=None)))
            result = receive(ws, 'state', predicate=lambda m: m.get('gait_result') is not None)
            assert result['gait'] == dict(gait='start', available=['classic'])
            assert result['gait_result']['request_id'] == ident


AME2_TEXT = 'AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.'


def test_not_ready_message_reaches_the_screen_unchanged(trial, seeded):
    # app-lx 11/30 16:32: 에이전트 gait_result.message (GAIT_NOT_READY 만) 가 화면 상태에 그대로 간다. 다른 코드는 null.
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            ag.send_json(unlatched(3))
            ident = send(ws, 'gait', rid, lease_id=lease, gait='ame2')
            assert reply(ws, ident)['ok']
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            ag.send_json(unlatched(3, gait=dict(gait='classic', available=['classic', 'sport', 'start']),
                gait_result=dict(request_id=ident, gait='ame2', status='REJECTED', code='GAIT_NOT_READY',
                                 sdk_code=None, message=AME2_TEXT)))
            result = receive(ws, 'state', predicate=lambda m: (m.get('gait_result') or {}).get('code') == 'GAIT_NOT_READY')
            assert result['gait_result']['message'] == AME2_TEXT
            ag.send_json(unlatched(3, gait=dict(gait='classic', available=['classic']),
                gait_result=dict(request_id=ident, gait='ame2', status='REJECTED', code='GAIT_BUSY', sdk_code=None)))
            other = receive(ws, 'state', predicate=lambda m: (m.get('gait_result') or {}).get('code') == 'GAIT_BUSY')
            assert other['gait_result'].get('message') is None


def test_ping_advertises_gait_message():
    frame = C.AgentServerPing(t_server='2026-11-30T00:00:00Z', features=['metrics', 'gait_message']).model_dump(mode='json')
    assert C.AgentServerPing.model_validate(frame).features == ['metrics', 'gait_message']
    assert C.GaitResult.model_validate(dict(request_id='r', gait='ame2', status='REJECTED', code='GAIT_BUSY',
                                            sdk_code=None)).message is None


def test_latched_robot_refuses_gait_with_latched_code(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)   # take() 의 상태는 latched=True
            answer = reply(ws, send(ws, 'gait', rid, lease_id=lease, gait='sport'))
            assert not answer['ok'] and answer['error']['code'] == 'GAIT_LATCHED'
            with pytest.raises(pytest.fail.Exception, match='Expected gait'):
                receive(ag, 'gait', timeout=0.5)


@pytest.mark.parametrize('username, reason', [('admin', 'LEASE_MISMATCH'), ('two', 'NOT_ROBOT_OWNER')])
def test_online_gait_requires_owner_permission_and_lease(trial, seeded, username, reason):
    rid = seeded['robots']['mine']
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, app_token(trial, username)) as ws:
            result = reply(ws, send(ws, 'gait', rid, lease_id=str(uuid4()), gait='classic'))
            assert result['ok'] is False
            assert result['error']['code'] == reason


def prepare(relay, gait='sport'):
    realtime, rid, peer, actor, records = relay
    lease = str(uuid4())
    realtime.arbiter.robot(rid).holder.lease_id = lease
    peer.state_received_at = 0
    peer.state = {'applied': [0, 0, 0], 'latched': False}
    peer.server_drive_axes = (0, 0, 0)
    realtime.queue_audit = lambda effect: records.append(effect) or True
    while not peer.queue.empty(): peer.queue.get_nowait()
    msg = C.ScreenGait(t='gait', id='request', robot=rid, lease_id=lease, gait=gait)
    return realtime, rid, peer, actor, msg


@pytest.mark.parametrize('gate, code', [
    ('other_connection', 'LEASE_MISMATCH'), ('wrong_lease', 'LEASE_MISMATCH'),
    ('approval', 'GAIT_NOT_ALLOWED'), ('changed', 'GAIT_NOT_ALLOWED'), ('switch', 'GAIT_NOT_ALLOWED'),
    ('auth', 'GAIT_NOT_ALLOWED'), ('owner', 'GAIT_NOT_ALLOWED'),
    ('latched', 'GAIT_LATCHED'), ('stale', 'GAIT_MOVING'), ('applied', 'GAIT_MOVING'), ('input', 'GAIT_MOVING')])
def test_gait_rechecks_all_server_gates(relay, gate, code):
    realtime, rid, peer, actor, msg = prepare(relay)
    if gate == 'other_connection': actor = replace(actor, connection='other')
    if gate == 'wrong_lease': msg = msg.model_copy(update={'lease_id': uuid4()})
    if gate == 'approval': realtime.field_approved = lambda rid: False
    if gate == 'changed': realtime.robot_changes.add(rid)
    if gate == 'switch': peer.server_drive = False
    if gate == 'auth': peer.auth_checked = -1
    if gate == 'owner': realtime.owner_uncertain = True
    if gate == 'latched': peer.state['latched'] = True
    if gate == 'stale': peer.state_received_at = -10   # BUTTON_STATE_MAX_S (2 s) 를 넘는 낡은 상태
    if gate == 'applied': peer.state['applied'] = [.1, 0, 0]
    if gate == 'input': peer.server_drive_axes = (1.5, 0, 0)
    with pytest.raises(LeaseError) as exc:
        realtime.send_gait(rid, actor, msg)
    assert exc.value.code == code
    assert peer.queue.empty()
    assert event_messages.TEMPLATES[code]


def test_admitted_gait_is_audited_and_queued(relay):
    realtime, rid, peer, actor, msg = prepare(relay, 'classic')
    realtime.send_gait(rid, actor, msg)
    body = peer.queue._queue[0]
    assert body == dict(t='gait', request_id='request', lease_id=str(msg.lease_id), gait='classic')
    audit = [e for e in relay[4] if getattr(e, 'body', {}).get('op') == 'GO2_GAIT']
    assert audit and audit[0].body['data'] == dict(request_id='request', action='classic')
    assert 'GO2_GAIT' in event_messages.TEMPLATES


def test_simulation_gait_is_delivered_without_field_approval_or_switch(relay):
    # 시뮬은 실기 시험 스위치 · 현장 승인 없이 받는다. 바꿀 수 없으면 에이전트가 GAIT_UNSUPPORTED 로 답한다.
    realtime, rid, peer, actor, msg = prepare(relay)
    peer.simulation, peer.server_drive = True, False
    realtime.field_approved = lambda rid: False
    realtime.send_gait(rid, actor, msg)
    assert peer.queue._queue[0]['t'] == 'gait'
    # 시뮬이라도 lease · 인증 · 주인 확인은 그대로 막는다
    realtime.owner_uncertain = True
    assert realtime.blocked_agent_control(peer, peer.queue._queue[0])


@pytest.mark.parametrize('transition', ['stop', 'release', 'approval', 'lease'])
def test_queued_gait_cannot_survive_stop_or_authority_change(relay, transition):
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_gait(rid, actor, msg)
    body = peer.queue._queue[0]
    assert not realtime.blocked_agent_control(peer, body)
    if transition == 'stop':
        realtime.apply(realtime.arbiter.stop(rid, actor))
    elif transition == 'release':
        realtime.apply(realtime.arbiter.release(rid, actor))
    elif transition == 'approval':
        realtime.field_approved = lambda rid: False
    else:
        realtime.arbiter.robot(rid).holder.lease_id = 'changed'
    if transition in ('stop', 'release'):
        assert not any(m.get('t') == 'gait' for m in peer.queue._queue)
    else:
        assert realtime.blocked_agent_control(peer, body)


def test_audit_refusal_rejects_and_sends_nothing(relay):
    # 검수 #550 R2 G5: 기록을 못 남기면 보내지 않는다.
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.queue_audit = lambda effect: False
    with pytest.raises(LeaseError) as exc:
        realtime.send_gait(rid, actor, msg)
    assert exc.value.code == 'SERVER_BUSY'
    assert peer.queue.empty()


def test_authority_lost_during_audit_rejects_and_sends_nothing(relay):
    # 검수 #550 R2 G10: 기록 용량 변화가 lease 를 거둘 수 있어 넣기 직전에 다시 본다.
    realtime, rid, peer, actor, msg = prepare(relay)
    def revoke(effect):
        realtime.arbiter.robot(rid).holder.lease_id = 'revoked'
        return True
    realtime.queue_audit = revoke
    with pytest.raises(LeaseError) as exc:
        realtime.send_gait(rid, actor, msg)
    assert exc.value.code == 'GAIT_NOT_ALLOWED'
    assert peer.queue.empty()


def test_full_agent_queue_rejects_gait_instead_of_ok(relay, monkeypatch):
    # Codex pr550 M8: 전송 큐가 가득 차 넣지 못한 gait 에 화면 ok 를 주지 않는다 (gait_result 가 오지 않으므로).
    import asyncio
    realtime, rid, peer, actor, msg = prepare(relay)
    def full(body):
        raise asyncio.QueueFull
    monkeypatch.setattr(peer.queue, 'put_nowait', full)
    monkeypatch.setattr(peer, 'socket', type('Socket', (), {'close': lambda self, code: None})())
    monkeypatch.setattr(asyncio, 'create_task', lambda task: None)
    with pytest.raises(LeaseError) as error:
        realtime.send_gait(rid, actor, msg)
    assert error.value.code == 'ROBOT_OFFLINE'


@pytest.mark.parametrize('gait, admitted', [('classic', True), ('sport', True), ('start', False), ('ame2', False)])
def test_lowlevel_exit_to_factory_is_admitted_while_latched(relay, gait, admitted):
    # Go2 X 12/06 19:37 · 19:38: START 엎드림 · 정지 잠김에서 Shift+1/2 가 GAIT_LATCHED. 실행기가 잠금 중 순정 넘김을 받는다
    # (runner.cpp gait_under_stop_) · 잠금은 그대로. START · AME-2 로 가는 것은 풀기 뒤 그대로.
    realtime, rid, peer, actor, msg = prepare(relay, gait)
    peer.state.update(latched=True, control='LOWLEVEL')
    if admitted:
        realtime.send_gait(rid, actor, msg)
        assert peer.queue._queue[0]['gait'] == gait
    else:
        with pytest.raises(LeaseError) as exc:
            realtime.send_gait(rid, actor, msg)
        assert exc.value.code == 'GAIT_LATCHED'


def test_factory_gait_still_refused_while_latched(relay):
    realtime, rid, peer, actor, msg = prepare(relay, 'classic')
    peer.state.update(latched=True, control='FACTORY')
    with pytest.raises(LeaseError) as exc:
        realtime.send_gait(rid, actor, msg)
    assert exc.value.code == 'GAIT_LATCHED'


def test_button_frames_survive_a_late_screen_policy_but_cmd_does_not(relay):
    # Go2 X 12/06 19:31 ~ 19:38 PC load 106 ~ 165: 쥔 화면 권한이 0.5 ~ 2 초 늦어 「조종 시작」 풀기 · 걷기가 기록 없이 버려졌다.
    # 단추 (unlock · posture · action · gait) 는 2 초 (BUTTON_STATE_MAX_S), 몸을 바로 움직이는 cmd · goal 은 0.5 초 그대로.
    from fh_server.realtime import control_fresh_s, BUTTON_STATE_MAX_S
    assert control_fresh_s({'t': 'cmd'}) == .5 and control_fresh_s({'t': 'goal'}) == .5 and control_fresh_s({'t': 'lease'}) == .5
    for kind in ('unlock', 'posture', 'action', 'gait'):
        assert control_fresh_s({'t': kind}) == BUTTON_STATE_MAX_S
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.holder_screen_fresh = lambda rid, limit=.5: limit > 1.   # 화면 권한 1 초 늦음
    assert not realtime.blocked_agent_control(peer, dict(t='gait', lease_id=str(msg.lease_id)))
    assert realtime.blocked_agent_control(peer, dict(t='cmd', lease_id=str(msg.lease_id)))
