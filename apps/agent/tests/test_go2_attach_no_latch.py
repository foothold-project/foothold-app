"""붙을 때 잠금 없음 (팀장 12/03 06:44 「그거 빼버려」).

12/03 06:21 8830 재시작 뒤 실기 Go2 X 가 STOP_LATCHED 로 붙었다. 서버는 에이전트 hello 의 latched 를 옮길 뿐이고,
잠금은 에이전트가 켜질 때 (startup) · 서버에 붙을 때마다 (connection/reconnection) · 서버가 승인을 비울 때
(approval_revoked) 스스로 건 것이었다. 같은 조종권자 재연결만 이를 안쪽 잠금으로 두었고, 아무도 쥐지 않은 채
붙으면 잠금으로 알렸다. 팀장 정지 규칙 (11/30 23:15): 앱 STOP 한 번에 0, 풀기는 「조종 시작」, 손 리모컨이 늘 이김.
이 규칙에 「붙을 때 잠금」 은 없다. 사람이 누른 앱 STOP 은 연결 · 재연결 · 서버 재시작 뒤에도 그대로 남는다.
setup Gate (승인 · 출력) 를 지나는 실제 Go2 X 길 (GatedSession). 가짜 SDK · 시계만, 로봇 · DDS 없음.
"""
from types import SimpleNamespace as NS

import foothold_agent.setup.runtime as runtime
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.client import Client, Settings
from foothold_agent.link.session import Session
from foothold_agent.setup.runtime import Gate, GatedSession, Inputs
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low, sport
from test_setup_pairing import NIC_VALUE, OfflineSink, SERIAL


class Robot:
    """에이전트 프로세스가 막 켜진 실기 Go2 X: 조종권 · 앱 풀기 없음. 보고 (서버로 가는 latched) 를 모두 적는다."""
    def __init__(self, monkeypatch, stop_marker=None):
        self.clock = clock = Clock()
        monkeypatch.setattr(runtime, 'time', NS(monotonic=clock, time=clock))
        self.inputs = Inputs()
        self.inputs.feedback = Feedback(SERIAL, now=clock)
        self.gate = Gate(NIC_VALUE, SERIAL, self.inputs, ready=True, nic_matches=lambda: True, now=clock, wall=clock)
        self.session = session = GatedSession(self.inputs.feedback, self.gate,
                                                   **({} if stop_marker is None else {'stop_marker': stop_marker}))
        session.now = session.core.now = session.core.lock_log.now = clock
        self.client = Client(session, self.gate, Settings('ws://127.0.0.1/ws', 'fake-token'))
        self.seq = self.cmd_seq = 0
        self.reported = []
        self.hellos = []
        report = session._reported_latch

        def spy():
            value = report()
            self.reported.append(value)
            return value
        session._reported_latch = spy

    def feed(self):
        self.seq += 1
        self.inputs.lowstate(low(self.seq, sn=(1234, 5678)))
        self.inputs.sportmodestate(sport(self.seq))
        self.gate.allowed()
        if self.gate.active is not None:
            self.inputs.feedback.consume(self.client)

    def frame(self, t, **values):
        self.client._emit(self.session.receive({'t': t, **values}))

    def run(self, steps):
        for _ in range(steps):
            self.clock.value += .05
            self.feed()
            self.client._emit(self.session.tick())
            if self.gate.active is not None:
                self.gate.active.sink.drain()
                self.gate.active.sink.check_watchdog()

    def attach(self):
        """8830 realtime 이 새 에이전트 연결에 하는 순서 (조종권을 쥔 사람이 없을 때): hello → 조종권 비움 ·
        정지 (agent_connected) → 승인 비움 (expires_at null) → 현장 승인 → 출력."""
        effects = self.session.connect()
        self.hellos.append(effects.messages[0])
        self.client._emit(effects)
        self.feed()
        self.frame('lease', lease_id=None, holder_type=None, cause='agent_connected')
        self.frame('stop', by_user_id=None, stop_ref=1, cause='agent_connected')
        self.frame('field_approval', expires_at=None)
        self.feed()
        self.frame('field_approval', expires_at=self.clock()+600)
        self.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                           sink_factory=lambda *a, **kw: OfflineSink(*a, now=self.clock, **kw))
        self.feed()
        self.run(5)

    def restart_server(self):
        """8830 재시작: 소켓이 닫히고 (다시 시도) 잠시 뒤 다시 붙는다. 로봇 프로세스 (와 그 기억) 는 그대로."""
        self.client._emit(self.session.transport_closed(1012, retry=True))
        self.run(round(2./.05))
        self.attach()

    def take(self, lease='lease-a'):
        """「조종 시작」: 조종권만 (화면이 잠금 아님을 보면 풀기를 보내지 않는다 · web realdrive latched !== false)."""
        self.lease = lease
        self.frame('lease', lease_id=lease, holder_type='USER')
        self.run(10)

    def drives(self):
        sink = self.gate.active.sink
        for vx in (0., 1.5):   # 손 뗌 (0) 한 번 뒤 막대 (기존 관문 그대로)
            self.cmd_seq += 1
            self.frame('cmd', lease_id=self.lease, seq=self.cmd_seq, axes=[vx, 0., 0.])
        self.clock.value += .05
        sink.drain()
        call = sink.client.calls[-1]
        return call[0] == 'Move' and call[1][0] > 0

    def app_stop(self):
        self.frame('stop', by_user_id='user-a', stop_ref=9, cause='user_stop')
        self.run(2)


def test_boot_attach_reports_no_latch_and_take_drives_without_unlock(monkeypatch):
    robot = Robot(monkeypatch)
    robot.attach()
    assert robot.hellos[0]['latched'] is False
    assert True not in robot.reported and robot.session._state()['latched'] is False
    robot.take()
    assert True not in robot.reported
    assert robot.drives()
    assert not robot.session.core.latch and not robot.gate.active.sink.latched


def test_server_restart_with_no_holder_reports_no_latch(monkeypatch):
    robot = Robot(monkeypatch)
    robot.attach()
    robot.take()
    assert robot.drives()
    # 조종을 마치고 놓음 (보통 넘김: 0 · 서기)
    robot.frame('lease', lease_id=None, holder_type=None, cause='lease_release')
    robot.frame('stop', by_user_id=None, stop_ref=2, cause='lease_release')
    robot.run(5)
    robot.reported.clear()
    robot.restart_server()
    assert robot.hellos[-1]['latched'] is False
    assert True not in robot.reported
    robot.take('lease-b')   # 다른 사람이어도
    assert True not in robot.reported and robot.drives()


def test_server_restart_while_held_reports_no_latch(monkeypatch):
    # 쥔 채 8830 이 재시작되면 서버는 조종권을 잃고 agent_connected 로 비운다: 잠금 아님, 다음 조종권에서 이어 감
    robot = Robot(monkeypatch)
    robot.attach()
    robot.take()
    assert robot.drives()
    robot.reported.clear()
    robot.restart_server()
    assert True not in robot.reported
    robot.take('lease-b')
    assert True not in robot.reported and robot.drives()


def test_repeated_restarts_never_report_a_latch(monkeypatch):
    robot = Robot(monkeypatch)
    for _ in range(3):
        robot.attach() if not robot.hellos else robot.restart_server()
    assert [h['latched'] for h in robot.hellos] == [False, False, False]
    assert True not in robot.reported
    robot.take()
    assert robot.drives()


def test_app_stop_survives_server_restart_and_only_take_control_unlocks(monkeypatch):
    robot = Robot(monkeypatch)
    robot.attach()
    robot.take()
    assert robot.drives()
    robot.app_stop()
    assert robot.session.core.latch and robot.session.operator_stop and robot.session._state()['latched'] is True
    robot.restart_server()
    assert robot.hellos[-1]['latched'] is True and robot.session._state()['latched'] is True
    robot.take('lease-b')
    robot.run(40)   # 2 s: 스스로 풀리지 않는다
    assert robot.session.core.latch and robot.session._state()['latched'] is True
    assert not robot.drives()
    assert robot.gate.active.sink.client.calls[-1][1] in ((), ZERO)
    # 「조종 시작」 (사람 풀기) 만 푼다
    robot.frame('unlock', lease_id='lease-b', stop_gen=robot.session.core.stop_gen)
    robot.run(5)
    assert not robot.session.core.latch and robot.session._state()['latched'] is False
    assert robot.drives()


def test_app_stop_right_after_boot_stays_latched(monkeypatch):
    robot = Robot(monkeypatch)
    robot.attach()
    robot.app_stop()
    assert robot.session._state()['latched'] is True
    robot.take()
    robot.run(40)
    assert robot.session.core.latch and robot.session._state()['latched'] is True and not robot.drives()


def test_app_stop_while_disconnected_window_keeps_latch(monkeypatch):
    # 다시 붙은 뒤 조종권이 오기 전에 누른 앱 STOP 도 남는다
    robot = Robot(monkeypatch)
    robot.attach()
    robot.restart_server()
    robot.app_stop()
    robot.take()
    robot.run(40)
    assert robot.session.core.latch and robot.session._state()['latched'] is True and not robot.drives()


def test_other_session_kinds_keep_their_boot_latch():
    # 이번 고침은 Go2 직접 조종 (DriveSession · GatedSession) 만: ROS · 시뮬 공통 Session 은 지금처럼 잠긴 채 붙는다
    session = Session(now=lambda: 0.)
    hello = session.connect().messages[0]
    assert hello['latched'] is True and session._state()['latched'] is True


# Codex 12/03 07:21 반려 재현 (/home/jay/data/tmp/no-attach-c854.FozMST/probe.py) 을 시험으로 옮김

def test_agent_process_restart_retains_explicit_stop(monkeypatch, tmp_path):
    marker = str(tmp_path / 'operator-stop-robot')
    first = Robot(monkeypatch, stop_marker=marker)
    first.attach()
    first.take()
    first.app_stop()
    assert first.session.operator_stop and first.session._state()['latched'] is True
    new = Robot(monkeypatch, stop_marker=marker)   # 에이전트 프로세스 재시작: 메모리는 없고 표시 파일만 남음
    new.attach()
    assert new.hellos[-1]['latched'] is True and new.session.operator_stop
    new.take('lease-b')
    new.run(40)
    assert new.session._state()['latched'] is True and not new.drives()
    # 「조종 시작」 (사람 풀기) 만 풀고, 표시도 지운다
    new.frame('unlock', lease_id='lease-b', stop_gen=new.session.core.stop_gen)
    new.run(5)
    assert new.session._state()['latched'] is False and new.drives()
    assert not (tmp_path / 'operator-stop-robot').exists()
    third = Robot(monkeypatch, stop_marker=marker)
    third.attach()
    assert third.hellos[-1]['latched'] is False


def test_bootstrap_fall_requires_explicit_unlock(monkeypatch):
    robot = Robot(monkeypatch)
    feed = robot.feed

    def fallen_feed():
        robot.seq += 1
        robot.inputs.lowstate(low(robot.seq, sn=(1234, 5678), rpy=(1.2, 0., 0.)))
        robot.inputs.sportmodestate(sport(robot.seq))
        if robot.gate.allowed():
            robot.inputs.feedback.consume(robot.client)
            assert not robot.inputs.feedback.healthy()
    robot.feed = fallen_feed
    robot.attach()
    assert robot.session.core.st['fallen'] is True
    assert robot.session._state()['latched'] is True
    robot.feed = feed   # 다시 선 실측
    robot.take()
    robot.run(40)
    assert robot.session._state()['latched'] is True and robot.session.core.latch and not robot.drives()
