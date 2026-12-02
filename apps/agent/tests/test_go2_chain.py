"""앞 단계로 이어 하는 앱 동작 (go2_direct/chain.py · 팀장 12/01 00:09). 가짜 SDK · 가짜 실행기 소켓만, 로봇 없음."""
import pytest

from test_go2_actions import send, start_rig
from test_go2_feedback import STAND_Q
from test_go2_posture import request, rig
from test_go2_start_input import FakeRunner, runner, unlocked_start_rig  # noqa: F401  (fixture)
# START 동작 시험은 「조종 시작」 (unlock) 뒤 rig: 잠금 중에는 실행기 키 · 이어 하기를 내지 않는다 (맨 끝 잠금 시험)
from test_go2x_sitting import seat, seated_rig

MOVES = ['Hello', 'Heart', 'Stretch', 'Sit']


def record(normal, *names):
    for name in names:
        setattr(normal, name, lambda *a, name=name: normal.calls.append((name, a)) or 0)


def stand_up_measured(measured, sink):
    # test_go2_posture 의 일어서기 순서: StandUp -> 바뀌는 중 -> BalanceStand -> 새 서 있음 확인
    # (이어 하는 일은 첫 drain 에 자세 일감을 내고 다음 drain 에 StandUp 을 부른다)
    sink.drain(); sink.drain()
    measured(8); sink.drain()
    measured(0); sink.drain()
    sink.drain()
    for _ in range(4):
        measured(1); sink.drain()


def names(normal):
    return [name for name, _ in normal.calls if name not in ('Move', 'StopMove')]


# ---- 순정 (Classic · Sports: 연결 프로그램 길은 같다) ----

@pytest.mark.parametrize('action', MOVES)
def test_factory_lying_action_stands_first_then_runs(action):
    _, sink, normal, _, _, _, measured, frame = rig(0)
    record(normal, action)
    measured(5, body_height=.1)
    send(frame, action)
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('RUNNING', 'PREPARING')
    stand_up_measured(measured, sink)
    assert names(normal) == ['StandUp', 'BalanceStand', action]
    assert sink.actions.result['request_id'] == 'request' and sink.actions.result['status'] == 'SUCCEEDED'


def stand_from_seat(session, client, tick):
    seat(session.feedback, tick, q=STAND_Q, rpy=(0., 0., 0.), mode=1, body_height=.30)
    session.feedback.consume(client)


@pytest.mark.parametrize('action', ['Hello', 'Heart', 'Stretch'])
def test_factory_seated_action_rises_first_then_runs(action):
    _, sink, normal, _, session, client, _, frame = seated_rig()
    record(normal, 'RiseSit', action)
    send(frame, action)
    assert sink.actions.result['code'] == 'PREPARING'
    for tick in range(600, 606):
        sink.drain()
        stand_from_seat(session, client, tick)
    sink.drain(); sink.drain()
    assert names(normal) == ['RiseSit', action]
    assert (sink.actions.result['request_id'], sink.actions.result['status']) == ('request', 'SUCCEEDED')


def test_factory_seated_lie_down_rises_first():
    _, sink, normal, _, session, client, _, frame = seated_rig()
    record(normal, 'RiseSit')
    request(frame, 'stand_down')
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('RUNNING', 'PREPARING')
    for tick in range(600, 606):
        sink.drain()
        stand_from_seat(session, client, tick)
    sink.drain()
    assert names(normal)[:2] == ['RiseSit', 'StandDown']
    assert sink.posture_result['request_id'] == 'request'


def test_factory_seated_stand_up_is_rise_sit():
    _, sink, normal, _, session, client, _, frame = seated_rig()
    record(normal, 'RiseSit')
    request(frame, 'stand_up')
    sink.drain(); sink.drain(); sink.drain()
    assert names(normal) == ['RiseSit']
    assert sink.posture_result == dict(request_id='request', action='stand_up', status='SUCCEEDED',
                                       code='SDK_ACCEPTED', sdk_code=None)
    assert not sink.chain.active


def test_factory_stop_during_prep_cancels_and_never_runs_the_action():
    _, sink, normal, _, _, _, measured, frame = rig(0)
    record(normal, 'Hello')
    measured(5, body_height=.1)
    send(frame, 'Hello')
    sink.drain(); sink.drain()
    assert names(normal) == ['StandUp']
    frame('stop', stop_ref=7)
    for _ in range(4):
        measured(1); sink.drain()
    assert 'Hello' not in names(normal)
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')


def test_factory_operator_input_during_prep_wins():
    _, sink, normal, _, _, _, measured, frame = rig(0)
    record(normal, 'Hello')
    measured(5, body_height=.1)
    send(frame, 'Hello')
    sink.drain()
    sink.pending = (.1, 0., 0.)
    sink.drain()
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')
    sink.pending = (0., 0., 0.)
    stand_up_measured(measured, sink)
    assert 'Hello' not in names(normal)


@pytest.mark.parametrize('action', ['FrontFlip', 'Damp'])
def test_factory_dangerous_actions_are_never_chained(action):
    _, sink, normal, _, _, _, measured, frame = rig(0)
    measured(5, body_height=.1)
    send(frame, action, confirmed=True)
    sink.drain()
    assert sink.actions.result['code'] == 'STANDING_REQUIRED'
    assert 'StandUp' not in names(normal)


# ---- START (실행기) ----

def start_phase(sink, runner, phase):
    sink.drain(); runner.serve(phase=phase); sink.drain()
    assert sink.runner.status()['phase'] == phase


@pytest.mark.parametrize('action', MOVES)
def test_start_lying_action_sends_start_up_then_move(tmp_path, monkeypatch, runner, action):
    from foothold_agent.go2_direct.actions import LOWLEVEL
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    start_phase(sink, runner, 'damping')
    send(frame, action)
    assert sink.actions.result['code'] == 'PREPARING'
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    assert [k['key'] for k in runner.keys] == ['START+UP']
    runner.serve(phase='policy'); sink.drain()   # 정책으로 돌아온 것을 본 뒤에만 동작 키
    assert (sink.actions.result['request_id'], sink.actions.result['code']) == ('request', 'RUNNER_SENT')
    runner.serve(phase='policy'); sink.drain()
    assert [k['key'] for k in runner.keys] == ['START+UP', LOWLEVEL[action]]
    assert runner.keys[-1]['request_id'] == 'request' and runner.keys[-1]['action'] == action
    assert sink.actions.result['code'] == 'RUNNER_STARTED'


def test_start_dog_sitting_lie_down_rises_first(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    start_phase(sink, runner, 'dog_sitting')
    request(frame, 'stand_down')
    sink.drain(); runner.serve(phase='moving'); sink.drain()
    runner.serve(phase='policy'); sink.drain()
    runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['R1+B', 'L2+A']
    assert sink.posture_result['request_id'] == 'request'


def test_start_lie_down_while_lying_sends_nothing(tmp_path, monkeypatch, runner):
    # 실행기 L2+A 는 감쇠에서 일어선다 (runner.cpp lie): 엎드린 로봇의 엎드리기 단추가 세우면 안 된다.
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    start_phase(sink, runner, 'damping')
    request(frame, 'stand_down')
    sink.drain(); runner.serve(wait=False)
    assert not runner.keys
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('SUCCEEDED', 'ALREADY_LYING')


def test_start_app_stop_latch_blocks_chain(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    start_phase(sink, runner, 'damping')
    sink._operator_stop = True
    send(frame, 'Hello')
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'RUNNER_IGNORED_STOPPED')
    sink.drain(); runner.serve(wait=False)
    assert not runner.keys


def test_start_app_stop_during_prep_stops_before_the_move(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    start_phase(sink, runner, 'damping')
    send(frame, 'Hello')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    sink._operator_stop = True
    runner.serve(phase='policy'); sink.drain(); sink.drain()
    runner.serve(wait=False)
    assert [k['key'] for k in runner.keys] == ['START+UP']
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')


# ---- 앱 단추 일곱 (팀장 12/01 00:36): START · AME2 는 실행기 키로 바로, 순정은 펌웨어 ----
# 실행기 runner_cpp/src/app_input.cpp action_table (실행기 판 d1e9446d). AME2 는 같은 실행기의 policy=ame2.
SEVEN = [('action', 'Sit', 'R1+B'), ('posture', 'stand_up', 'START+UP'), ('posture', 'stand_down', 'L2+A'),
         ('action', 'Stretch', 'R2+A'), ('action', 'Hello', 'R2+B'), ('action', 'Heart', 'R2+Y'),
         ('action', 'Greet', 'L1+A')]


@pytest.mark.parametrize('policy', ['start', 'ame2'])
@pytest.mark.parametrize('kind,name,key', SEVEN)
def test_seven_buttons_go_to_runner_keys_in_start_and_ame2(tmp_path, monkeypatch, runner, policy, kind, name, key):
    _, (_, sink, normal, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    sink.drain(); runner.serve(phase='policy', extra=dict(policy=policy)); sink.drain()
    if kind == 'action':
        send(frame, name)
        holder = sink.actions.result
    else:
        request(frame, name)
        holder = sink.posture_result
    assert (holder['status'], holder['code']) == ('SUCCEEDED', 'RUNNER_SENT')
    runner.serve(phase='policy', extra=dict(policy=policy))
    assert [(k['key'], k['request_id']) for k in runner.keys] == [(key, 'request')]
    assert not names(normal)   # 순정 SDK 는 부르지 않는다


@pytest.mark.parametrize('policy', ['start', 'ame2'])
def test_heart_while_lying_stands_then_hearts(tmp_path, monkeypatch, runner, policy):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    sink.drain(); runner.serve(phase='damping', extra=dict(policy=policy)); sink.drain()
    send(frame, 'Heart')
    sink.drain(); runner.serve(phase='standing_up', extra=dict(policy=policy)); sink.drain()
    runner.serve(phase='policy', extra=dict(policy=policy)); sink.drain()
    runner.serve(phase='policy', extra=dict(policy=policy))
    assert [k['key'] for k in runner.keys] == ['START+UP', 'R2+Y']


def test_app_stop_during_stand_first_drops_the_heart_and_keeps_the_latch(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, session, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    start_phase(sink, runner, 'damping')
    send(frame, 'Heart')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    frame('stop', cause='user_stop', stop_ref=3)
    for _ in range(3):
        sink.drain(); runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['START+UP']   # 하트는 버리고 선 채로
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')
    assert sink._operator_stop and sink.latched and session.core.latch   # 잠금은 「조종 시작」 까지 그대로
    assert 1 in runner.stops and 0 not in runner.stops


@pytest.mark.parametrize('kind,name,sdk', [('action', 'Sit', 'Sit'), ('action', 'Stretch', 'Stretch'),
                                           ('action', 'Hello', 'Hello'), ('action', 'Heart', 'Heart')])
def test_factory_buttons_still_go_to_firmware(kind, name, sdk):
    _, sink, normal, _, _, _, measured, frame = rig(0)
    record(normal, sdk)
    measured(1)
    send(frame, name)
    sink.drain(); sink.drain()
    assert names(normal) == [sdk]
    assert sink.actions.result['status'] == 'SUCCEEDED'


# ---- 단계 도중 멈춤 · 시간 초과 · 순정 정지 (reviewer 12/01 01:04 지적: 지키는 시험이 없던 것) ----

def start_lying_heart(tmp_path, monkeypatch, runner):
    flag, r = unlocked_start_rig(tmp_path, monkeypatch, runner)
    sink, frame = r[1], r[7]
    start_phase(sink, runner, 'damping')
    send(frame, 'Heart')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    assert [k['key'] for k in runner.keys] == ['START+UP'] and sink.chain.active
    return r


def test_lease_lost_mid_step_drops_the_rest(tmp_path, monkeypatch, runner):
    _, sink, _, _, session, _, _, _ = start_lying_heart(tmp_path, monkeypatch, runner)
    session.lease_confirmed = False
    runner.serve(phase='policy'); sink.drain(); sink.drain()
    runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['START+UP']
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'AUTHORITY_LOST')
    assert not sink.chain.active


def test_remote_in_hand_wins_mid_step(tmp_path, monkeypatch, runner):
    _, sink, _, _, _, _, _, _ = start_lying_heart(tmp_path, monkeypatch, runner)
    monkeypatch.setattr(sink, '_remote_active', lambda: True)
    runner.serve(phase='policy'); sink.drain(); sink.drain()
    runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['START+UP']
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'REMOTE_ACTIVE')


def test_prep_that_never_settles_times_out(tmp_path, monkeypatch, runner):
    # 상한을 짧게 (실제 20 초) 해서 감시 · 링크 시계가 먼저 끊지 않게 한다
    from foothold_agent.go2_direct import chain
    monkeypatch.setattr(chain, 'STEP_S', .3)
    clock, sink, _, _, _, _, measured, frame = start_lying_heart(tmp_path, monkeypatch, runner)
    clock.value += .2; measured(); frame('ping')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    assert sink.chain.active   # 상한 전에는 기다린다
    clock.value += .2; measured(); frame('ping')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'PREP_TIMEOUT')
    assert not sink.chain.active
    runner.serve(phase='policy'); sink.drain(); runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['START+UP']   # 늦게 서도 하트는 보내지 않는다


def test_factory_chain_holds_output_itself():
    # 서버 Core 정지에 기대지 않는다: 요청을 받은 그 순간 연결 프로그램이 스스로 정지로 묶는다 (동작 일감과 같음)
    from test_go2_gait import rig as unlocked_rig
    _, sink, normal, _, _, _, measured, _ = unlocked_rig(0)
    measured(5, body_height=.1)
    assert not sink.latched
    assert sink.actions.request('h', 'Hello', {}, 'fake-lease') is True
    assert sink.chain.active and sink.latched and sink._posture_stop_only


def test_held_stop_repeat_keeps_the_chain_but_a_new_stop_ends_it():
    _, sink, normal, _, session, _, measured, frame = rig(0)
    record(normal, 'Hello')
    measured(5, body_height=.1)
    send(frame, 'Hello')
    generation = sink.chain.hold_generation
    assert type(generation) is int
    sink.actions.stop(generation, source='server')   # Core 가 같은 정지를 다시 낸다
    assert sink.chain.active
    sink.actions.stop(generation + 1, source='server')   # 새 정지
    assert not sink.chain.active
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')



# ---- 검토 C2 · P1 (12/01 01:25) ----

def unlocked_lying_heart(tmp_path, monkeypatch, runner):
    _, r = unlocked_start_rig(tmp_path, monkeypatch, runner)
    sink, frame = r[1], r[7]
    runner.keys.clear()
    start_phase(sink, runner, 'damping')
    send(frame, 'Heart')
    sink.drain()
    return r


def test_classic_gait_key_is_busy_during_a_chain(tmp_path, monkeypatch, runner):
    # 이어 하기 (일어서기 -> 하트) 도중 걷기 모드 Classic 키 (START+RIGHT) 는 GAIT_BUSY: 일어서는 단계와 넘김이 겹치면 안 된다.
    _, sink, _, _, _, _, _, frame = unlocked_lying_heart(tmp_path, monkeypatch, runner)
    runner.serve(phase='standing_up'); sink.drain()
    assert sink.chain.active and not sink.latched
    frame('gait', request_id='g1', lease_id='fake-lease', gait='classic')
    assert (sink.gait_result['status'], sink.gait_result['code']) == ('REJECTED', 'GAIT_BUSY')
    runner.serve(phase='standing_up', wait=False)
    assert [k['key'] for k in runner.keys] == ['START+UP']


def test_first_key_ignored_ends_with_its_own_reason_not_prep_timeout(tmp_path, monkeypatch, runner):
    # 검토 P1: 앞 단계 키 (START+UP) 를 실행기가 IGNORED 로 버리면 20 초 PREP_TIMEOUT 까지 기다리지 않고 그 까닭으로 끝낸다.
    _, sink, _, _, _, _, _, _ = unlocked_lying_heart(tmp_path, monkeypatch, runner)
    runner.serve(phase='damping', key_result='IGNORED', reason='remote'); sink.drain()
    assert not sink.chain.active
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'RUNNER_IGNORED_REMOTE')
    runner.serve(phase='policy'); sink.drain(); runner.serve(phase='policy', wait=False)
    assert [k['key'] for k in runner.keys] == ['START+UP']


# ---- 잠금 중에는 앱이 로봇을 움직이지 않는다 (app-lx 12/01 01:29 · 검토 C1 과 같은 규칙) ----

def test_start_latched_lying_heart_sends_no_key(tmp_path, monkeypatch, runner):
    # 「조종 시작」 전 (연결 프로그램 잠금 · 앱 STOP 아님): 엎드림 -> 하트는 이어 하기를 시작하지 않고 START+UP 도 내지 않는다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    start_phase(sink, runner, 'damping')
    assert sink.latched and not sink._operator_stop
    send(frame, 'Heart')
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'LATCHED')
    assert not sink.chain.active
    for _ in range(2):
        sink.drain(); runner.serve(phase='damping', wait=False)
    assert not runner.keys


def test_start_latched_runner_action_key_sends_nothing(tmp_path, monkeypatch, runner):
    # 정책 중 (서 있음) 실행기 동작 키도 잠금 중이면 보내지 않는다 (actions.runner).
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    start_phase(sink, runner, 'policy')
    assert sink.latched and not sink._operator_stop
    send(frame, 'Hello')
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('REJECTED', 'LATCHED')
    sink.drain(); runner.serve(wait=False)
    assert not runner.keys


# ---- 앱 「일어서기」 는 action StandUp 으로 온다 (웹 robotact.tsx ACTS). 저수준에서 거절하지 않는다 (팀장 12/01 00:09) ----
@pytest.mark.parametrize('policy', ['start', 'ame2'])
def test_start_action_stand_up_from_lying_sends_start_up(tmp_path, monkeypatch, runner, policy):
    _, (_, sink, normal, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    sink.drain(); runner.serve(phase='damping', extra=dict(policy=policy)); sink.drain()
    send(frame, 'StandUp')
    sink.drain(); runner.serve(phase='damping', extra=dict(policy=policy)); sink.drain()
    runner.serve(phase='standing_up', extra=dict(policy=policy))
    assert [(k['key'], k['request_id']) for k in runner.keys] == [('START+UP', 'request')]
    assert sink.actions.result['code'] != 'LOWLEVEL_UNSUPPORTED'
    assert sink.actions.result['status'] in ('RUNNING', 'SUCCEEDED')
    assert not names(normal)


def test_start_action_stand_up_from_dog_sitting_rises(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    start_phase(sink, runner, 'dog_sitting')
    send(frame, 'StandUp')
    sink.drain(); runner.serve(phase='dog_sitting'); sink.drain()
    runner.serve(phase='moving')
    assert [(k['key'], k['request_id']) for k in runner.keys] == [('R1+B', 'request')]


@pytest.mark.parametrize('phase', ['policy', 'standing_up'])
def test_start_action_stand_up_while_standing_sends_nothing(tmp_path, monkeypatch, runner, phase):
    # 실행기 L2+A 는 서 있는 몸을 엎드리게 한다: 서 있으면 키 없이 성공으로 끝.
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    runner.keys.clear()
    start_phase(sink, runner, phase)
    send(frame, 'StandUp')
    sink.drain(); runner.serve(wait=False)
    assert not runner.keys
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'ALREADY_STANDING')
