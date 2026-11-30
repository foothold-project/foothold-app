"""앞 단계로 이어 하는 앱 동작 (go2_direct/chain.py · 팀장 12/01 00:09). 가짜 SDK · 가짜 실행기 소켓만, 로봇 없음."""
import pytest

from test_go2_actions import send, start_rig
from test_go2_feedback import STAND_Q
from test_go2_posture import request, rig
from test_go2_start_input import FakeRunner, runner  # noqa: F401  (fixture)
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
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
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
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    start_phase(sink, runner, 'dog_sitting')
    request(frame, 'stand_down')
    sink.drain(); runner.serve(phase='moving'); sink.drain()
    runner.serve(phase='policy'); sink.drain()
    runner.serve(phase='policy')
    assert [k['key'] for k in runner.keys] == ['R1+B', 'L2+A']
    assert sink.posture_result['request_id'] == 'request'


def test_start_lie_down_while_lying_sends_nothing(tmp_path, monkeypatch, runner):
    # 실행기 L2+A 는 감쇠에서 일어선다 (runner.cpp lie): 엎드린 로봇의 엎드리기 단추가 세우면 안 된다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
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
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    start_phase(sink, runner, 'damping')
    send(frame, 'Hello')
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    sink._operator_stop = True
    runner.serve(phase='policy'); sink.drain(); sink.drain()
    runner.serve(wait=False)
    assert [k['key'] for k in runner.keys] == ['START+UP']
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')
