"""찍은 목표점 (약속 판 1.2): posture · action 과 같은 관문으로 에이전트에 넘기고, goal.state 를 화면에 낸다.
막대 입력 (0 아닌 cmd) 은 진행 중 목표를 HAND 로 끊고, 화면 goal.cancel 은 CANCELLED 로 넘긴다."""
from dataclasses import replace
from uuid import UUID, uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.leases import LeaseError
from .test_server_drive import trial
from .test_server_drive_flag_stop import relay
from .test_realtime import agent, app_token, hello, receive, reply, rt, screen, send, state, take


def goal_fields(**over):
    return {**dict(goal_id=str(uuid4()), frame='map', map_version_id=str(uuid4()), floor_id=str(uuid4()),
                   x=3.2, y=-1.05, yaw=None), **over}


def prepare(relay, **over):
    realtime, rid, peer, actor, _ = relay
    lease = str(uuid4())
    realtime.arbiter.robot(rid).holder.lease_id = lease
    peer.state_received_at = 0
    peer.state = {'applied': [0, 0, 0], 'latched': False}
    peer.server_drive_axes = (0, 0, 0)
    while not peer.queue.empty():
        peer.queue.get_nowait()
    msg = C.ScreenGoal(t='goal', id='request', robot=rid, lease_id=lease, **goal_fields(**over))
    return realtime, rid, peer, actor, msg


def test_goal_is_forwarded_as_agent_goal(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)
    body = peer.queue.get_nowait()
    assert body == dict(t='goal', request_id='request', lease_id=str(msg.lease_id), goal_id=str(msg.goal_id),
                        frame='map', map_version_id=str(msg.map_version_id), floor_id=str(msg.floor_id),
                        x=3.2, y=-1.05, yaw=None, append=False, goal_auth=False, ttl_ms=None, t_server=None)  # 최종 송신에서 채움 (12/04)
    assert realtime.goals[rid] == str(msg.goal_id)



def test_goal_z_reaches_the_agent_only_when_set(relay):
    """판 1.4: z 가 있으면 그대로 넘기고, 없으면 칸을 빼 판 1.3 에이전트가 받던 모양 그대로 보낸다."""
    realtime, rid, peer, actor, msg = prepare(relay, z=1.25)
    realtime.send_goal(rid, actor, msg)
    body = peer.queue.get_nowait()
    assert body['z'] == 1.25 and (body['x'], body['y']) == (3.2, -1.05)
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)
    assert 'z' not in peer.queue.get_nowait()

@pytest.mark.parametrize('gate', ['other_connection', 'wrong_lease', 'approval', 'changed', 'switch', 'auth',
                                  'owner', 'remote', 'latched', 'latched_unknown', 'map'])
def test_goal_rechecks_server_gates(relay, gate):
    realtime, rid, peer, actor, msg = prepare(relay)
    if gate == 'other_connection': actor = replace(actor, connection='other')
    if gate == 'wrong_lease': msg = msg.model_copy(update={'lease_id': uuid4()})
    if gate == 'approval': realtime.field_approved = lambda rid: False
    if gate == 'changed': realtime.robot_changes.add(rid)
    if gate == 'switch': peer.server_drive = False
    if gate == 'auth': peer.auth_checked = -1
    if gate == 'owner': realtime.owner_uncertain = True
    if gate == 'remote': peer.state['remote_held'] = True
    if gate == 'latched': peer.state['latched'] = True
    if gate == 'latched_unknown': peer.state.pop('latched')
    if gate == 'map': peer.state['location'] = {'map_version_id': str(uuid4())}
    with pytest.raises(LeaseError) as error:
        realtime.send_goal(rid, actor, msg)
    assert peer.queue.empty() and rid not in realtime.__dict__.get('goals', {})
    expected = {'latched': 'GOAL_LATCHED', 'latched_unknown': 'GOAL_LATCHED', 'map': 'GOAL_MAP_MISMATCH',
                'remote': 'GOAL_NOT_ALLOWED', 'approval': 'GOAL_NOT_ALLOWED', 'switch': 'GOAL_NOT_ALLOWED'}
    if gate in expected:
        assert error.value.code == expected[gate]


def test_same_map_and_odom_pass_and_simulation_needs_no_field_approval(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    peer.simulation, peer.server_drive = True, False
    realtime.field_approved = lambda rid: False
    peer.state['location'] = {'map_version_id': str(msg.map_version_id)}
    realtime.send_goal(rid, actor, msg)
    assert peer.queue.get_nowait()['t'] == 'goal'
    odom = C.ScreenGoal(t='goal', id='r2', robot=rid, lease_id=msg.lease_id,
                        **goal_fields(frame='odom', map_version_id=None, floor_id=None))
    peer.state['location'] = {'map_version_id': str(uuid4())}  # odom 목표는 지도 판을 보지 않는다
    realtime.send_goal(rid, actor, odom)
    assert peer.queue.get_nowait()['frame'] == 'odom'


@pytest.mark.parametrize('transition', ['stop', 'release'])
def test_queued_goal_does_not_survive_stop(relay, transition):
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)
    if transition == 'stop':
        realtime.apply(realtime.arbiter.stop(rid, actor))
    else:
        realtime.apply(realtime.arbiter.release(rid, actor))
    assert not any(m.get('t') == 'goal' for m in peer.queue._queue)


def test_cancel_goes_once_with_reason_and_only_for_the_live_goal(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)
    peer.queue.get_nowait()
    realtime.cancel_goal(rid, 'CANCELLED', str(uuid4()))  # 다른 목표 id: 보내지 않는다
    assert peer.queue.empty()
    realtime.cancel_goal(rid, 'HAND')
    assert peer.queue.get_nowait() == dict(t='goal.cancel', goal_id=str(msg.goal_id), reason='HAND')
    realtime.cancel_goal(rid, 'HAND')  # 이미 끊은 목표
    assert peer.queue.empty()


def test_append_keeps_the_live_list_id(relay):
    """판 1.2: 이어 붙인 요청은 에이전트에 append=true 로 가고, 서버가 아는 목록 goal_id 는 앞 목록 것 그대로
    (막대 HAND 취소가 그 목록으로 간다). 가는 목록이 없으면 이어 붙인 요청 id 가 새 목록이다."""
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)
    peer.queue.get_nowait()
    more = C.ScreenGoal(t='goal', id='r2', robot=rid, lease_id=msg.lease_id, **goal_fields(append=True, x=5.0))
    realtime.send_goal(rid, actor, more)
    body = peer.queue.get_nowait()
    assert body['append'] is True and body['goal_id'] == str(more.goal_id) and body['x'] == 5.0
    assert realtime.goals[rid] == str(msg.goal_id)
    realtime.cancel_goal(rid, 'HAND')
    assert peer.queue.get_nowait() == dict(t='goal.cancel', goal_id=str(msg.goal_id), reason='HAND')
    realtime.send_goal(rid, actor, more)
    peer.queue.get_nowait()
    assert realtime.goals[rid] == str(more.goal_id)


def test_live_state_names_the_list_the_agent_runs(relay):
    """도착과 이어 붙이기가 엇갈려 에이전트가 새 목록을 열면, 그 목록의 moving 이 서버의 진행 목표가 된다."""
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.screens = {}
    from pydantic import TypeAdapter
    other = str(uuid4())
    raw = {'t': 'goal.state', 'goal_id': other, 'state': 'moving', 'reason': None, 'path': None,
           'remaining_m': 1.0, 'policy': 'start', 'index': 0,
           'marks': [{'x': 1.0, 'y': 0.0, 'yaw': None, 'state': 'current'}]}
    realtime.deliver_goal_state(rid, peer, TypeAdapter(C.AgentMessage).validate_python(raw))
    assert realtime.goals[rid] == other
    realtime.deliver_goal_state(rid, peer, TypeAdapter(C.AgentMessage).validate_python({**raw, 'state': 'arrived'}))
    assert rid not in realtime.goals


def test_goal_state_reaches_subscribed_screen_and_ends_the_goal(relay):
    realtime, rid, peer, actor, msg = prepare(relay)
    realtime.send_goal(rid, actor, msg)

    class Screen:
        subscriptions = {rid}

        class queue:
            maxsize = 100

            @staticmethod
            def qsize():
                return 0
    target, put = Screen(), []
    realtime.screens = {'s': target}
    original = realtime.put
    realtime.put = lambda p, body: put.append((p, body)) if p is target else original(p, body)
    raw = {'t': 'goal.state', 'goal_id': str(msg.goal_id), 'state': 'arrived', 'reason': None, 'path': None,
           'remaining_m': 0.0, 'policy': 'start'}
    from pydantic import TypeAdapter
    realtime.deliver_goal_state(rid, peer, TypeAdapter(C.AgentMessage).validate_python(raw))
    assert put == [(target, {**raw, 'robot': rid, 'robot_id': rid, 'marks': None, 'index': None})]
    assert rid not in realtime.goals


def test_wire_goal_refused_while_latched_and_state_relayed(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease'); receive(ag, 'stop'); receive(ag, 'field_approval')
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            fields = goal_fields()
            # 문서 꼴 (robot_id, id 없음): 거절 reply 의 id 는 goal_id
            ws.send_json({'t': 'goal', 'robot_id': str(rid), 'lease_id': lease, **fields})
            denied = reply(ws, fields['goal_id'])
            assert denied['ok'] is False and denied['error']['code'] == 'GOAL_LATCHED'
            assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
            ag.send_json({'t': 'goal.state', 'goal_id': fields['goal_id'], 'state': 'failed', 'reason': 'LATCHED',
                          'path': None, 'remaining_m': None, 'policy': 'factory'})
            got = receive(ws, 'goal.state')
            assert got['robot_id'] == str(rid) and got['reason'] == 'LATCHED'


def test_wire_hand_cmd_and_screen_cancel_reach_agent(client, seeded, rt):
    from .test_leases import Clock
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.clock = rt.arbiter.clock = clock
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        first = str(uuid4())
        rt.goals = {str(rid): first}  # 에이전트로 넘긴 목표 (send_goal 은 위 단위 시험)
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[0, 0, 0]))['ok']
        assert rt.goals == {str(rid): first}  # 0 입력 (손 뗌 · 심장 박동) 은 끊지 않는다
        clock.step(.05)
        got = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=[1, 0, 0])); assert got['ok'], got
        assert receive(ag, 'goal.cancel') == dict(t='goal.cancel', goal_id=first, reason='HAND')
        gid = str(uuid4())
        rt.goals = {str(rid): gid}
        ws.send_json({'t': 'goal.cancel', 'robot_id': str(rid), 'goal_id': gid})
        assert reply(ws, gid)['ok']
        assert receive(ag, 'goal.cancel') == dict(t='goal.cancel', goal_id=gid, reason='CANCELLED')
        # 화면 Delete (팀장 12/05 19:46): last 를 그대로 넘기고 서버의 진행 목표는 남긴다 (끝은 에이전트 goal.state 가 정함)
        rt.goals = {str(rid): gid}
        ws.send_json({'t': 'goal.cancel', 'robot_id': str(rid), 'goal_id': gid, 'last': True, 'id': 'del-1'})
        assert reply(ws, 'del-1')['ok']
        assert receive(ag, 'goal.cancel') == dict(t='goal.cancel', goal_id=gid, reason='CANCELLED', last=True)
        assert rt.goals == {str(rid): gid}


def yard(realtime, rid, peer, simulation=True, stale=False):
    """큰 공장처럼 등록 야드: 에이전트는 짝 시뮬 판에, 화면은 현장 판에 (robots.presented_location)."""
    from types import SimpleNamespace
    grid, field = (str(uuid4()), str(uuid4())), (str(uuid4()), str(uuid4()))
    stamp = realtime.clock() - (1.0 if stale else 0.0)
    realtime.agent_pipeline = SimpleNamespace(latest=SimpleNamespace(yard_projection={rid: (grid, field)}), stamp=stamp)
    peer.simulation = simulation
    if simulation:
        peer.server_drive = False   # 시뮬은 실기 승인 관문 밖 (test_same_map_and_odom_pass_and_simulation_needs_no_field_approval)
    peer.state['location'] = dict(floor_id=grid[0], map_version_id=grid[1], x=454.86, y=-280.0, yaw=0.0)
    return grid, field


def test_sim_goal_on_the_paired_field_board_goes_out_on_the_grid_board(relay):
    """큰 공장 v3 (Codex 재검증 02:34 20): 화면이 본 현장 판 목표 → 에이전트에는 짝 시뮬 판 번호, 좌표는 같은 m."""
    from apps.server.fh_server.robots import presented_location
    realtime, rid, peer, actor, msg = prepare(relay)
    grid, field = yard(realtime, rid, peer)
    shown = presented_location(realtime, rid, peer.state['location'])
    assert (shown['floor_id'], shown['map_version_id']) == field
    msg = msg.model_copy(update=dict(map_version_id=UUID(field[1]), floor_id=UUID(field[0]), x=shown['x'], y=shown['y']))
    realtime.send_goal(rid, actor, msg)
    body = peer.queue.get_nowait()
    assert (body['floor_id'], body['map_version_id']) == grid
    # 왕복: 위치 표시 (grid → field) 와 목표 (field → grid) 가 같은 좌표 · 오차 0
    assert (body['x'] - peer.state['location']['x'], body['y'] - peer.state['location']['y']) == (0.0, 0.0)
    assert realtime.goals[rid] == str(msg.goal_id)


@pytest.mark.parametrize('case', ['real', 'no_pair', 'stale', 'other_board', 'off_grid'])
def test_goal_frame_translation_only_for_a_sim_robot_on_its_pair(relay, case):
    realtime, rid, peer, actor, msg = prepare(relay)
    grid, field = yard(realtime, rid, peer, simulation=case != 'real', stale=case == 'stale')
    if case == 'real':
        peer.server_drive = True
    target = str(uuid4()) if case == 'other_board' else field[1]
    if case == 'no_pair':
        realtime.agent_pipeline.latest.yard_projection = {}
    if case == 'off_grid':
        peer.state['location'] = dict(peer.state['location'], map_version_id=str(uuid4()))
    msg = msg.model_copy(update={'map_version_id': UUID(target), 'floor_id': UUID(field[0])})
    if case == 'real':
        realtime.field_approved = lambda rid: True
    with pytest.raises(LeaseError) as error:
        realtime.send_goal(rid, actor, msg)
    assert error.value.code == 'GOAL_MAP_MISMATCH' and peer.queue.empty()


def test_real_robot_goal_is_untouched(relay):
    """실기 목표는 바꾸지 않는다: 같은 판이면 받은 번호 그대로."""
    realtime, rid, peer, actor, msg = prepare(relay)
    grid, field = yard(realtime, rid, peer, simulation=False)
    peer.state['location'] = dict(peer.state['location'], floor_id=field[0], map_version_id=field[1])
    msg = msg.model_copy(update={'map_version_id': UUID(field[1]), 'floor_id': UUID(field[0])})
    realtime.send_goal(rid, actor, msg)
    body = peer.queue.get_nowait()
    assert (body['floor_id'], body['map_version_id']) == field
