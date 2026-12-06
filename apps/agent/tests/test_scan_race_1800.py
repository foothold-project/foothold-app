"""Codex 12/06 17:46 막음 재현 (VERIFY-GO2X-SCAN3-CODEX.md 1~3 · verify-go2x-scan3-codex/probe-scan-scheduling.py 를 시험으로).

1) 지도 작업자가 start 를 대기열에서 꺼낸 직후 · 새 세션을 열기 전에 scanning() 이 거짓이 되어 Sport 로 되돌아갔다.
2) 연속 스캔: 음성 단계가 scanning() 과 start_queued() 를 따로 읽는 사이 start 가 꺼내지면 앞 스캔 점으로 「시작하세요」.
3) 스캔이 걷기 모드를 바꾸고 되돌릴 때 core.stop 으로 정지 세대 · 잠금 · StopMove 를 냈다 (사람 STOP 0).
"""
from threading import Event, Thread

from foothold_agent.voice.actor import scan_phase
from foothold_agent.voice.runner import Runner
from test_scan_classic import CID2, SID2, scan_rig, slam
from test_scan_restore_1708 import rig, tick


def pause_after_queue_swap(rt):
    """rt.step 을 대기열을 꺼낸 바로 뒤 (pointlio.update 앞) 에서 멈춘다. (꺼냄 신호, 이어 가기) 를 돌려준다."""
    taken, resume, original = Event(), Event(), rt.pointlio.update

    def update(samples):
        taken.set()
        assert resume.wait(5), 'mapping step never resumed'
        return original(samples)

    rt.pointlio.update = update
    return taken, resume


def test_classic_holds_between_queue_swap_and_new_session(tmp_path):
    clock, sink, session, measured, frame, calls, rt = rig(tmp_path)
    taken, resume = pause_after_queue_swap(rt)
    worker = Thread(target=rt.step)
    try:
        measured(0, error_code=100)
        slam(frame, 'start', gait='classic')
        sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
        assert calls == [True] and [f['op'] for f in rt.commands] == ['start']
        worker.start()
        assert taken.wait(5)
        assert not rt.commands and rt.core.session_id is None   # 꺼냈지만 새 세션 전
        assert session.scanning()                               # 옛 판: 거짓
        tick(clock, measured, frame, sink, 2010, n=28)
        assert calls == [True]                                  # 옛 판: [True, False] (Sport 로 되돌림)
        resume.set(); worker.join(5)
        assert rt.core.session_id and rt.scanning() and calls == [True]
    finally:
        resume.set()
        if worker.ident is not None:
            worker.join(5)
        rt.close()


def test_voice_reads_scan_state_once_across_queue_swap(tmp_path):
    _, _, session, measured, frame, _, rt = rig(tmp_path)
    taken, resume = pause_after_queue_swap(rt)
    try:
        measured(0, error_code=2010)
        slam(frame, 'start', gait='classic')
        resume.set(); rt.step(); resume.clear(); taken.clear()
        rt.core.cells[(0, 0, 0)] = 1                            # 앞 스캔의 점 한 칸
        prior = rt.core.session_id
        rt.finish_remote_report({'status': 'SAVED'}, prior)
        rt.services.status = 'STOPPED'
        slam(frame, 'start', sid=SID2, cid=CID2, gait='classic')
        queued = scan_phase(session)
        assert queued == 'prep'
        # 음성 길이 지도 상태를 처음 읽은 직후에 지도 작업자가 대기열을 꺼낸다 (Codex 가 강제한 순서).
        # 옛 판은 scanning() 뒤 start_queued() 를 따로 읽고, 새 판은 scan_view() 한 번으로 읽는다: 어느 쪽이든 첫 읽기 뒤에 꺼냄
        first, worker = Event(), Thread(target=rt.step)

        def after_first(name):
            real = getattr(rt, name)

            def read(*a):
                value = real(*a)
                if not first.is_set():
                    first.set(); worker.start()
                    assert taken.wait(5)
                return value
            return read

        for name in ('scanning', 'scan_view'):
            if hasattr(rt, name):
                setattr(rt, name, after_first(name))
        got = scan_phase(session)
        assert first.is_set() and rt.core.session_id == prior and rt.core.cells   # 꺼냈지만 core 는 앞 스캔
        cues = [n for n, yes in Runner._scan_edges(type('P', (), {'now': lambda s: 0., 'cue_at': {}, 'scan_prep_at': 0.})(),
                                                    {'scan': got}, {'scan': queued}, True) if yes]
        assert got == 'prep' and 'scan-start' not in cues     # 옛 판: 'on' → scan-start
        resume.set(); worker.join(5)
        for name in ('scanning', 'scan_view'):
            rt.__dict__.pop(name, None)
        assert rt.core.session_id == SID2 and not rt.core.cells and scan_phase(session) == 'prep'
    finally:
        resume.set()
        rt.close()


def test_scan_gait_switch_and_restore_send_no_stop_or_latch():
    (clock, sink, normal, emergency, session, _, measured, frame), calls = scan_rig()
    measured(0, error_code=100)
    normal.calls.clear(); emergency.calls.clear()
    before = session.core.stop_gen
    slam(frame, 'start', gait='classic')
    sink.drain(); sink.drain(); measured(0, error_code=2010); frame('ping')
    assert session.scanning() and calls == [True]
    assert session.core.stop_gen == before and not session.core.latch and not session.operator_stop   # 옛 판: 세대 +1 · 잠김
    slam(frame, 'save')
    for _ in range(30):
        tick(clock, measured, frame, sink, 2010, n=1)
    assert calls == [True, False]                                    # Classic 켜고 되돌림 (스캔 전 Sport)
    assert session.core.stop_gen == before and not session.core.latch   # 옛 판: 세대 +2
    rpc = [name for name, _ in normal.calls + emergency.calls]
    assert 'StopMove' not in rpc, rpc                                # 옛 판: 시작 · 복귀마다 StopMove


def test_scan_from_lying_stands_up_without_stop_or_latch():
    """Codex 12/06 18:21 VERIFY-GO2X-SCAN4 막음 2: 엎드린 몸에서 스캔을 시작하면 일어서기 단계가 StopMove 3 번 · 정지 세대 · 잠금을 냈다.
    일어서기 (StandUp → BalanceStand) → ClassicWalk 도 잠금 · StopMove 없이 (사람 STOP · 리모컨 0)."""
    from test_go2_chain import record, stand_up_measured
    (clock, sink, normal, emergency, session, _, measured, frame), calls = scan_rig()
    record(normal, 'StandUp', 'BalanceStand')
    measured(5, body_height=.1)
    normal.calls.clear(); emergency.calls.clear()
    before = session.core.stop_gen, sink.generation
    slam(frame, 'start', gait='classic')
    assert not sink.latched                                      # 옛 판: 요청하자마자 sink 잠김 · 세대 +1
    stand_up_measured(measured, sink)
    sink.drain(); sink.drain(); frame('ping')
    measured(0, error_code=2010); frame('ping')
    assert calls == [True] and session.scanning()
    rpc = [name for name, _ in normal.calls + emergency.calls]
    assert 'StandUp' in rpc and 'BalanceStand' in rpc and 'StopMove' not in rpc, rpc   # 옛 판: StopMove 3 번
    assert (session.core.stop_gen, sink.generation) == before and not session.core.latch and not sink.latched
