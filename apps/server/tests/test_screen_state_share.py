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


def test_shared_state_text_is_built_once_and_matches_send_json():
    """2 단계: 나눠 준 dict 의 JSON 글자를 로봇마다 한 번만 만들고, starlette send_json 과 같은 글자다."""
    import json
    now, dumps = [100.0], []
    body = {'t': 'state', 'robot': 'a', 'name': '근무조', 'x': 1.5, 'n': None}
    rt = SimpleNamespace(clock=lambda: now[0], screen_state=lambda rid: dict(body))
    shared = Realtime.shared_screen_state(rt, 'a')
    real = json.dumps
    texts = []
    try:
        json.dumps = lambda *a, **k: dumps.append(1) or real(*a, **k)
        texts = [Realtime.shared_state_text(rt, shared) for _ in range(28)]
    finally:
        json.dumps = real
    assert len(dumps) == 1 and len(set(texts)) == 1
    assert texts[0] == json.dumps(body, separators=(',', ':'), ensure_ascii=False)  # starlette send_json
    assert Realtime.shared_state_text(rt, dict(body)) is None  # another dict (a notice · a fresh state): plain send_json
