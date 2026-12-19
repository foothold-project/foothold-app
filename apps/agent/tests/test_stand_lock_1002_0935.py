"""12/10 09:27~09:31 실기 (Jetson ~/bak-e064/run-0932.log): 앱 일어서기 뒤 순정이 1002 (서서 잠금) 에 약 188 s 머물러 방향키 ·
조이스틱이 안 먹음. 09:31 StopMove 직후 100. 1002 에 머문 몸에 0 이 아닌 이동 입력이 오면 StopMove 한 번 (1013 과 같은 길) 뒤
입력은 그대로 Move. 입력 0 이면 아무 것도 안 냄. 엎드림 (1001) 은 그대로. 가짜 SDK (Replay) 만."""
from test_stock_classic_final9c import Replay


def _rig(code, height=.32):
    r = Replay(code=100)
    r.session.feedback.accept_error_codes = frozenset({100})
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    r.code, r.height = code, height
    r.go(1.0)

    def back(lane):
        r.stop(lane)
        if r.code == 1002:
            r.code = 100   # 순정: StopMove 로 걸음 상태 (12/07 · 12/10 실기)
        return 0
    r.normal.StopMove = lambda: back('normal')
    r.emergency.StopMove = lambda: back('emergency')
    r.normal.calls.clear(); r.calls.clear()
    return r


def _drive(r, axes, n=10):
    r.frame('cmd', lease_id='fake-lease', seq=1, axes=[0., 0., 0.]); r.go(.05)   # 손 뗌 한 번 (조종 시작 뒤 첫 입력)
    for seq in range(2, n):
        r.frame('cmd', lease_id='fake-lease', seq=seq, axes=axes); r.go(.05)


def test_1002_move_input_stops_once_then_walks():
    r = _rig(1002)
    _drive(r, [1.5, 0., 0.])
    stops = [c for c in r.calls if c[0] == 'StopMove']
    assert len(stops) == 1 and stops[0][3] == 1002, r.calls
    assert r.code == 100
    moves = [c[1] for c in r.normal.calls if c[0] == 'Move']
    assert any(m[0] > 0 for m in moves), r.normal.calls


def test_1002_zero_input_sends_nothing():
    r = _rig(1002)
    _drive(r, [0., 0., 0.])
    assert [c for c in r.calls if c[0] == 'StopMove'] == []
    assert r.code == 1002


def test_1001_lying_move_input_unchanged():
    r = _rig(1001, height=.07)
    _drive(r, [1.5, 0., 0.])
    assert [c for c in r.calls if c[0] == 'StopMove'] == []
    assert r.code == 1001
    assert not any(c[0] == 'Move' and c[1][0] > 0 for c in r.normal.calls), r.normal.calls
