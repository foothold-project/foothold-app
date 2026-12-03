"""Codex 12/03 스캔 Classic 3차 반려 재현 (REPORT-scan-classic.md 3차 1). 걸음 값과 순번은 한 표본에서. 527c16292 에서 둘 실패, 고친 판에서 통과."""
from test_go2_feedback import low, sport
from test_go2_gait import runner, start_rig
from test_scan_classic import Mapping, scan_rig, slam


def test_classic_and_sequence_are_taken_from_the_same_sample(monkeypatch):
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain()
    sink.drain()
    frame('ping')
    assert calls == [True] and session.mapping.frames == []
    feedback = session.feedback
    feedback.lowstate(low(100))
    feedback.sportmodestate(sport(100, error_code=2010))
    posture_feedback = sink.posture_feedback
    snapshots = []

    def read_posture():
        sample = posture_feedback()
        snapshots.append(sample['motion_state'])
        if len(snapshots) == 1:
            assert sample['motion_state'] == 2010
            feedback.lowstate(low(101))
            feedback.sportmodestate(sport(101, error_code=100))
        return sample

    monkeypatch.setattr(sink, 'posture_feedback', read_posture)
    frame('ping')
    assert snapshots[:2] == [2010, 100]
    assert posture_feedback()['motion_state'] == 100
    assert session.mapping.frames == []


def test_pre_handover_classic_cannot_borrow_the_sequence_of_new_sport(tmp_path, monkeypatch, runner):
    marker, (_, sink, _, _, session, _, measured, frame) = start_rig(
        tmp_path, monkeypatch, runner.port, runner)
    session.mapping = Mapping([])
    slam(frame, 'start', gait='classic')
    runner.serve(key_result='STARTED')
    sink.drain()
    frame('ping')
    measured(0, error_code=2010)
    marker.unlink()
    frame('ping')
    assert session.mapping.frames == []
    assert sink.gait_result['status'] == 'SUCCEEDED'
    posture_feedback = sink.posture_feedback
    before = posture_feedback()
    assert before['motion_state'] == 2010
    handover_sequence = session.scan_start['after']
    assert before['sequence'] <= handover_sequence
    evidence = []

    def read_posture():
        sample = posture_feedback()
        evidence.append((sample['motion_state'], sample['sequence']))
        if len(evidence) == 1:
            session.feedback.lowstate(low(100))
            session.feedback.sportmodestate(sport(100, error_code=100))
        return sample

    monkeypatch.setattr(sink, 'posture_feedback', read_posture)
    frame('ping')
    assert evidence[0] == (2010, before['sequence'])
    assert evidence[1][0] == 100 and evidence[1][1] > handover_sequence
    assert session.mapping.frames == []
