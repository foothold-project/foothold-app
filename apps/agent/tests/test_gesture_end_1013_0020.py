"""12/10 00:2x 실기 (f492fc134): 기지개 뒤 순정이 1013 에 머물러 방향키 · 조이스틱이 안 먹음. 몸짓 유지가 StopMove 를 막아
걸음 상태 (100) 로 돌아오지 않았다. 몸짓이 1013 에서 멈춰 끝나면 StopMove 한 번으로 걸음 상태로 돌린다. 몸짓 도중
(1006) 에는 끊지 않는다. 가짜 SDK (Replay) 만."""
import pytest

from test_stock_classic_final9c import Replay


@pytest.mark.parametrize('action', ['Stretch', 'Hello', 'Heart'])
def test_gesture_parked_at_1013_is_returned_to_walk_state_once(action):
    r = Replay(code=100)
    stop = r.stop

    def back(lane):
        stop(lane)
        if r.code == 1013:
            r.code = 100   # 순정: StopMove 로 걸음 상태
        return 0
    r.normal.StopMove = lambda: back('normal')
    r.emergency.StopMove = lambda: back('emergency')
    r.calls.clear()
    r.act(action, 'a0')
    r.go(1.0)                                   # 1006: 몸짓 도중
    assert [c for c in r.calls if c[0] == 'StopMove' and c[3] == 1006] == []
    r.code = 1013
    r.go(1.0)                                   # 1013 에서 멈춤
    ends = [c for c in r.calls if c[0] == 'StopMove' and c[3] == 1013]
    assert len(ends) == 1 and r.code == 100
    r.go(1.0)
    assert len([c for c in r.calls if c[0] == 'StopMove' and c[3] == 1013]) == 1
