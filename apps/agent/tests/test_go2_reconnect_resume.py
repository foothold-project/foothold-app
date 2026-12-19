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
    refused = session.unlock_refused   # 12/06 08:10 켜짐은 잠그지 않아 rig 의 「조종 시작」 은 NOT_LATCHED 로 남음
    if drop == 'disconnect':
        client._emit(session.disconnect())
    else:
        client._emit(session.transport_closed(1006, retry=True))
    # 다시 붙는 동안은 0 으로 서 있다. 소켓 끊김의 sink 하강은 sink 를 잠그지 않는다 (mai 12/01 03:51 C ·
    # 세션 Core 안쪽 잠금은 그대로, 화면에는 알리지 않음)
    # LINK-CHAIN L3: 같은 조종권자 후보의 소켓 끊김은 Core 도 sink 도 잠그지 않고 0 으로 선다 (손 뗌만 요구)
    assert not session.core.latch and not sink.latched and sink.pending == ZERO
    settle(now, sink, measured, steps=round(1./.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch and not session.operator_stop
    assert session.unlock_refused == refused   # 다시 붙음이 새 풀기 거절을 만들지 않음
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
    settle(now, sink, measured, steps=round(5.1/.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch
    call = moves_after_neutral(frame, now, sink, 10)
    assert call[0] == 'Move' and call[1][0] > 0


def _reconnect_and_check_released(now, sink, session, client, measured, frame, *, gap=1., lease='fake-lease',
                                   moves=True):
    # 팀장 12/04 02:42: 사람 STOP · 리모컨이 아닌 멈춤은 원인이 풀리면 사람 손 없이 풀리고 잠금으로 알리지 않는다.
    # 같은 조종권이면 손 뗌 한 번 뒤 움직이고, 조종권자가 바뀌었으면 풀린 뒤에도 0 에 머문다.
    now.value += gap
    client._emit(session.connect())
    frame('lease', lease_id=lease, holder_type='USER')
    seen = []
    for _ in range(40):
        settle(now, sink, measured, steps=1)
        seen.append(session._state()['latched'])
    assert seen == [False] * len(seen), seen
    assert not sink.latched and not session.core.latch and not session.operator_stop
    call = moves_after_neutral(frame, now, sink, 10)
    if moves:
        assert call[0] == 'Move' and call[1][0] > 0, call
    else:
        assert call[1] in ((), ZERO), call


def test_reconnect_with_other_lease_releases_but_stays_at_zero():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    _reconnect_and_check_released(now, sink, session, client, measured, frame, lease='other-lease', moves=False)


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
    settle(now, sink, measured, steps=round(.5/.05))   # 끊긴 동안도 출력 작업자는 돈다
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
    settle(now, sink, measured, steps=round(.5/.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    assert not sink.latched and not session.core.latch



# reviewer 12/01 02:33 C1: 같은 조종권 재연결을 기다리는 안쪽 잠금 중에 lease null 이 빼앗김이 아닌 사유로 오면
# (연결 쪽 · 넘김 · 늦음 · 화면 닫힘) 0 · 서기로 바뀌고, 다음 lease (같든 다르든) 에서 손 뗌 뒤 막대가 먹는다.
# 그동안 서버 · 화면에 잠금 (latched=true) 이 한 번도 가지 않는다. 빼앗김이면 지금처럼 잠금으로 알린다.

def reported(session):
    return session._state()['latched']


def _drop_reconnect_then_null(cause):
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    assert not session.core.latch and reported(session) is False   # L3 · L4: 잠금 없음 · 알림 없음
    settle(now, sink, measured, steps=round(1./.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    assert reported(session) is False
    frame('lease', lease_id=None, holder_type=None, cause=cause)
    frame('stop', by_user_id=None, stop_ref=1, cause=cause)
    return now, sink, normal, emergency, session, client, measured, frame


@pytest.mark.parametrize('lease', ['fake-lease', 'lease-b'])
@pytest.mark.parametrize('cause', ['lease_release', 'screen_policy_stale', 'screen_auth_revoked'])
def test_waiting_reconnect_lease_null_not_taken_stands_and_next_lease_drives(cause, lease):
    now, sink, normal, emergency, session, client, measured, frame = _drop_reconnect_then_null(cause)
    seen = [reported(session)]
    for _ in range(4):
        settle(now, sink, measured, steps=1)
        seen.append(reported(session))
    frame('lease', lease_id=lease, holder_type='USER')
    for _ in range(8):
        settle(now, sink, measured, steps=1)
        seen.append(reported(session))
    assert seen == [False] * len(seen), (cause, lease, seen)
    assert not sink.latched and not session.core.latch and not session.operator_stop
    frame('cmd', seq=10, lease_id=lease, axes=[0., 0., 0.])
    frame('cmd', seq=11, lease_id=lease, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    call = sink.client.calls[-1]
    assert call[0] == 'Move' and call[1][0] > 0, call


@pytest.mark.parametrize('lease', ['fake-lease', 'lease-b'])
@pytest.mark.parametrize('cause', ['agent_disconnected', 'agent_silent', 'agent_connected'])
def test_waiting_reconnect_link_cause_lease_null_ends_resume_and_stands(cause, lease):
    # LINK-CHAIN 서버 단위 (mai 12/01 19:11): 연결 쪽 원인의 lease null 은 조종권이 비었다는 뜻이라 같은 조종권 이어 가기는
    # 끝난다. 팀장 12/04 02:42 뒤로는 잠금으로 알리지 않고 0 으로 서 있다가, 새 lease 가 오면 사람 손 없이 풀리고
    # 그 조종권의 손 뗌 한 번 뒤에만 움직인다 (옛 lease 의 막대는 먹지 않는다).
    now, sink, normal, emergency, session, client, measured, frame = _drop_reconnect_then_null(cause)
    assert reported(session) is False and session._reconnect_resume is None
    frame('lease', lease_id=lease, holder_type='USER')
    seen = []
    for _ in range(40):
        settle(now, sink, measured, steps=1)
        seen.append(reported(session))
    assert seen == [False] * len(seen), seen
    assert not session.core.latch and not session.operator_stop
    frame('cmd', seq=10, lease_id=lease, axes=[1.5, 0., 0.])   # 손 뗌 없이 온 막대는 먹지 않는다
    now.value += .05
    sink.drain()
    assert sink.client.calls[-1][1] in ((), ZERO)
    frame('cmd', seq=11, lease_id=lease, axes=[0., 0., 0.])
    frame('cmd', seq=12, lease_id=lease, axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    call = sink.client.calls[-1]
    assert call[0] == 'Move' and call[1][0] > 0, call


@pytest.mark.parametrize('cause', ['robot_changed', 'access_revoked'])
def test_waiting_reconnect_lease_taken_away_stands_unreported(cause):
    # 팀장 12/04 02:42: 빼앗김 (로봇 바뀜 · 권한 회수) 도 사람 STOP 이 아니라 잠금으로 알리지 않는다. 조종권이 없는 동안은
    # 0 이고, 서버가 다시 조종권을 주면 손 뗌 한 번 뒤 움직인다 (권한 회수 자체는 서버가 lease 를 주지 않아 막는다).
    now, sink, normal, emergency, session, client, measured, frame = _drop_reconnect_then_null(cause)
    assert reported(session) is False
    frame('cmd', seq=5, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert sink.client.calls[-1][1] in ((), ZERO)
    _reconnect_and_check_released(now, sink, session, client, measured, frame, gap=0.)


def test_reconnect_same_lease_other_holder_stands_unreported():
    # reviewer J5: 이어 가기는 「같은 lease 이고 같은 holder」 다. lease 가 같아도 holder 가 다르면 (USER → RUN)
    # 잠금으로 알린다. link.session 공통 길 (Go2 직접 조종은 RUN holder 를 받지 않고 닫는다).
    from test_link_session import Harness
    h = Harness()
    h.s.disconnect()
    h.t += 1.
    h.s.connect()
    h.lease('lease-a', 'RUN')
    h.t += 1.
    h.s.tick()
    # 팀장 12/04 02:42: holder 가 바뀌면 같은 조종권 이어 가기는 아니다. 잠금으로 알리지 않고, 새 holder 의 손 뗌
    # 전까지 0 이다.
    assert h.s._state()['latched'] is False
    assert h.s.core.latch or h.s.core.resume_pending or h.s.core.need_neutral



def test_reconnect_gate_compares_holder_when_no_handover_lock_came_first():
    # J5 관문 단위: 위 시험은 holder 가 바뀌면 core.drop 의 잠금이 먼저 후보를 지워 holder 비교 줄까지 가지 않는다.
    # 서버 프레임으로는 그 줄만 닿는 길이 없어, 조종권이 이미 비어 (drop 없음) 기다림이 살아 있는 상태를 직접 만든다.
    from test_link_session import Harness
    h = Harness()
    h.s.disconnect()
    h.t += 1.
    h.s.connect()
    h.s.core.controller = None   # 꾸밈: 잠금 없이 조종권만 빈 상태
    h.lease('lease-a', 'RUN')
    assert h.s._reconnect_unlock_frame() is None and h.s._reconnect_resume is None
    assert h.s._state()['latched'] is False   # 팀장 12/04 02:42: 사람 STOP 이 아닌 멈춤은 알리지 않는다

def test_reconnect_same_lease_same_holder_resumes_unreported():
    # J5 의 짝: 같은 lease · 같은 holder 면 잠금으로 알리지 않고 이어 간다 (위 시험이 holder 비교만 가르게).
    from test_link_session import Harness
    h = Harness()
    h.s.disconnect()
    h.t += 1.
    h.s.connect()
    h.lease('lease-a', 'USER')
    h.t += 1.
    h.s.tick()
    assert h.s._state()['latched'] is False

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
        # LINK-CHAIN L2: 같은 조종권자 후보면 승인 · 출력을 남기고 잠그지 않는다 (그 밖은 지금처럼 거둠 · 잠금)
        assert self.session.link_lost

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
    assert rig.gate.active is old and not rig.session.core.latch   # L2 · L3: 승인 · 출력 그대로, 잠금 없음
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    assert rig.gate.active is old   # 같은 승인 · 같은 출력으로 이어 감 (새 승인은 기한만 늘림)
    rig.run(10)
    assert rig.resumed()


def test_gated_reconnect_with_other_serial_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.client._emit(rig.session.disconnect())
    rig.sn = (9999, 9999)   # 다른 기체: 승인 재검사 (serial) 실패
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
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
    rig.run(round(2./.05))   # 5 s 넘겨 다시 붙음   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    rig.run(20)
    assert rig.resumed()


def test_gated_reconnect_with_other_lease_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.client._emit(rig.session.disconnect())
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up(lease='other-lease')
    rig.run(20)
    # LINK-CHAIN L2: 다른 lease (다른 사람 · 기기) 는 남겨 둔 승인을 거둔다 (다시 승인 필요)
    assert (rig.gate.active is None or rig.gate.active.sink.latched) and rig.session.core.latch


def test_gated_app_stop_before_drop_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.frame('stop', cause='user_stop')
    rig.run(2)
    rig.client._emit(rig.session.disconnect())
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch and rig.session.operator_stop


def test_gated_sdk_stall_on_same_output_releases_after_reconnect(monkeypatch):
    # 같은 sink 의 순번이 오른 것 (SDK 멈춤) 은 그 자리에서 잠근다. 팀장 12/04 02:42 뒤로는 다시 붙어 원인이 풀리면
    # 사람 손 없이 풀리고 손 뗌 한 번 뒤 이어 간다.
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    rig.clock.value += .31
    sink._last_drain = rig.clock()   # drain 은 멀쩡, apply 만 멈춤 → output_apply_stalled
    sink.check_watchdog()
    rig.client._emit(rig.session.tick())
    assert sink.latched and rig.session.core.latch
    rig.client._emit(rig.session.disconnect())
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    rig.run(20)
    assert rig.resumed()


def test_reconnect_unlock_goes_through_identity_gate_like_server_unlock():
    # 신원 관문 (MAC · serial 재검사, ResumeGate) 이 있으면 내부 풀기도 그 관문을 거친다
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    requested = []
    session.identity_gate = NS(request=lambda f, s: requested.append(dict(f)))
    client._emit(session.disconnect())
    settle(now, sink, measured, steps=round(.5/.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    settle(now, sink, measured)
    # LINK-CHAIN L4: 같은 조종권자 재연결은 잠그지 않으므로 풀기 (신원 관문 요청) 자체가 없다. 잠금이 있을 때의
    # 풀기는 지금처럼 신원 관문을 지난다 (test_go2_identity).
    assert not requested and not sink.latched and not session.core.latch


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


# 끊긴 뒤 5 초 안에 앱 STOP 이 아닌 잠금 (넘어짐 · 기울기 · 상태 끊김 = feedback_lost, SDK 멈춤) 이 끼면 옛 규칙 (검토 C2)
# 은 잠긴 채였다. 팀장 12/04 02:42 뒤로는 실측이 다시 신선해지면 사람 손 없이 풀리고 알리지 않는다 (몸 보호는 순정 펌웨어 몫).
def test_feedback_lost_inside_window_releases_when_feedback_returns():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    settle(now, sink, measured, steps=round(.5/.05))   # 끊긴 동안도 출력 작업자는 돈다
    client._emit(session.connect())
    client._emit(session.feedback_lost())   # 넘어짐 · 기울기 · 상태 끊김 (feedback.healthy() 거짓) 과 같은 길
    frame('lease', lease_id='fake-lease', holder_type='USER')
    seen = []
    for _ in range(40):   # 새 실측은 다시 신선하게 들어온다
        settle(now, sink, measured, steps=1)
        seen.append(reported(session))
    assert seen == [False] * len(seen), seen
    assert not sink.latched and not session.core.latch
    call = moves_after_neutral(frame, now, sink, 10)
    assert call[0] == 'Move' and call[1][0] > 0, call


def test_feedback_lost_before_reconnect_releases():
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    client._emit(session.disconnect())
    client._emit(session.feedback_lost())   # 끊긴 사이 상태 이상
    _reconnect_and_check_released(now, sink, session, client, measured, frame, gap=.5)


def test_gated_feedback_lost_inside_window_releases(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.link_lost()
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up(before_lease=lambda: rig.client._emit(rig.session.feedback_lost()))
    rig.run(20)
    assert rig.resumed()


def test_gated_sdk_stall_on_new_output_inside_window_releases(monkeypatch):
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
    assert rig.resumed()   # 팀장 12/04 02:42: 다음 출력이 멀쩡하면 사람 손 없이 이어 간다
