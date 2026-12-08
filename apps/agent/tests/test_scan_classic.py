"""스캔 시작 = Classic 먼저 (mai 12/01 03:06 결정 · SCAN-FLOW-GOALZ-1201.md A 절 1 · 2 번). 가짜 SDK · 가짜 지도 길만.

(1) 서버가 slam start 에 gait='classic' 을 실어 보내면 에이전트는 Classic 바꾸기를 먼저 내고, 그 바꾸기가 끝난 뒤에
    (성공 · 거절 · 실패 어느 쪽이든) 지도 길에 start 를 넘긴다 (녹화 · Point-LIO 는 그 뒤). 조종권은 보지 않는다.
    정지 잠김 · 움직이는 중 · 서 있지 않음 관문은 그대로 (안전 관문은 줄이지 않는다).
(2) 스캔 중 (start 를 넘긴 뒤 save · cancel 전) 화면 걸음 바꾸기 (t:'gait') 는 무시한다. 스캔이 끝나면 다시 받는다.
"""
from test_go2_gait import rig, gait, result, start_rig
from test_go2_start_input import runner  # noqa: F401

SID2, CID2 = '44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555'
SID, FID, CID = ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
                 '33333333-3333-4333-8333-333333333333')


class Onboard:
    def __init__(self):
        self.live = False

    def scanning(self):
        return self.live


class Mapping:
    """지도 길 대역: 받은 slam 프레임과 그때의 순정 ClassicWalk 호출 수를 적는다."""
    def __init__(self, calls):
        self.calls, self.frames, self.onboard = calls, [], Onboard()

    def command(self, frame, refuse=None):
        if refuse is not None:   # 지도 길은 녹화 · Point-LIO 없이 이 까닭으로 세션을 닫게 한다
            self.frames.append(('refuse', frame['session_id'], *refuse) if refuse[0] != 'SCAN_LATCHED' else ('refuse', frame['session_id'], refuse[0]))
            return
        self.frames.append((frame['op'], len(self.calls)))
        if frame['op'] == 'start':
            self.onboard.live = True
        elif frame['op'] in ('save', 'cancel'):
            self.onboard.live = False


def slam(frame, op, sid=SID, cid=CID, **extra):
    frame('slam', op=op, session_id=sid, floor_id=FID, source='point_lio', pipeline='point_lio+glim',
          final_source='glim', command_id=cid, requested_at='2026-12-01T03:10:00Z', revision=1, **extra)


def scan_rig():
    r = rig(0)
    _, sink, normal, _, session, _, _, _ = r
    calls = []
    normal.ClassicWalk = lambda value: calls.append(value) or 0
    session.mapping = Mapping(calls)
    return r, calls


def test_scan_start_switches_to_classic_before_mapping_start():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    # 바꾸기가 끝나기 전에는 지도 길 (녹화) 에 start 가 가지 않는다
    assert session.mapping.frames == []
    assert sink.gait_result['gait'] == 'classic' and sink.gait_result['status'] == 'RUNNING'
    sink.drain(); sink.drain()
    assert calls == [True]
    frame('ping')
    assert result(sink) == ('SUCCEEDED', 'OK')
    assert session.mapping.frames == []   # SDK 접수만으로는 아니다 (Codex 12/03 반려 2)
    measured(0, error_code=2010)          # 신선한 표본이 순정 Classic
    frame('ping')
    assert session.mapping.frames == [('start', 1)]   # ClassicWalk(True) 한 번 · Classic 확인 뒤에 start


def test_scan_start_classic_needs_no_lease():
    (_, sink, _, _, session, client, measured, frame), calls = scan_rig()
    gait(frame, 'classic', request_id='hand', lease_id='other-lease')
    assert result(sink) == ('REJECTED', 'GAIT_LEASE_LOST')   # 화면 바꾸기는 여전히 조종권이 있어야 한다
    # 조종권 없음 (잠금은 풀린 채). 스캔 시작 프레임에는 lease_id 가 없다.
    session.lease_confirmed, session.lease_id, session.holder_type = False, None, None
    assert not sink.posture_authorized('fake-lease')
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain()
    measured(0, error_code=2010)
    client._emit(session.tick())
    assert calls == [True]
    assert session.mapping.frames == [('start', 1)]


def test_latched_scan_start_records_nothing_then_unlock_and_press_again():
    # mai 12/01 03:19: 잠금 관문은 그대로. 잠금으로 Classic 이 거절되면 스캔을 시작하지 않는다 (녹화 · Point-LIO 없음)
    r, calls = scan_rig()
    _, sink, _, _, session, _, _, frame = r
    frame('stop')
    sink.drain()
    slam(frame, 'start', gait='classic')
    sink.drain(); frame('ping')
    assert calls == []
    assert result(sink) == ('REJECTED', 'GAIT_LATCHED')
    assert session.mapping.frames == [('refuse', SID, 'SCAN_LATCHED')]
    assert not session.scanning()
    # 풀고 다시 누름 (서버는 새 세션) -> Classic 뒤 녹화
    _, _, _, _, _, _, measured, _ = r
    sink.check_watchdog(); measured()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured(); sink.drain(); measured()
    frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[0, 0, 0])   # 풀기 뒤 손 뗌 한 번 (화면 조종과 같은 관문)
    sink.drain(); measured()
    assert not session.core.latch and not sink.latched and not sink.movement_reason()
    slam(frame, 'start', sid=SID2, cid=CID2, gait='classic')
    assert session.mapping.frames[-1][0] == 'refuse'   # 아직 바꾸는 중
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert calls == [True]
    assert session.mapping.frames[-1] == ('start', 1)


def test_already_classic_starts_recording_even_when_latched_without_body_command():
    (_, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=2010)   # 순정 Classic (gait.py CLASSIC_STATE)
    assert session._state()['gait']['gait'] == 'classic'
    frame('stop')
    sink.drain()
    normal.calls.clear()
    slam(frame, 'start', gait='classic')
    assert session.mapping.frames == [('start', 0)]
    sink.drain(); frame('ping')
    assert calls == [] and sink.gait_result is None   # 걷기 요청 자체가 없다 (ClassicWalk · 실행기 키 없음)


def test_scan_start_without_gait_field_is_forwarded_as_before():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start')   # 옛 서버: gait 칸 없음
    assert session.mapping.frames == [('start', 0)]
    sink.drain(); sink.drain()
    assert calls == [] and sink.gait_result is None   # 걷기 요청 자체가 없다 (ClassicWalk · 실행기 키 없음)


def test_gait_change_is_ignored_while_scanning_and_accepted_after():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert calls == [True] and session.mapping.onboard.scanning()
    before = sink.gait_result
    gait(frame, 'start', request_id='during')
    gait(frame, 'sport', request_id='during2')
    sink.drain(); sink.drain()
    assert calls == [True] and sink.gait_result == before   # 무시: 결과 칸도 그대로
    slam(frame, 'save')
    assert session.mapping.frames[-1][0] == 'save' and not session.mapping.onboard.scanning()
    gait(frame, 'sport', request_id='after')
    # 스캔이 끝나면 다시 걷기 관문으로 간다. 스캔 바꾸기는 몸을 잠그지 않으므로 (Codex 12/06 17:46 막음 3 · 에이전트 스스로 거는
    # 잠금 없음) 화면 바꾸기가 바로 접수된다. 옛 판: 스캔 바꾸기가 건 잠금으로 GAIT_LATCHED
    assert sink.gait_result['request_id'] == 'after' and result(sink) == ('RUNNING', 'STARTED')


def test_cancel_while_start_is_held_drops_the_start():
    """Codex 12/03 반려 1: 취소가 기다리는 start 를 지도 길로 앞당기지 않는다 (녹화 없이 취소만)."""
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    assert session.mapping.frames == []
    slam(frame, 'cancel')
    assert [op for op, *_ in session.mapping.frames] == ['cancel'] and not session.scanning()
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert not any(op == 'start' for op, *_ in session.mapping.frames)


def test_pause_and_save_while_start_is_held_go_after_confirmed_classic():
    """Codex 12/03 반려 1: pause · save 는 start 를 앞당기지 않고, Classic 확인 뒤 start 다음에 간다."""
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    slam(frame, 'pause')
    slam(frame, 'save')
    assert session.mapping.frames == [] and calls == []
    sink.drain(); sink.drain(); frame('ping')
    assert session.mapping.frames == []
    measured(0, error_code=2010); frame('ping')
    assert [op for op, *_ in session.mapping.frames] == ['start', 'pause', 'save']


def test_classic_not_seen_after_sdk_ack_refuses_scan():
    """SDK 가 0 을 돌려줘도 표본이 Sport (100) 에 머물면 SCAN_CONFIRM_S 뒤 녹화 없이 닫게 한다."""
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=100); frame('ping')
    assert calls == [True] and session.mapping.frames == []
    clock.value += 3.1
    measured(0, error_code=100); frame('ping')
    assert session.mapping.frames == [('refuse', SID, 'SCAN_GAIT_FAILED', '다시 누르기')]
    assert not session.scanning()

def test_gait_request_left_pending_refuses_scan_after_limit():
    """조선대 12/04: 몸 표본이 끊겨 Classic 바꾸기가 접수되지 않으면 start 를 붙잡지 않고 SCAN_PENDING_S 뒤 닫게 한다."""
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    assert sink.gait.pending is not None and session.mapping.frames == []
    for _ in range(31):   # 0.25 초마다 서버 ping (끊김 없는 연결), 7.75 초까지는 붙잡고 있다
        clock.value += 0.25
        sink._last_drain = clock.value   # 출력 일꾼은 돈다 (잠그지 않은 스캔 바꾸기라 멈춘 일꾼은 감시가 일감을 거둔다). 일감은 접수 전
        frame('ping')
    assert session.mapping.frames == [] and session.scanning()
    clock.value += 0.25
    sink._last_drain = clock.value
    frame('ping')
    assert sink.gait_result['status'] == 'RUNNING'   # 바꾸기는 아직 끝나지 않았다: 닫은 것은 SCAN_PENDING_S
    assert session.mapping.frames == [('refuse', SID, 'SCAN_GAIT_FAILED', '다시 누르기')]
    assert not session.scanning()


def test_onboard_scanning_spans_start_pause_until_save_or_cancel(tmp_path):
    # 실제 지도 길 (OnboardRuntime). 새 서버의 gait 칸은 지도 길이 보지 않는다 (옛 에이전트도 같은 길로 받는다).
    from test_slam_mapping import runtime, command
    for end in ('save', 'cancel'):
        rt = runtime(tmp_path / end, service_run=lambda action, name: 0)
        try:
            assert not rt.scanning()
            start = {**command(), 'gait': 'classic'}
            rt.command(start); rt.step()
            assert rt.core.session_id == start['session_id'] and rt.scanning()
            rt.command({**command('pause', start)}); rt.step()
            assert rt.scanning()
            rt.command(command(end, start)); rt.step()
            assert not rt.scanning()
        finally:
            rt.close(); rt.io.shutdown(wait=True)


def test_onboard_refused_start_closes_without_recording(tmp_path):
    # 잠금 거절: 지도 길은 세션을 FAILED · SCAN_LATCHED 로 보고만 하고 서비스 · 원본 녹화를 켜지 않는다
    from test_slam_mapping import runtime, command
    ran = []
    rt = runtime(tmp_path, service_run=lambda action, name: ran.append((action, name)) or 0)
    try:
        start = command()
        rt.command({**start, 'gait': 'classic', '_refuse': ('FAKE', '서버가 넣은 칸')})   # 서버 프레임의 _refuse 는 버린다
        rt.step()
        assert rt.core.error_code != 'FAKE'
        second = command()
        ran.clear()
        rt.command(second, refuse=('SCAN_LATCHED', '정지 잠금 · 조종 시작으로 풀기')); rt.step()
        assert rt.core.session_id == second['session_id']
        assert (rt.phase, rt.core.status, rt.core.error_code) == ('FAILED', 'FAILED', 'SCAN_LATCHED')
        assert not [a for a in ran if a[0] == 'start']
        assert rt.raw.state['session_id'] != second['session_id']
        assert not rt.scanning()
        body, _, _ = rt.report_body()
        assert (body['status'], body['phase'], body['error_code'], body['reason']) == (
            'FAILED', 'FAILED', 'SCAN_LATCHED', '정지 잠금 · 조종 시작으로 풀기')
        rt.finish_remote_report({'accepted': True, 'status': 'CANCELLED'}, second['session_id'])
        third = command()
        rt.command(third); rt.step()
        assert rt.core.session_id == third['session_id'] and rt.scanning()
    finally:
        rt.close(); rt.io.shutdown(wait=True)


import pytest


@pytest.mark.parametrize('cause,gait_code,reason', [
    ('moving', 'GAIT_MOVING', '멈춘 뒤 다시 누르기'),
    ('sdk', 'GAIT_SDK_ERROR', '다시 누르기'),
    ('timeout', 'GAIT_TIMEOUT', '다시 누르기'),
])
def test_other_classic_failures_also_do_not_start_scan(cause, gait_code, reason):
    # mai 12/01 03:26: 잠금이 아닌 거절도 스캔을 시작하지 않는다. reason 은 할 일 한 줄
    (clock, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    if cause == 'moving':
        session.core.intent = session.core.out = sink.pending = (.1, 0, 0)
    if cause in ('sdk', 'timeout'):   # 순정 SDK 3102 보냄 실패 · 3104 시간 초과 (actions.SDK_REASONS)
        normal.ClassicWalk = lambda value: calls.append(value) or (3102 if cause == 'sdk' else 3104)
    slam(frame, 'start', gait='classic')
    for _ in range(3):
        sink.drain(); frame('ping')
    if cause == 'timeout':   # 12/08: 3104 는 CONFIRM_S 동안 몸 (2010) 을 기다린 뒤 실패 (Codex 막음 1 · 6)
        from foothold_agent.go2_direct.actions import CONFIRM_S
        for _ in range(int(CONFIRM_S * 10) + 2):
            clock.value += .1
            measured(); frame('ping'); sink.drain()
    assert sink.gait_result['code'] == gait_code
    assert session.mapping.frames == [('refuse', SID, 'SCAN_GAIT_FAILED', reason)]
    assert not session.scanning()


def test_onboard_gait_failed_refusal_is_not_scanning(tmp_path):
    from test_slam_mapping import runtime, command
    rt = runtime(tmp_path, service_run=lambda action, name: 0)
    try:
        start = command()
        rt.command(start, refuse=('SCAN_GAIT_FAILED', '다시 누르기')); rt.step()
        assert (rt.core.status, rt.core.error_code) == ('FAILED', 'SCAN_GAIT_FAILED') and not rt.scanning()
        assert rt.raw.state['session_id'] != start['session_id']
    finally:
        rt.close(); rt.io.shutdown(wait=True)


# ---------- 팀장 12/04 17:54 · 스캔 시작을 누르면 바로 Classic (엎드림 · 조종 시작 전 잠금에서도) ----------

def lying_scan(r, calls):
    from test_go2_chain import record, stand_up_measured, names
    _, sink, normal, _, session, _, measured, frame = r
    record(normal, 'StandUp', 'BalanceStand')
    measured(5, body_height=.1)                 # 엎드림
    slam(frame, 'start', gait='classic')
    assert session.mapping.frames == [] and sink.gait_result['status'] == 'RUNNING'
    stand_up_measured(measured, sink)           # 일어서기 (자세 일감) 끝을 표본으로 본 뒤
    sink.drain(); sink.drain(); frame('ping')
    assert names(normal)[:2] == ['StandUp', 'BalanceStand'] and calls == [True]   # 그 뒤 ClassicWalk 한 번
    assert session.mapping.frames == []         # Classic 표본 전에는 녹화 없음
    measured(0, error_code=2010); frame('ping')
    assert session.mapping.frames == [('start', 1)]


def test_lying_scan_start_stands_up_then_switches_to_classic_then_records():
    r, calls = scan_rig()
    lying_scan(r, calls)


def test_scan_start_before_operator_unlock_still_switches_to_classic():
    """17:13 실기: 조종권은 쥐었지만 「조종 시작」 전 (연결 잠금) · 엎드림 -> GAIT_LATCHED 였다. 사람 STOP 이 아니면 바꾼다."""
    from test_go2_posture import rig as locked_rig
    r = locked_rig(0)
    _, sink, normal, _, session, _, _, _ = r
    # 팀장 12/06 04:29: 연결 잠금은 조종권이 확인되면 스스로 풀린다. 잠겨 있든 아니든 사람 STOP 이 아니면 바꾼다
    assert not session.operator_stop and not session._state()['latched']
    calls = []
    normal.ClassicWalk = lambda value: calls.append(value) or 0
    session.mapping = Mapping(calls)
    lying_scan(r, calls)


def test_human_stop_during_stand_up_prep_closes_the_scan_without_recording():
    from test_go2_chain import record, stand_up_measured
    (_, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    record(normal, 'StandUp', 'BalanceStand')
    measured(5, body_height=.1)
    slam(frame, 'start', gait='classic')
    sink.drain()
    frame('stop')                               # 앱 STOP: 이어 하기를 멈추고 스캔을 닫는다
    for _ in range(3):
        sink.drain(); frame('ping')
    assert calls == []
    assert session.mapping.frames and session.mapping.frames[-1][0] == 'refuse'
    assert not session.scanning()


def test_scan_end_restores_previous_sport_gait():
    """팀장 12/05 19:46: 스캔 시작 = Classic, 끝나면 (저장) 스캔 전 모드 (여기서는 Sport) 로 되돌린다."""
    (clock, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)   # 스캔 전 순정 Sport
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert calls == [True] and session.mapping.frames == [('start', 1)]
    frame('ping')
    assert calls == [True]   # 스캔 중에는 되돌리지 않는다
    slam(frame, 'save')
    sink.drain(); sink.drain()
    for _ in range(4):   # 앞 바꾸기 일감이 끝나기 전 (GAIT_BUSY) 이면 0.5 초 뒤 다시 묻는다
        if len(calls) > 1:
            break
        clock.value += .6
        measured(0, error_code=2010); frame('ping'); sink.drain(); sink.drain()
    assert calls == [True, False]   # ClassicWalk(False) = Sport 로 되돌림
    assert sink.gait_result['request_id'].startswith('scan-restore:') and sink.gait_result['gait'] == 'sport'
    measured(0, error_code=100); frame('ping')
    assert session.scan_restore is None
    sink.drain(); frame('ping')
    assert calls == [True, False]   # 한 번만


def test_scan_from_classic_needs_no_restore():
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=2010)
    slam(frame, 'start', gait='classic')
    assert session.scan_restore is None
    slam(frame, 'save')
    sink.drain(); sink.drain(); frame('ping')
    assert calls == []


def test_scan_restore_skips_body_command_when_app_stop_latched():
    """STOP 규칙 그대로: 사람 STOP 잠김이면 되돌리기 몸 명령을 내지 않는다."""
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    frame('stop'); sink.drain()
    slam(frame, 'save')
    sink.drain(); sink.drain(); frame('ping')
    assert calls == [True] and session.scan_restore is None


def test_scan_end_restores_previous_start_gait(tmp_path, monkeypatch, runner):
    """스캔 전 모드가 START (실행기 정책) 이면, 스캔 시작은 실행기 넘김 키로 Classic, 끝나면 START 키로 되돌린다."""
    flag, (clock, sink, normal, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    calls = []
    session.mapping = Mapping(calls)
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert sink.gait.mode() == 'start'
    slam(frame, 'start', gait='classic')
    assert session.scan_restore['gait'] == 'start'
    runner.serve(key_result='STARTED'); sink.drain()
    assert runner.keys[-1]['key'] == 'START+RIGHT' and runner.keys[-1]['action'] == 'ClassicWalk'
    flag.unlink()                            # 실행기가 순정으로 넘김
    from test_go2_actions import ACTIONS
    for name in ACTIONS:                     # 순정으로 넘긴 뒤에는 순정 SDK 를 다시 쓴다 (start_rig 의 막음을 풂)
        setattr(normal, name, lambda *a: 0)
    measured(0, error_code=2010); frame('ping')
    measured(0, error_code=2010); frame('ping')   # 넘긴 뒤에 받은 표본만 인정 (Codex 2차 1)
    assert [op for op, *_ in session.mapping.frames] == ['start']
    sent = len(runner.keys)
    slam(frame, 'save')
    for _ in range(4):
        if sink.gait_result['request_id'].startswith('scan-restore:') and sink.gait_result['status'] == 'RUNNING':
            break
        clock.value += .6
        measured(0, error_code=2010); frame('ping'); sink.drain()
    runner.serve(key_result='STARTED'); sink.drain()   # 실행기가 키를 받음
    assert len(runner.keys) == sent + 1, (sink.gait_result, session.scan_restore)
    assert (runner.keys[-1]['key'], runner.keys[-1]['action']) == ('START+UP', 'StartPolicy')   # START 로 되돌림
    assert sink.gait_result['request_id'].startswith('scan-restore:') and sink.gait_result['gait'] == 'start'


def test_start_handover_longer_than_pending_limit_starts_scan_on_one_press(tmp_path, monkeypatch, runner):
    """팀장 12/08 19:06 「스캔 한 번에」 (SCAN-LATENCY-1906): START 실행기 넘김이 SCAN_PENDING_S (8 초) 를 넘어도 넘김 마감
    (gait.DEADLINE_S) 까지 기다려 한 번 누름으로 시작한다. 넘김이 마감을 넘으면 사실대로 거절하고 START 로 되돌리는 키는 내지 않는다."""
    from foothold_agent.go2_direct.gait import DEADLINE_S
    from foothold_agent.go2_direct.server import SCAN_PENDING_S
    from test_go2_actions import ACTIONS
    for handover_s, started in ((SCAN_PENDING_S + 4., True), (DEADLINE_S + 1., False)):
        (tmp_path / str(handover_s)).mkdir()
        flag, (clock, sink, normal, _, session, _, measured, frame) = start_rig(tmp_path / str(handover_s), monkeypatch,
                                                                               runner.port, runner)
        session.mapping = Mapping([])
        sink.drain(); runner.serve(phase='policy'); sink.drain()
        t0 = clock.value
        slam(frame, 'start', gait='classic')
        runner.serve(key_result='STARTED'); sink.drain()
        sent = len(runner.keys)
        assert runner.keys[-1]['key'] == 'START+RIGHT'
        while not session.mapping.frames and clock.value - t0 < DEADLINE_S + 5:
            clock.value += .25; sink._last_drain = clock.value
            if flag.exists() and clock.value - t0 >= handover_s:
                flag.unlink()                     # 실행기가 순정으로 넘김
                for name in ACTIONS:
                    setattr(normal, name, lambda *a: 0)
            if not flag.exists():
                measured(0, error_code=2010)
            frame('ping'); sink.drain(); runner.serve(wait=False)
        if started:
            assert session.mapping.frames == [('start', 0)] and clock.value - t0 < handover_s + 1
            assert session.scan_restore['gait'] == 'start'   # 스캔이 끝나면 START 로 되돌린다 (그대로)
        else:
            assert session.mapping.frames == [('refuse', SID, 'SCAN_GAIT_FAILED', '다시 누르기')]
            assert result(sink) == ('FAILED', 'GAIT_TIMEOUT') and session.scan_restore is None
            for _ in range(8):   # 시작하지 못한 스캔은 START 로 되돌리지 않는다 (두 번째 누름을 GAIT_BUSY 로 막던 키)
                clock.value += .25; sink._last_drain = clock.value
                measured(0, error_code=2010); frame('ping'); sink.drain(); runner.serve(wait=False)
            assert len(runner.keys) == sent


def test_cancel_during_start_handover_leaves_no_restore_to_start(tmp_path, monkeypatch, runner):
    """Codex 12/08 19:25 막음 1: START 넘김 4 초에 취소, 8.5 초에 넘김 끝. 지도 길은 취소 하나만, START 로 되돌리는 키 · 되돌림
    표시 (scan_back → 「기존 보행 정책으로 변경」) 없음. 시작하지 못한 스캔은 거절과 같이 되돌리지 않는다."""
    from foothold_agent.go2_direct.gait import DEADLINE_S
    from test_go2_actions import ACTIONS
    flag, (clock, sink, normal, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    session.mapping = Mapping([])
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    t0 = clock.value
    slam(frame, 'start', gait='classic')
    assert session.scan_restore['gait'] == 'start'
    runner.serve(key_result='STARTED'); sink.drain()
    sent = len(runner.keys)
    cancelled = False
    while clock.value - t0 < DEADLINE_S + 5:
        clock.value += .25; sink._last_drain = clock.value
        if not cancelled and clock.value - t0 >= 4.:
            slam(frame, 'cancel'); cancelled = True
            assert session.scan_restore is None   # 되돌림 말 (scan_back) 은 이 순간부터 거짓
        if flag.exists() and clock.value - t0 >= 8.5:
            flag.unlink()                         # 실행기가 순정으로 넘김 (뒤늦게)
            for name in ACTIONS:
                setattr(normal, name, lambda *a: 0)
        if not flag.exists():
            measured(0, error_code=2010)
        frame('ping'); sink.drain(); runner.serve(wait=False)
    assert session.mapping.frames == [('cancel', 0)]
    assert session.scan_restore is None and len(runner.keys) == sent   # START 복귀 키 없음


def test_pending_cleared_by_output_thread_between_reads_does_not_raise():
    """Codex 12/08 19:25 막음 2: 출력 스레드가 실행기 응답으로 pending 을 지우는 사이 서버 프레임 처리가 pending 을 다시 읽으면
    None 을 인덱싱했다 (TypeError). 한 번만 읽고, 지워진 결과는 다음 틱에 본다."""
    (_, sink, _, _, session, _, measured, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    held = session.scan_start
    assert held is not None
    real = sink.gait

    class Racy:   # 첫 읽기는 기다리는 요청, 그 뒤 읽기는 지워진 값 (다른 스레드가 사이에 끼어듦)
        reads = 0

        def __getattr__(self, name):
            return getattr(real, name)

        @property
        def pending(self):
            Racy.reads += 1
            return dict(request_id=held['request_id'], route='runner', deadline=1e18) if Racy.reads == 1 else None

    sink.gait = Racy()
    try:
        session._settle_scan_start()   # 예전: 두 번째 읽기에서 TypeError
    finally:
        sink.gait = real
    assert session.scan_start is held and session.mapping.frames == []


def test_map_registered_frame_only_counts_for_the_voice_cue():
    """팀장 12/05 22:04: 서버 후처리가 끝나 지도가 앱에 등록되면 map.registered 한 장. 몸 명령 없이 받은 수만 늘린다 (음성 알림 칸)."""
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    assert session.map_registered == 0
    frame('map.registered', session_id=SID, map_version_id=FID)
    assert session.map_registered == 1 and calls == [] and sink.gait_result is None


def test_unlock_without_the_remote_leaves_no_hands_off_wait_before_scan():
    # 12/08 결함 4: 조종 시작 (풀기) 은 리모컨을 안 쓰면 손 뗌으로 친다. 예전 「no_neutral」 (GAIT_LEASE_LOST · 손 떼고 다시) 은 안 생긴다
    (_, sink, normal, _, session, _, measured, frame), calls = scan_rig()
    frame('stop'); sink.check_watchdog(); measured()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured(); sink.drain(); measured()
    assert not session.core.latch and not sink.movement_reason()
    slam(frame, 'start', gait='classic')
    for _ in range(3):
        sink.drain(); frame('ping')
    assert sink.gait_result['code'] != 'GAIT_LEASE_LOST' and calls == [True]
