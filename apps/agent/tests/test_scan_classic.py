"""스캔 시작 = Classic 먼저 (mai 12/01 03:06 결정 · SCAN-FLOW-GOALZ-1201.md A 절 1 · 2 번). 가짜 SDK · 가짜 지도 길만.

(1) 서버가 slam start 에 gait='classic' 을 실어 보내면 에이전트는 Classic 바꾸기를 먼저 내고, 그 바꾸기가 끝난 뒤에
    (성공 · 거절 · 실패 어느 쪽이든) 지도 길에 start 를 넘긴다 (녹화 · Point-LIO 는 그 뒤). 조종권은 보지 않는다.
    정지 잠김 · 움직이는 중 · 서 있지 않음 관문은 그대로 (안전 관문은 줄이지 않는다).
(2) 스캔 중 (start 를 넘긴 뒤 save · cancel 전) 화면 걸음 바꾸기 (t:'gait') 는 무시한다. 스캔이 끝나면 다시 받는다.
"""
from test_go2_gait import rig, gait, result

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

    def command(self, frame):
        self.frames.append((frame['op'], len(self.calls)))
        if frame['op'] == 'start':
            self.onboard.live = True
        elif frame['op'] in ('save', 'cancel'):
            self.onboard.live = False


def slam(frame, op, **extra):
    frame('slam', op=op, session_id=SID, floor_id=FID, source='point_lio', pipeline='point_lio+glim',
          final_source='glim', command_id=CID, requested_at='2026-12-01T03:10:00Z', revision=1, **extra)


def scan_rig():
    r = rig(0)
    _, sink, normal, _, session, _, _, _ = r
    calls = []
    normal.ClassicWalk = lambda value: calls.append(value) or 0
    session.mapping = Mapping(calls)
    return r, calls


def test_scan_start_switches_to_classic_before_mapping_start():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    # 바꾸기가 끝나기 전에는 지도 길 (녹화) 에 start 가 가지 않는다
    assert session.mapping.frames == []
    assert sink.gait_result['gait'] == 'classic' and sink.gait_result['status'] == 'RUNNING'
    sink.drain(); sink.drain()
    assert calls == [True]
    frame('ping')
    assert session.mapping.frames == [('start', 1)]   # ClassicWalk(True) 한 번 뒤에 start
    assert result(sink) == ('SUCCEEDED', 'OK')


def test_scan_start_classic_needs_no_lease():
    (_, sink, _, _, session, client, _, frame), calls = scan_rig()
    gait(frame, 'classic', request_id='hand', lease_id='other-lease')
    assert result(sink) == ('REJECTED', 'GAIT_LEASE_LOST')   # 화면 바꾸기는 여전히 조종권이 있어야 한다
    # 조종권 없음 (잠금은 풀린 채). 스캔 시작 프레임에는 lease_id 가 없다.
    session.lease_confirmed, session.lease_id, session.holder_type = False, None, None
    assert not sink.posture_authorized('fake-lease')
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain()
    client._emit(session.tick())
    assert calls == [True]
    assert session.mapping.frames == [('start', 1)]


def test_scan_start_keeps_latch_gate_and_still_starts_scan():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    frame('stop')
    sink.drain()
    slam(frame, 'start', gait='classic')
    sink.drain(); frame('ping')
    assert calls == []
    assert result(sink) == ('REJECTED', 'GAIT_LATCHED')
    assert session.mapping.frames == [('start', 0)]   # 바꾸지 못해도 스캔은 시작한다


def test_scan_start_without_gait_field_is_forwarded_as_before():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start')   # 옛 서버: gait 칸 없음
    assert session.mapping.frames == [('start', 0)]
    sink.drain(); sink.drain()
    assert calls == [] and sink.gait_result is None


def test_gait_change_is_ignored_while_scanning_and_accepted_after():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); frame('ping')
    assert calls == [True] and session.mapping.onboard.scanning()
    before = sink.gait_result
    gait(frame, 'start', request_id='during')
    gait(frame, 'sport', request_id='during2')
    sink.drain(); sink.drain()
    assert calls == [True] and sink.gait_result == before   # 무시: 결과 칸도 그대로
    slam(frame, 'save')
    assert session.mapping.frames[-1][0] == 'save' and not session.mapping.onboard.scanning()
    gait(frame, 'sport', request_id='after')
    # 스캔이 끝나면 다시 걷기 관문으로 간다. 순정 바꾸기가 몸을 정지로 묶어 둔 채라 (화면 바꾸기와 같음) 여기서는 잠금 거절
    assert sink.gait_result['request_id'] == 'after' and result(sink) == ('REJECTED', 'GAIT_LATCHED')


def test_save_or_cancel_while_start_is_held_goes_after_the_start():
    (_, sink, _, _, session, _, _, frame), calls = scan_rig()
    slam(frame, 'start', gait='classic')
    assert session.mapping.frames == []
    slam(frame, 'cancel')
    assert [op for op, _ in session.mapping.frames] == ['start', 'cancel']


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
