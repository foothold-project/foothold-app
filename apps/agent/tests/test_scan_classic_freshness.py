"""Codex 12/03 스캔 Classic 2차 반려 재현 (REPORT-scan-classic.md 2차 1 · 2 · 3). 2c2a3bd90 에서 셋 실패, 고친 판에서 넷 다 통과.

스캔 확인은 지금 받은 2010 만 (SDK 접수 · 실행기 인계 뒤 표본), 칩의 마지막 모드 기억과 섞지 않는다."""
from test_go2_gait import runner, start_rig
from test_scan_classic import Mapping, scan_rig, slam


def test_runner_rejects_cached_classic_while_still_in_low_level(tmp_path, monkeypatch, runner):
    marker, (clock, sink, _, _, session, _, measured, frame) = start_rig(
        tmp_path, monkeypatch, runner.port, runner)
    session.mapping = Mapping([])
    slam(frame, 'start', gait='classic')
    runner.serve(key_result='STARTED')
    sink.drain()
    frame('ping')
    assert session.mapping.frames == []
    assert sink.gait_result['code'] == 'RUNNER_STARTED'
    measured(0, error_code=2010)
    assert session.mapping.frames == []
    clock.value += .05
    marker.unlink()
    frame('ping')
    assert session.mapping.frames == []
    measured(0, error_code=2010)
    assert session.mapping.frames == [('start', 0)]


def test_age_limit_rejects_an_expired_classic_sample_at_start():
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=2010)
    assert sink.gait.mode() == 'classic'
    clock.value += .21
    assert sink.gait.mode() is None
    slam(frame, 'start', gait='classic')
    assert not any(op == 'start' for op, *_ in session.mapping.frames)


def test_stop_after_sdk_ack_cancels_wait_for_classic():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain()
    sink.drain()
    frame('ping')
    assert calls == [True]
    assert sink.gait_result['status'] == 'SUCCEEDED'
    assert session.mapping.frames == []
    frame('stop')
    sink.drain()
    measured(0, error_code=2010)
    frame('ping')
    assert session.operator_stop
    assert session.mapping.frames[0][0] == 'refuse'


def test_classic_received_after_confirmation_deadline_does_not_start_mapping():
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain()
    sink.drain()
    frame('ping')
    assert calls == [True] and session.mapping.frames == []
    clock.value += 2.95
    frame('ping')
    assert session.mapping.frames == []
    clock.value += .1
    measured(0, error_code=2010)
    assert session.mapping.frames[0][0] == 'refuse'
