"""12/09 00:5x 실기 (Jetson foothold-robot-run.log): 앱으로 Classic (2010) 을 고른 뒤 키보드 조종 중 입력 끊김
(output_input_stale) 정지 바로 뒤 정상 길 StopMove 가 나가고 순정이 Sports (100) 로 돌아갔다 · gait-sport 말 세 번.
팀장 12/09 01:01: 정지 명령은 앱 STOP · 음성 STOP 때만. 가짜 SDK 는 StopMove 를 받으면 2010 -> 100 (final9c Replay)."""

from test_stock_classic_final9c import Replay


def test_classic_kept_after_drive_and_input_gap():
    r = Replay()
    r.frame('gait', request_id='g1', lease_id='fake-lease', gait='classic')
    r.go(2.0)
    assert r.code == 2010, r.calls
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    n = len(r.calls)
    r.dq = .6   # 걷는 몸 (멈추지 않은 관절)
    for seq in range(1, 9):   # 키보드 조종: 0 한 번 뒤 앞으로
        r.frame('cmd', lease_id='fake-lease', seq=seq, axes=[0., 0., 0.] if seq == 1 else [1.5, 0., 0.])
        r.go(.05)
    r.go(1.5)   # 입력 끊김 (키를 뗀 줄이 늦음 · output_input_stale · input_deadman)
    assert [c for c in r.calls[n:] if c[0] == 'StopMove'] == [], r.calls[n:]
    assert r.code == 2010


def test_human_stop_still_sends_stop_move_in_classic():
    r = Replay(code=2010)
    r.frame('stop', cause='user_stop', stop_ref=7)
    r.go()
    assert {c[1] for c in r.calls if c[0] == 'StopMove'} == {'normal', 'emergency'}


def test_held_arrow_key_resumes_after_input_gap_without_release():
    # 팀장 12/09 01:04 「방향키 멈칫」: 누른 채 입력 줄이 잠깐 늦어 (0.4 s) 입력 끊김 정지가 나도, 다음 같은 입력이 손 뗌 없이 곧 움직인다
    r = Replay(code=2010)
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    assert not r.session.core.latch, r.session.core.latch_cause
    r.frame('cmd', lease_id='fake-lease', seq=1, axes=[0., 0., 0.]); r.go(.05)
    for seq in range(2, 6):
        r.frame('cmd', lease_id='fake-lease', seq=seq, axes=[1.5, 0., 0.]); r.go(.05)
    r.go(.4)   # 공백
    r.normal.calls.clear()
    for seq in range(6, 12):
        r.frame('cmd', lease_id='fake-lease', seq=seq, axes=[1.5, 0., 0.]); r.go(.05)
    moves = [c[1] for c in r.normal.calls if c[0] == 'Move']
    assert any(m[0] > 0 for m in moves), (moves, r.session.core.reason, r.sink.movement_reason())
    assert not r.session.core.latch and r.code == 2010
