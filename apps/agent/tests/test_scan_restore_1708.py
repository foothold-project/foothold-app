"""Codex 12/06 17:0x 막음 재현 (VERIFY-GO2X-SCAN-CODEX.md · go2x-verify-k7c7Jy/check_scan.py 를 시험으로).

1) Classic 확인 뒤 지도 길이 start 를 아직 꺼내지 않은 틈에 스캔 전 모드 (Sport) 로 되돌아갔다. 스캔이 끝날 때까지 Classic.
2) Point-LIO 시작 실패 뒤 사람이 취소할 때까지 Classic 에 묶였다. 실패면 바로 스캔 전 모드로.
4) 1 초 정지 판정이 0.04 m/s · 0.04 rad/s 로 움직이는 몸도 정지로 셌다.
"""
from collections import deque
import math

import pytest

from test_scan_classic import CID2, scan_rig, slam
from test_slam_mapping import runtime


def rig(root):
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    rt = runtime(root, real_health=True, service_run=lambda *_: 0,
                 env={'FH_MAPPING_SERVICE_CONTROL_ENABLED': 'true', 'FH_MAPPING_POINT_LIO_FRAME': 'map'})
    rt.services.allowed = lambda: True
    rt.services.launch = lambda: None
    session.mapping.onboard = rt
    session.mapping.command = rt.command
    return clock, sink, session, measured, frame, calls, rt


def tick(clock, measured, frame, sink, code, n=20, until=None):
    for _ in range(n):
        if until is not None and until():
            return
        clock.value += .05
        measured(0, error_code=code); frame('ping'); sink.drain()


def test_classic_holds_while_start_waits_in_mapping_queue(tmp_path):
    clock, sink, session, measured, frame, calls, rt = rig(tmp_path)
    try:
        measured(0, error_code=100)
        slam(frame, 'start', gait='classic')
        sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
        tick(clock, measured, frame, sink, 2010, until=lambda: len(calls) > 1)
        assert [x['op'] for x in rt.commands] == ['start']
        assert calls == [True]          # 옛 판: [True, False] (지도 길이 꺼내기 전 Sport 로 되돌림)
        assert session.scanning()
        rt.step()
        tick(clock, measured, frame, sink, 2010)
        assert rt.scanning() and calls == [True]
    finally:
        rt.close()


def test_failed_start_restores_previous_gait_without_cancel(tmp_path):
    clock, sink, session, measured, frame, calls, rt = rig(tmp_path)
    try:
        measured(0, error_code=100)
        slam(frame, 'start', gait='classic')
        sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
        rt.step()
        assert rt.core.session_id and session.scan_restore is not None and calls == [True]
        rt.services.status = 'STOPPED'
        rt.services.start_error = '위치 계산이 다시 켜진 뒤 위치와 점 자료가 오지 않습니다.'
        rt.step()
        assert rt.core.error_code == 'MAPPING_SERVICES_FAILED' and rt.core.reason.startswith('위치 계산이')
        from foothold_agent.voice.actor import scan_fail
        assert scan_fail(session) == 'data'   # 까닭 한 문장 (위치 자료)
        tick(clock, measured, frame, sink, 2010, until=lambda: calls == [True, False])
        assert not rt.scanning() and calls == [True, False]   # 옛 판: 취소 전까지 [True]
        slam(frame, 'cancel', cid=CID2)   # 뒤늦은 취소도 그대로 닫힌다
        rt.step()
        assert rt.core.status == 'CANCELLED'
    finally:
        rt.close()


class Clock:
    value = 100.

    def __call__(self):
        return self.value


@pytest.mark.parametrize('hz', [290, 500])
@pytest.mark.parametrize('speed, yaw_rate, ready', [(0., 0., True), (.01, 0., True), (.04, 0., False), (0., .04, False),
                                                    (.15, 0., False)])
def test_settle_rejects_slow_motion(tmp_path, hz, speed, yaw_rate, ready):
    clock = Clock()

    def run(action, service):
        if action == 'restart':
            rt.poses.sports.clear()
        return 0
    rt = runtime(tmp_path, real_health=True, now=clock, service_run=run)
    rt.services.allowed = lambda: True
    start, count = clock.value, 0

    def sleep(step):
        nonlocal count
        for _ in range(round(step * hz)):
            count += 1
            t = count / hz
            clock.value = start + t
            rt.poses.append(rt.poses.sports, count, (speed * t, 0., 0.),
                            (math.cos(yaw_rate * t / 2), 0., 0., math.sin(yaw_rate * t / 2)))
        rt.pointlio.state = ((clock.value, count, (speed * t, 0., 0.)), (clock.value, count, True), None)
    rt.services.sleep = sleep
    try:
        try:
            rt.services.restart_pointlio(rt.services.version)
            outcome = True
        except OSError:
            outcome = False
        assert outcome is ready
        if ready:
            assert clock.value - start < 3.
    finally:
        rt.close()


# Codex 12/06 17:17 재검증 막음 2 · 3 재현 (go2x-verify2-1709/probe_agent2.py 를 시험으로)
from types import SimpleNamespace as NS  # noqa: E402


def init_with(path, hz, case):
    clock = NS(value=100.)
    count = 0
    rt = runtime(path, real_health=True, now=lambda: clock.value, service_run=lambda *_: 0)
    rt.services.allowed = lambda: True

    def sleep(step):
        nonlocal count
        for _ in range(round(step * hz)):
            count += 1
            t = count / hz
            clock.value = 100. + t
            x, vx, yaw, wz = case(t)
            rt.poses.sport(NS(stamp=NS(sec=1, nanosec=count), position=(x, 0., 0.), velocity=(vx, 0., 0.), yaw_speed=wz,
                              imu_state=NS(quaternion=(math.cos(yaw / 2), 0., 0., math.sin(yaw / 2)))))
        rt.pointlio.state = ((clock.value, count, (x, 0., 0.)), (clock.value, count, True), None)
    rt.services.sleep = sleep
    try:
        try:
            rt.services.restart_pointlio(rt.services.version)
            return True
        except OSError:
            return False
    finally:
        rt.close()


W = 2 * math.pi * 2.5
CASES = {
    'still': (lambda t: (0., 0., 0., 0.), True),
    'stand-jitter': (lambda t: (.002 * math.sin(W * t), .005 * W * math.cos(W * t) / 2.5, 0., 0.), True),
    'swing-4.8cm': (lambda t: (.024 * math.sin(W * t), .024 * W * math.cos(W * t), 0., 0.), False),
    'speed-only': (lambda t: (0., .15, 0., 0.), False),
    'yaw-swing': (lambda t: (0., 0., .02 * math.sin(W * t), .02 * W * math.cos(W * t)), False),
}


@pytest.mark.parametrize('hz', [290, 500])
@pytest.mark.parametrize('name', list(CASES))
def test_settle_counts_only_real_stillness(tmp_path, hz, name):
    case, ready = CASES[name]
    assert init_with(tmp_path, hz, case) is ready


def test_consecutive_scan_waits_for_new_points_before_start_cue(tmp_path):
    from test_scan_classic import SID2
    from foothold_agent.voice.actor import scan_phase
    from foothold_agent.voice.runner import Runner
    clock, sink, session, measured, frame, calls, rt = rig(tmp_path)
    try:
        measured(0, error_code=2010)
        slam(frame, 'start', gait='classic')
        rt.step()
        rt.core.cells[(0, 0, 0)] = 1   # 앞 스캔의 칸 (finish_remote_report 가 남김)
        rt.finish_remote_report({'status': 'SAVED'}, rt.core.session_id)
        rt.services.status = 'STOPPED'
        before = scan_phase(session)
        slam(frame, 'start', sid=SID2, cid=CID2, gait='classic')
        assert [item['session_id'] for item in rt.commands] == [SID2] and len(rt.core.cells) == 1
        between = scan_phase(session)
        state = NS(now=lambda: 0., cue_at={}, scan_prep_at=None)
        cues = [n for n, emit in Runner._scan_edges(state, {'scan': between}, {'scan': before}, True) if emit]
        assert between == 'prep' and 'scan-start' not in cues and 'scan-go' not in cues   # 옛 판: 'on' · scan-start
        rt.step()
        assert rt.core.session_id == SID2 and scan_phase(session) == 'prep'
    finally:
        rt.close()


def test_scan_end_does_not_stand_up_a_body_laid_down_during_the_scan():
    # 팀장 12/08 19:28 실기 (run.log scan-restore:3d587080 action=stand_up): Sport 에서 스캔 시작 → 스캔 중 리모컨으로 엎드림
    # → 「스캔 끝내기」 에 되돌리기가 일어서기부터 냈다. 사람이 누르지 않은 자세 변경이라 엎드린 몸은 되돌리지 않는다
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    stood = []
    normal.StandUp = lambda: stood.append(1) or 0
    measured(0, error_code=100)                        # Sport 로 서 있음
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert session.mapping.frames[-1][0] == 'start' and session.scan_restore is not None
    measured(0, error_code=1002, body_height=.07)      # 스캔 중 엎드림 (Go2 X 실기 mode 0 · 0.07 m)
    slam(frame, 'save')
    for _ in range(20):
        clock.value += .05
        measured(0, error_code=1002, body_height=.07); frame('ping'); sink.drain()
    assert session.scan_restore is None
    assert calls == [True] and stood == []             # Classic 바꾸기 한 번뿐 · 일어서기 · 되돌리기 없음
    assert all(not str(c[0]).startswith('Stand') for c in normal.calls)


def test_scan_end_still_restores_a_standing_body():
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    slam(frame, 'save')
    for _ in range(20):
        clock.value += .05
        measured(0, error_code=2010); frame('ping'); sink.drain()
    assert calls == [True, False]                      # 서 있으면 스캔 전 Sport 로 그대로 되돌림


def _scan_then(case):
    """Sport 서서 스캔 시작 → Classic → 스캔 중 case 자세 → 저장. (몸 SDK 기록, 걷기 바꾸기 기록, session)"""
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    body = []
    normal.StandUp = lambda: body.append('StandUp') or 0
    normal.RiseSit = lambda: body.append('RiseSit') or 0
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert session.scan_restore is not None
    if case == 'retry-then-lying':   # 첫 되돌리기 요청을 GAIT_MOVING 으로 거절되게
        act, first = sink.gait.request, [True]

        def moving_first(*args, **kwargs):
            if first[0]:
                first[0], kwargs['moving'] = False, True
            return act(*args, **kwargs)
        sink.gait.request = moving_first
    for i in range(8):
        clock.value += .05
        measured(10, error_code=2010, body_height=.33) if case == 'sit-mode-10' else measured(0, error_code=2010)
        frame('ping'); sink.drain()
    slam(frame, 'save')
    for i in range(44):
        clock.value += .05
        if case == 'sit-mode-10':
            measured(10, error_code=2010, body_height=.33)
        elif case == 'retry-then-lying' and i >= 1:   # 첫 요청이 거절된 뒤 엎드림
            measured(0, error_code=1002, body_height=.07)
        else:
            measured(0, error_code=2010)
        frame('ping'); sink.drain()
    return body, calls, session


@pytest.mark.parametrize('case', ['sit-mode-10', 'retry-then-lying'])
def test_scan_end_keeps_mode10_sit_and_rechecks_posture_on_retry(case):
    # Codex 12/08 19:46: mode 10 앉음 (자세 분류 UNKNOWN) 에 RiseSit, 첫 되돌리기가 GAIT_MOVING 으로 거절된 뒤 엎드린 몸에 StandUp
    from foothold_agent.voice.actor import scan_keep
    body, calls, session = _scan_then(case)
    assert body == [] and calls == [True] and session.scan_restore is None
    assert scan_keep(session) is True                 # 음성: 복귀 예고 (scan-done-restore) 를 고르지 않음


def test_scan_restore_voice_only_when_restoring():
    from types import SimpleNamespace as NS
    from foothold_agent.voice.actor import scan_keep
    from foothold_agent.voice.runner import Runner
    body, calls, session = _scan_then('standing')
    assert body == [] and calls == [True, False] and scan_keep(session) is False
    voice = NS(now=lambda: 0., cue_at={}, scan_prep_at=None)
    edges = lambda keep: [n for n, on in Runner._scan_edges(
        voice, {'scan': 'saving', 'scan_back': False, 'scan_keep': keep}, {'scan': 'on', 'scan_back': True}, True) if on]
    assert edges(False) == ['scan-done-restore'] and edges(True) == ['scan-done']


@pytest.mark.parametrize('mode,code,height,banned', [(0, 1002, .07, 'StandUp'), (10, 2010, .33, 'RiseSit')])
def test_scan_restore_rechecks_posture_inside_the_gait_request(mode, code, height, banned):
    # Codex 12/08 20:19: 되돌리기 전 자세 확인 (서 있음) 과 걷기 요청 사이에 엎드림 · 앉음 표본이 들어오면 일어서기가 붙었다.
    # 스캔 끝 되돌리기는 요청 잠금 안에서 다시 보고, 일어서기를 붙이지 않고 거절한다
    from foothold_agent.voice.actor import scan_keep
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    body = []
    normal.StandUp = lambda: body.append('StandUp') or 0
    normal.RiseSit = lambda: body.append('RiseSit') or 0
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    act, sent = sink.gait.request, []

    def interleave(*args, **kwargs):
        if not sent:   # 첫 되돌리기: 확인을 통과한 뒤 요청 직전에 새 표본
            measured(mode, error_code=code, body_height=height)
        sent.append(args[0])
        return act(*args, **kwargs)
    sink.gait.request = interleave
    slam(frame, 'save')
    for _ in range(30):
        clock.value += .05
        frame('ping'); sink.drain()
    assert len(sent) == 1 and body == [] and calls == [True]
    assert sink.gait_result['code'] == 'GAIT_NOT_STANDING' and session.scan_restore is None and scan_keep(session)


def test_scan_restore_voice_waits_for_an_accepted_request():
    # Codex 12/08 20:19: 첫 GAIT_MOVING 거절 직후 읽은 음성이 실제로 하지 않는 복귀를 예고했다
    from foothold_agent.voice.actor import scan_keep
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    act = sink.gait.request
    sink.gait.request = lambda *a, **k: act(*a, **{**k, 'moving': True})
    slam(frame, 'save')
    frame('ping')
    assert sink.gait_result['code'] == 'GAIT_MOVING' and session.scan_restore is not None
    assert scan_keep(session) is True                  # 거절 뒤 다시 보낼 때까지는 복귀 예고 없음
