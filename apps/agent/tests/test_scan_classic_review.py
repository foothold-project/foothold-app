"""Codex 12/03 스캔 Classic 반려 재현 (REPORT-scan-classic.md 1 · 2). 5789fc10d 에서 셋이 실패, 고친 판에서 다섯 다 통과."""
from test_go2_gait import runner, start_rig
from test_scan_classic import Mapping, gait, scan_rig, slam


def test_factory_ack_does_not_yet_confirm_classic():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    assert session._state()['gait']['gait'] == 'sport'
    slam(frame, 'start', gait='classic')
    assert session.mapping.frames == []
    sink.drain()
    sink.drain()
    frame('ping')
    assert calls == [True]
    assert session._state()['gait']['gait'] == 'sport'
    assert session.mapping.frames == []


def test_pause_cannot_forward_start_while_classic_still_pending():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    assert sink.gait_result['status'] == 'RUNNING'
    assert session.mapping.frames == []
    slam(frame, 'pause')
    assert calls == []
    assert not any(op == 'start' for op, *_ in session.mapping.frames), session.mapping.frames


def test_stop_during_classic_refuses_scan():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    frame('stop')
    sink.drain()
    frame('ping')
    assert not calls
    assert session.mapping.frames[0][0] == 'refuse'


def test_existing_classic_sample_does_not_bypass_pending_sport_switch():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=2010)
    assert session._state()['gait']['gait'] == 'classic'
    gait(frame, 'sport')
    assert sink.gait_result['status'] == 'RUNNING'
    slam(frame, 'start', gait='classic')
    sink.drain()
    sink.drain()
    frame('ping')
    assert not (session.mapping.frames[0][0] == 'start' and calls == [False])


def test_runner_waits_for_fresh_classic_feedback(tmp_path, monkeypatch, runner):
    marker, (_, sink, _, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    session.mapping = Mapping([])
    slam(frame, 'start', gait='classic')
    runner.serve(key_result='STARTED')
    sink.drain()
    frame('ping')
    assert runner.keys[-1]['key'] == 'START+RIGHT'
    assert session.mapping.frames == []
    marker.unlink()
    frame('ping')
    assert session.mapping.frames == []
    measured(0, error_code=2010)
    frame('ping')
    assert session.mapping.frames == [('start', 0)]
