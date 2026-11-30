"""같은 조종권자 재연결 (mai 11/30 23:57 · 12/01 01:36 5 초 창 없앰 · 팀장 23:29 규칙): 같은 기체 재검사 · 같은 lease ·
끊기기 전 잠금 없음일 때만 잠그지 않고 이어 간다. 하나라도 어긋나면 지금처럼 잠긴 채. 가짜 SDK · 시계만."""
from types import SimpleNamespace as NS

import pytest

import foothold_agent.setup.runtime as runtime
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.client import Client, Settings
from foothold_agent.setup.runtime import Gate, GatedSession, Inputs
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low, sport
from test_go2_input_gap import server_moving
from test_setup_pairing import NIC_VALUE, OfflineSink, SERIAL


def settle(now, sink, measured, steps=8):
    for _ in range(steps):
        now.value += .05
        measured()
        sink.drain()
        sink.check_watchdog()


def moves_after_neutral(frame, now, sink, seq):
    # 세션 Core 의 input_deadman 처럼 이어 갈 때도 손 뗌 (0) 한 번 뒤 움직인다 (가정 · 기존 관문 유지)
    frame('cmd', seq=seq, lease_id='fake-lease', axes=[0., 0., 0.])
    frame('cmd', seq=seq+1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    return sink.client.calls[-1]


@pytest.mark.parametrize('drop', ['disconnect', 'transport_closed'])
def test_same_holder_reconnect_resumes_without_latch(drop):
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    if drop == 'disconnect':
        client._emit(session.disconnect())
    else:
        client._emit(session.transport_closed(1006, retry=True))
    # 다시 붙는 동안은 0 으로 서 있다
    assert sink.latched and session.core.latch and sink.pending == ZERO
    now.value += 1.
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch and not session.operator_stop
    assert session.unlock_refused is None
    call = moves_after_neutral(frame, now, sink, 10)
    assert call[0] == 'Move' and call[1][0] > 0


def _reconnect_and_check_still_latched(now, sink, session, client, measured, frame, *, gap=1., lease='fake-lease'):
    now.value += gap
    client._emit(session.connect())
    frame('lease', lease_id=lease, holder_type='USER')
    settle(now, sink, measured, steps=40)   # 2 s: 시도할 시간을 충분히 준다
    assert sink.latched and session.core.latch
    assert moves_after_neutral(frame, now, sink, 10)[1] in ((), ZERO)


def test_reconnect_after_five_seconds_resumes():
    # mai 12/01 01:36: 끊긴 시간과 관계없이 같은 조종권이면 이어 간다 (옛 5 초 창 시험을 뒤집음)
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    now.value += 5.1
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch
    call = moves_after_neutral(frame, now, sink, 10)
    assert call[0] == 'Move' and call[1][0] > 0


def test_reconnect_with_other_lease_stays_latched():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    _reconnect_and_check_still_latched(now, sink, session, client, measured, frame, lease='other-lease')


def test_app_stop_before_drop_stays_latched_after_reconnect():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    frame('stop', cause='user_stop')
    settle(now, sink, measured, steps=2)
    client._emit(session.disconnect())
    _reconnect_and_check_still_latched(now, sink, session, client, measured, frame)
    assert session.operator_stop


def test_app_stop_during_reconnect_window_stays_latched():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    now.value += .5
    client._emit(session.connect())
    frame('stop', cause='user_stop')   # 다시 붙은 뒤 이어 가기 전에 온 앱 STOP
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured, steps=40)
    assert sink.latched and session.core.latch and session.operator_stop


def test_input_gap_then_drop_still_counts_as_unlatched():
    # 입력 끊김 (23:29) 으로 선 로봇은 잠기지 않았으므로 같은 조종권자 재연결이면 이어 간다
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    settle(now, sink, measured, steps=8)   # 웹 입력 없음 0.4 s
    assert not sink.latched and sink.pending == ZERO
    client._emit(session.disconnect())
    now.value += .5
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch


class GatedRig:
    """setup 의 Gate (승인 · NIC · serial) 를 지나는 실제 순서: link_lost → 승인 철회 · 출력 닫힘 → 재연결 →
    새 승인 (approval_replaced) → 새 출력 (잠긴 채) → 같은 lease."""
    def __init__(self, monkeypatch):
        self.clock = clock = Clock()
        monkeypatch.setattr(runtime, 'time', NS(monotonic=clock, time=clock))
        self.inputs = Inputs()
        self.inputs.feedback = Feedback(SERIAL, now=clock)
        self.sn = (1234, 5678)
        self.gate = Gate(NIC_VALUE, SERIAL, self.inputs, ready=True, nic_matches=lambda: True,
                         now=clock, wall=clock)
        self.session = session = GatedSession(self.inputs.feedback, self.gate)
        session.now = session.core.now = session.core.lock_log.now = clock
        self.client = Client(session, self.gate, Settings('ws://127.0.0.1/ws', 'fake-token'))
        self.seq = 0
        self.up()
        sink = self.gate.active.sink
        sink.check_watchdog()
        sink.drain()
        self.feed()
        self.frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
        self.run(3)
        self.cmd(0.)
        self.cmd(1.5)
        clock.value += .05
        self.gate.active.sink.drain()
        assert self.gate.active.sink.client.calls[-1][1][0] > 0

    def feed(self):
        self.seq += 1
        self.inputs.lowstate(low(self.seq, sn=self.sn))
        self.inputs.sportmodestate(sport(self.seq))
        self.gate.allowed()
        if self.gate.active is not None:   # runtime 루프처럼 출력이 있을 때만 consume
            self.inputs.feedback.consume(self.client)

    def frame(self, t, **values):
        self.client._emit(self.session.receive({'t': t, **values}))

    def cmd(self, vx):
        self.cmd_seq = getattr(self, 'cmd_seq', 0) + 1
        self.frame('cmd', lease_id='fake-lease', seq=self.cmd_seq, axes=[vx, 0., 0.])

    def up(self, lease='fake-lease', *, before_lease=None):
        self.client._emit(self.session.connect())
        self.feed()
        self.frame('field_approval', expires_at=self.clock()+600)
        self.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                           sink_factory=lambda *a, **kw: OfflineSink(*a, now=self.clock, **kw))
        self.feed()
        if before_lease is not None:
            before_lease()
        self.frame('lease', lease_id=lease, holder_type='USER')
        self.feed()

    def run(self, steps):
        for _ in range(steps):
            self.clock.value += .05
            self.feed()
            self.client._emit(self.session.tick())
            if self.gate.active is not None:
                self.gate.active.sink.drain()
                self.gate.active.sink.check_watchdog()

    def link_lost(self):
        for _ in range(70):   # 서버 프레임 없이 3.5 s: LINK_TIMEOUT (3 s) 넘김
            self.clock.value += .05
            self.feed()
            self.client._emit(self.session.tick())
            if self.gate.active is not None:   # 실제로는 출력 작업자가 계속 돈다
                self.gate.active.sink.drain()
                self.gate.active.sink.check_watchdog()
            self.gate.allowed()
        assert self.gate.active is None and self.session.core.latch

    def resumed(self):
        sink = self.gate.active.sink
        if sink.latched or self.session.core.latch:
            return False
        self.cmd(0.)
        self.cmd(1.5)
        self.clock.value += .05
        sink.drain()
        return sink.client.calls[-1][0] == 'Move' and sink.client.calls[-1][1][0] > 0


@pytest.mark.parametrize('drop', ['disconnect', 'link_lost'])
def test_gated_same_holder_reconnect_resumes(monkeypatch, drop):
    rig = GatedRig(monkeypatch)
    old = rig.gate.active
    if drop == 'disconnect':
        rig.client._emit(rig.session.disconnect())
    else:
        rig.link_lost()
    assert rig.gate.active is None and rig.session.core.latch
    rig.clock.value += .5
    rig.up()
    assert rig.gate.active is not old and rig.gate.active is not None
    rig.run(10)
    assert rig.resumed()


def test_gated_reconnect_with_other_serial_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.client._emit(rig.session.disconnect())
    rig.sn = (9999, 9999)   # 다른 기체: 승인 재검사 (serial) 실패
    rig.clock.value += .5
    rig.up()
    rig.run(10)
    rig.sn = (1234, 5678)   # 5 초 안에 원래 기체가 돌아와도 이어 가지 않는다 (다른 잠금 원인이 낌)
    rig.frame('field_approval', expires_at=rig.clock()+601)
    rig.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                      sink_factory=lambda *a, **kw: OfflineSink(*a, now=rig.clock, **kw))
    rig.run(20)
    assert rig.session.core.latch
    assert rig.gate.active is None or rig.gate.active.sink.latched


def test_gated_reconnect_after_five_seconds_resumes(monkeypatch):
    # mai 12/01 01:36: 5 초 창 없음 (옛 시험을 뒤집음)
    rig = GatedRig(monkeypatch)
    rig.link_lost()   # 마지막 서버 프레임부터 3.5 s
    rig.clock.value += 2.   # 5 s 넘겨 다시 붙음
    rig.up()
    rig.run(20)
    assert rig.resumed()


def test_gated_reconnect_with_other_lease_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.client._emit(rig.session.disconnect())
    rig.clock.value += .5
    rig.up(lease='other-lease')
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch


def test_gated_app_stop_before_drop_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.frame('stop', cause='user_stop')
    rig.run(2)
    rig.client._emit(rig.session.disconnect())
    rig.clock.value += .5
    rig.up()
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch and rig.session.operator_stop


def test_gated_sdk_stall_on_same_output_still_latches(monkeypatch):
    # 같은 sink 의 순번이 오른 것 (SDK 멈춤) 은 지금처럼 잠그고, 재연결 이어 가기 후보도 지운다
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    rig.clock.value += .31
    sink._last_drain = rig.clock()   # drain 은 멀쩡, apply 만 멈춤 → output_apply_stalled
    sink.check_watchdog()
    rig.client._emit(rig.session.tick())
    assert sink.latched and rig.session.core.latch
    rig.client._emit(rig.session.disconnect())
    rig.clock.value += .5
    rig.up()
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch


def test_reconnect_unlock_goes_through_identity_gate_like_server_unlock():
    # 신원 관문 (MAC · serial 재검사, ResumeGate) 이 있으면 내부 풀기도 그 관문을 거친다
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    requested = []
    session.identity_gate = NS(request=lambda f, s: requested.append(dict(f)))
    client._emit(session.disconnect())
    now.value += .5
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert requested and sink.latched and session.core.latch   # 관문 통과 전에는 풀리지 않음
    request = requested[-1]
    assert request['lease_id'] == 'fake-lease' and request['stop_gen'] == session.core.stop_gen
    client._emit(session.unlock_verified(request))   # 관문 통과 (poll 과 같은 길)
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch


def test_server_frame_cannot_claim_local_reconnect_marker():
    # 서버가 보낸 unlock 에 내부 표지가 붙어 와도 지워져, 신원 관문 뒤에도 보통 서버 unlock (거절 사유 보고) 이다
    from foothold_agent.link.session import LOCAL_RECONNECT
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    requested = []
    session.identity_gate = NS(request=lambda f, s: requested.append(dict(f)))
    frame('stop', cause='user_stop')
    settle(now, sink, measured, steps=2)
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen+5, **{LOCAL_RECONNECT: True})
    assert requested and LOCAL_RECONNECT not in requested[-1]
    client._emit(session.unlock_verified(requested[-1]))
    assert session.unlock_refused is not None and session.unlock_refused['reason'] == 'GENERATION_MISMATCH'
    assert sink.latched and session.core.latch and session.operator_stop


# 끊긴 뒤 5 초 안에 앱 STOP 이 아닌 잠금 (넘어짐 · 기울기 · 상태 끊김 = feedback_lost, SDK 멈춤) 이 끼면
# 같은 조종권자 · 같은 lease 로 다시 붙어도 잠긴 채다 (검토 C2). Core.reconnect_watch 를 지우는 줄이 없으면 실패한다.
def test_feedback_lost_inside_window_stays_latched():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    now.value += .5
    client._emit(session.connect())
    client._emit(session.feedback_lost())   # 넘어짐 · 기울기 · 상태 끊김 (feedback.healthy() 거짓) 과 같은 길
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured, steps=40)   # 새 실측은 다시 신선하게 들어온다
    assert sink.latched and session.core.latch
    assert moves_after_neutral(frame, now, sink, 10)[1] in ((), ZERO)


def test_feedback_lost_before_reconnect_stays_latched():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    client._emit(session.feedback_lost())   # 끊긴 사이 상태 이상
    _reconnect_and_check_still_latched(now, sink, session, client, measured, frame, gap=.5)


def test_gated_feedback_lost_inside_window_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.link_lost()
    rig.clock.value += .5
    rig.up(before_lease=lambda: rig.client._emit(rig.session.feedback_lost()))
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch


def test_gated_sdk_stall_on_new_output_inside_window_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.client._emit(rig.session.disconnect())
    rig.clock.value += .5
    def stall():
        rig.client._emit(rig.session.tick())   # 세션이 새 출력을 한 번 본 뒤
        sink = rig.gate.active.sink
        # 조종권이 오기 전 (조용히) 이라 watchdog 이 안 돈다. SDK 멈춤 · 출력 고장이 하는 일 (_stall · _fail 의
        # 순번 올림) 만 같은 sink 에 그대로 한다.
        with sink._lock:
            sink._stall_sequence += 1
        rig.client._emit(rig.session.tick())
        assert rig.session._output_stall_locked
    rig.up(before_lease=stall)
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch
