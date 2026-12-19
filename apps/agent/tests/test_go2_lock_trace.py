"""Local clocks, fake DDS messages and offline output only."""
import threading
from types import SimpleNamespace as NS

import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.setup.identity import MacIdentity
from foothold_agent.setup.runtime import Gate, GatedSession, Inputs
from test_go2_direct import Clock, FakeSport, command
from test_go2_feedback import low, sport
from test_setup_pairing import NIC_VALUE, OfflineSink, SERIAL


def rig(monkeypatch, *, zero=False):
    clock = Clock()
    monkeypatch.setattr('foothold_agent.setup.runtime.time', NS(monotonic=clock))
    inputs = Inputs()
    inputs.feedback = Feedback('0-0' if zero else SERIAL, now=clock)
    inputs.lowstate(low(sn=(0, 0) if zero else (1234, 5678)))
    inputs.sportmodestate(sport())
    serial = SERIAL
    if zero:
        mac = '02:00:00:00:00:11'
        identity = inputs.mac_identity = MacIdentity(NIC_VALUE.name, mac, inputs,
                                                      now=clock, query=lambda _: (mac, []))
        identity.check()
        serial = identity.serial
    gate = Gate(NIC_VALUE, serial, inputs, ready=True, nic_matches=lambda: True,
                now=clock, wall=clock)
    session = GatedSession(inputs.feedback, gate)
    session.core.lock_log.now = clock
    session.connected = True
    gate.approve(clock() + 60)
    gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                  sink_factory=lambda *args, **kw: OfflineSink(*args, now=clock, **kw))
    assert gate.active
    return clock, inputs, gate, session


def source_lock(sink, clock):
    """12/06 08:10 출처 바뀜 (select_source) 은 잠그지 않음 (0 · 손 뗌, stop 기록만): 잠금 기록의 근거 줄은 여전히
    잠그는 출처 위반 (output_source_invalid) 으로 본다. 출력 길은 살아 있게 두어 출력 멈춤이 먼저 끼지 않게 한다."""
    sink._last_apply = sink._last_drain = clock()
    with pytest.raises(ValueError):
        sink.apply(command(), source='server' if sink.source == 'phone' else 'phone')


def fields(caplog, cause, kind='lock'):
    messages = [r.getMessage() for r in caplog.records]
    line, = [line for line in messages if line.startswith(f'GO2_LOCK kind={kind} cause={cause} ')]
    return dict(token.split('=', 1) for token in line.split()[1:])


@pytest.mark.parametrize('zero,branch', [(False, 'serial_stale'), (True, 'body_check_stale')])
def test_identity_revoke_records_failed_branch_and_clocks(monkeypatch, caplog, zero, branch):
    clock, inputs, gate, session = rig(monkeypatch, zero=zero)
    clock.value += .25
    if zero:
        # 기체 확인 .25 s 늦음은 다른 기체 증거 없이 1.0 s 유예 안 (BODY_GRACE_S · 조정 12/08 16:39): 거두지 않는다
        inputs.lowstate(low(2, sn=(0, 0)))
        assert gate.allowed()
        clock.value += .8
        inputs.lowstate(low(3, sn=(0, 0)))
    age = 1050 if zero else 250
    inputs.sportmodestate(sport())  # replay or stale low, never adopted
    assert not gate.allowed() and session.core.latch
    row = fields(caplog, 'identity_unavailable')
    assert row['identity_branch'] == branch
    assert float(row['serial_refresh_ms']) == (0 if zero else 250)
    assert float(row['body_refresh_ms']) == (age if zero else -1)
    assert float(row['sport_rx_ms']) == 0 and float(row['sport_accepted_ms']) == age
    assert {'cpu_pct', 'cpu_window_ms', 'load1'} <= set(row['detail_missing'].split(','))
    assert float(row['host_sample_age_ms']) == -1
    assert SERIAL not in caplog.text and NIC_VALUE.mac not in caplog.text


def test_feedback_lock_retains_failed_decision_even_if_next_sample_is_ready(monkeypatch, caplog):
    clock, inputs, gate, session = rig(monkeypatch)
    hub = NS(on_robot_state=lambda _: None)
    feedback = inputs.feedback
    assert feedback.consume(hub)
    clock.value += .25
    inputs.lowstate(low(2))
    inputs.sportmodestate(sport())  # reject duplicate, adopted sample passes 200 ms
    assert not feedback.consume(hub)
    session.feedback_lost()
    row = fields(caplog, 'feedback_lost')
    assert row['feedback_failed'] == 'sport_stale'
    assert float(row['low_accepted_ms']) == float(row['sport_rx_ms']) == 0
    assert float(row['sport_accepted_ms']) == 250
    clock.value += 1
    tilted = low(3)
    tilted.imu_state.rpy[0] = 1.2
    inputs.lowstate(tilted)
    inputs.sportmodestate(sport(3, mode=8, error_code=1002, progress=1, body_height=.1))
    assert not feedback.consume(hub)
    inputs.lowstate(low(4))
    inputs.sportmodestate(sport(4))
    caplog.clear()
    session.feedback_lost()
    row = fields(caplog, 'feedback_lost')
    # 1002 는 걷기 판정의 상태값 실패가 아니다 (팀장 12/04 13:08 · 막대 · 키만 리모컨)
    assert set(row['feedback_failed'].split(',')) == {'mode', 'progress', 'height', 'tilt'}
    assert row['feedback_latest'] == 'none'


def test_output_lock_shows_rejected_packet_age(monkeypatch, caplog):
    clock, inputs, gate, _ = rig(monkeypatch)
    sink = gate.active.sink
    assert sink.confirm_stopped(generation=sink.generation, sequence=1,
                                received_at=clock(), stationary=True)
    sink.apply(command('unlock'), source='server')
    sink.apply(command(), source='server', input_received_at=clock())
    sink.apply(command(velocity=(1.5, 0., 0.)), source='server', input_received_at=clock()-.5)
    # 입력 끊김은 잠그지 않는다 (팀장 11/30 23:29): stop 줄 하나 (stop 줄에는 진단 칸이 없다) · lock 줄 없음.
    # 거절한 묶음의 원래 시각은 다음 lock 진단이 쓸 증거로 그대로 남는다.
    fields(caplog, 'output_input_stale', kind='stop')
    assert sink.lock_evidence['output_input'] == clock()-.5 and sink.lock_evidence['watchdog_input'] is None
    assert not any(r.getMessage().startswith('GO2_LOCK kind=lock cause=output_input_stale ') for r in caplog.records)
    assert not sink.latched and sink.pending == (0., 0., 0.)


def test_interval_window_includes_rejects_and_cross_window_gap(monkeypatch, caplog):
    clock, inputs, _, _ = rig(monkeypatch)
    caplog.clear()
    start = clock()
    clock.value += .0625
    inputs.sportmodestate(sport())  # repeated stamp
    clock.value = start + .125
    inputs.lowstate(low())  # repeated tick
    clock.value = start + .375
    inputs.lowstate(low(2))
    inputs.sportmodestate(sport(2))
    inputs.report_intervals(clock())
    assert not caplog.records
    clock.value = start + 30
    inputs.report_intervals(clock())
    inputs.report_intervals(clock())
    line, = [r.getMessage() for r in caplog.records]
    assert 'low_n=2 low_p50_ms=125 low_p95_ms=250 low_max_ms=250.00 low_over_200ms=1' in line
    assert 'sport_n=2 sport_p50_ms=62 sport_p95_ms=312 sport_max_ms=312.50 sport_over_200ms=1' in line
    assert 'drops=2 drop_reasons=low_tick_replay:1,sport_stamp_replay:1' in line
    caplog.clear()
    inputs.lowstate(low(3))
    inputs.report_intervals(clock()+30)
    line, = [r.getMessage() for r in caplog.records]
    assert 'low_n=1' in line and 'low_max_ms=29625.00 low_over_200ms=1' in line
    assert 'sport_n=0 sport_p50_ms=-1' in line and 'drops=0 drop_reasons=none' in line


def test_interval_overflow_preserves_tail_and_next_window():
    from foothold_agent.go2_readonly.sdk import ReceiptIntervals

    receipts = ReceiptIntervals()
    receipts.CAPACITY = 2
    for stamp in (1., 1.125, 1.5, 2.):
        receipts.record(stamp)
    assert receipts.summary('low') == (
        'low_n=3 low_p50_ms=375 low_p95_ms=500 low_max_ms=500.00 low_over_200ms=2')
    receipts.record(2.25)
    assert receipts.summary('low') == (
        'low_n=1 low_p50_ms=250 low_p95_ms=250 low_max_ms=250.00 low_over_200ms=1')


def test_stalled_host_sampler_does_not_block_or_strip_later_locks(monkeypatch, caplog):
    clock, inputs, gate, _ = rig(monkeypatch)
    sink = gate.active.sink
    entered, release, done = threading.Event(), threading.Event(), threading.Event()
    clock.value += 1
    monkeypatch.setattr('foothold_agent.setup.runtime.os.getloadavg', lambda: (3., 0., 0.))
    inputs.sample_host()
    first = clock()

    def unavailable():
        entered.set()
        release.wait(5)
        raise OSError('private sampler failure')

    sample_host = inputs.sample_host
    def collect():
        try:
            sample_host()
        finally:
            done.set()

    monkeypatch.setattr(inputs, 'sample_host', collect)
    monkeypatch.setattr('foothold_agent.setup.runtime.os.getloadavg', unavailable)
    clock.value += 1
    inputs.report_intervals(clock())
    try:
        assert entered.wait(2)
        for source in ('phone', 'server', 'phone'):
            caplog.clear()
            clock.value += 1
            sink.select_source(source)
            source_lock(sink, clock)   # 12/06 08:10 출처 바뀜은 잠그지 않음: 잠금 기록은 출처 위반으로
            assert sink.latched and sink.source == source
            row = fields(caplog, 'output_source_invalid')
            assert float(row['low_rx_ms']) == float(row['sport_accepted_ms']) == (clock() - first + 1) * 1000
            assert float(row['cpu_pct']) >= 0 and float(row['cpu_window_ms']) == 1000
            assert float(row['load1']) == 3 and float(row['host_sample_age_ms']) == (clock() - first) * 1000
            assert not done.is_set()
    finally:
        release.set()
        assert done.wait(2)
    caplog.clear()
    clock.value += 1
    sink.select_source('server')
    source_lock(sink, clock)
    row = fields(caplog, 'output_source_invalid')
    assert 'load1' in row['detail_missing'].split(',') and float(row['load1']) == -1
    assert float(row['cpu_pct']) >= 0 and float(row['low_rx_ms']) > 0
    assert 'private sampler failure' not in caplog.text


def test_failed_readiness_detail_preserves_clocks_and_latch(monkeypatch, caplog):
    clock, _, gate, _ = rig(monkeypatch)
    def faulty(*_):
        raise ValueError('private detail failure')
    monkeypatch.setattr(Feedback, 'journal_readiness', faulty)
    caplog.clear()
    clock.value += 1
    sink = gate.active.sink
    sink.select_source('phone')
    assert not sink.latched   # 12/06 08:10 출처 바뀜은 잠그지 않음
    source_lock(sink, clock)
    row = fields(caplog, 'output_source_invalid')
    assert 'feedback_latest' in row['detail_missing'].split(',')
    assert float(row['sport_rx_ms']) == 1000
    assert sink.latched and sink.source == 'phone'
    assert 'private detail failure' not in caplog.text


def test_sink_formats_snapshot_after_releasing_its_lock(monkeypatch, caplog):
    clock, inputs, gate, _ = rig(monkeypatch)
    sink = gate.active.sink
    clock.value += 1
    sink.select_source('phone')   # 12/06 08:10 출처 바뀜은 잠그지 않음: 잠금 기록은 출처 위반으로 본다
    inputs.lock_evidence['watchdog_input'] = clock() - .125
    entered, resume = threading.Event(), threading.Event()
    evidence_type = type(inputs.lock_evidence)
    suffix = evidence_type.suffix

    def blocked(snapshot, stamp, cause):
        entered.set()
        resume.wait(5)
        return suffix(snapshot, stamp, cause)

    monkeypatch.setattr(evidence_type, 'suffix', blocked)
    caplog.clear()
    thread = threading.Thread(target=source_lock, args=(sink, clock))
    thread.start()
    try:
        assert entered.wait(2)
        assert sink._lock.acquire(blocking=False)
        try:
            assert sink.latched and sink.source == 'phone'
            assert inputs.lock_evidence['watchdog_input'] is None
        finally:
            sink._lock.release()
    finally:
        resume.set()
        thread.join(2)
    assert not thread.is_alive()
    assert float(fields(caplog, 'output_source_invalid')['watchdog_input_ms']) == 125
