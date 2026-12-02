"""12/03 조종 화면 끊김: 에이전트 표본이 1 s 넘게 묵어 빈 자세를 보내도 화면 위치는 마지막 값 + 나이(stale_ms) · 관문 위치는 그대로 null."""
from datetime import timedelta

from apps.contracts import models as C
from apps.server.fh_server import realtime as RT, robots as R
from apps.server.fh_server.realtime import Realtime
from .test_response_latency import rig
from .test_realtime import state as base

FLOOR, MAP = '00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000a1'
POSE = {'floor_id': FLOOR, 'map_version_id': MAP, 'x': 1.5, 'y': -2.0, 'yaw': .25, 'confidence': .9}


def state(pose=None):
    d = base()
    if pose:
        d['pose'] = pose
    return d


def test_stale_agent_sample_keeps_last_pose_on_screen_with_age(monkeypatch):
    t = [RT.now()]
    monkeypatch.setattr(RT, 'now', lambda: t[0]); monkeypatch.setattr(R, 'now', lambda: t[0])
    runtime, peer, rid = rig()
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(pose=POSE)))
    shown = Realtime.screen_state(runtime, rid)['location']
    assert (shown['x'], shown['y'], shown.get('stale_ms')) == (1.5, -2.0, None)
    t[0] += timedelta(seconds=1.4)   # 부하: 에이전트 관측이 1 s 창을 넘어 빈 자세
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state()))
    assert peer.state['location'] is None   # 관문(일정 · 넘겨주기 · 점검)이 읽는 값은 예전 그대로
    frame = Realtime.screen_state(runtime, rid)
    assert (frame['location']['x'], frame['location']['map_version_id']) == (1.5, MAP)
    assert frame['location']['stale_ms'] == 1400
    assert C.ScreenState.model_validate(frame).location.stale_ms == 1400
    t[0] += timedelta(seconds=.2)   # 새 자세가 오면 나이 없음 · 붙든 값 비움
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(pose={**POSE, 'x': 1.6})))
    assert Realtime.screen_state(runtime, rid)['location'].get('stale_ms') is None and peer.state['location_held'] is None


def test_held_pose_expires_after_hold_window(monkeypatch):
    t = [RT.now()]
    monkeypatch.setattr(RT, 'now', lambda: t[0]); monkeypatch.setattr(R, 'now', lambda: t[0])
    runtime, peer, rid = rig()
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state(pose=POSE)))
    t[0] += timedelta(seconds=R.LOCATION_HOLD_S + .1)
    assert Realtime.accept_state(runtime, rid, peer, C.AgentState.model_validate(state()))
    assert Realtime.screen_state(runtime, rid)['location'] is None   # 10 s 넘게 묵은 자리는 더는 위치가 아님
