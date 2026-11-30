"""걷기 모드 'ame2' (12/01): 순정에서 실행기 키 START+DOWN (Ame2Policy, 리모컨 아래+Start 와 같은 길). 가짜 실행기 소켓만."""
import pytest

from test_go2_gait import factory_with_runner, gait, result
from test_go2_start_input import runner  # noqa: F401


def test_factory_ame2_sends_start_down(tmp_path, monkeypatch, runner):
    (_, sink, normal, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke')
    gait(frame, 'ame2', request_id='a1')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT') and not session.core.latch
    runner.serve(phase='high', key_result='STARTED')
    sink.drain()
    assert runner.keys[-1]['key'] == 'START+DOWN' and runner.keys[-1]['action'] == 'Ame2Policy'
    assert runner.keys[-1]['request_id'] == 'a1' and len(runner.keys) == 1
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    session._state()
    assert sink.gait.pending is None
    assert sink.gait.result == dict(request_id='a1', gait='ame2', status='SUCCEEDED', code='OK', sdk_code=None)


@pytest.mark.parametrize('reason', ['not_loaded', 'no_map_source', 'pose_stale', 'map_stale'])
def test_factory_ame2_runner_refusal_is_not_ready(tmp_path, monkeypatch, runner, reason):
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'ame2', request_id='r1')
    runner.serve(phase='high', key_result='IGNORED', reason=reason)
    sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY') and sink.gait.pending is None


@pytest.mark.parametrize('condition,code', [('input', 'GAIT_MOVING'), ('moving', 'GAIT_MOVING'),
                                            ('lying', 'GAIT_NOT_STANDING'), ('app_stop', 'GAIT_LATCHED'),
                                            ('lease', 'GAIT_LEASE_LOST'), ('stop', 'GAIT_LATCHED')])
def test_factory_ame2_gates_send_no_key(tmp_path, monkeypatch, runner, condition, code):
    (_, sink, _, _, session, _, measured, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    if condition == 'input': sink.pending = (.1, 0, 0)
    if condition == 'moving': measured(0, velocity=(.1, 0, 0))
    if condition == 'lying': measured(5, body_height=.1)
    if condition == 'app_stop': sink._operator_stop = True
    if condition == 'stop': frame('stop')
    gait(frame, 'ame2', request_id='m1', lease_id='other-lease' if condition == 'lease' else 'fake-lease')
    runner.serve(wait=False)
    assert result(sink) == ('REJECTED', code) and sink.gait.pending is None and not runner.keys
