"""FIX-LIST 25: 0.1 초 주기 화면 state 는 로봇마다 한 번만 만들어 화면들이 나눠 쓴다 (화면 수만큼 만들지 않음)."""
from types import SimpleNamespace

from apps.server.fh_server.realtime import SCREEN_STATE_SHARE_S, Realtime


def test_one_build_per_robot_per_period_then_fresh():
    now, built = [100.0], []
    rt = SimpleNamespace(clock=lambda: now[0], screen_state=lambda rid: built.append(rid) or (rid, now[0]))
    share = lambda rid: Realtime.shared_screen_state(rt, rid)
    first = [share('a') for _ in range(28)]  # 28 screens in one send turn
    assert built == ['a'] and all(x is first[0] for x in first)
    assert share('b') == ('b', 100.0) and built == ['a', 'b']  # another robot builds its own
    now[0] += SCREEN_STATE_SHARE_S
    assert share('a') == ('a', now[0]) and built == ['a', 'b', 'a']  # next turn: fresh state
    now[0] -= 5  # a clock that stepped back never serves the old entry
    assert share('a') == ('a', now[0])
