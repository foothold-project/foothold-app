"""START 실행기 앱 입력 길 (runner_cpp/APP-MOVES.md): 가짜 실행기 소켓 · 가짜 SDK 만. 로봇 · DDS 없음."""
import json
import socket

import pytest

from foothold_agent.go2_direct.actions import ACTIONS, LOWLEVEL
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.server import DriveSession, ServerSink
from foothold_agent.go2_direct.sink import Go2Sink, ZERO
from foothold_agent.link.client import Client, Settings
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low
from test_go2_actions import send, start_rig


class FakeRunner:
    """C++ 실행기 응답 흉내: 받은 묶음마다 {seq, result, phase, remote} 를 보낸 쪽 포트로."""
    TOKEN = '0123456789abcdef0123456789abcdef'

    def __init__(self, locked=False):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.bind(('127.0.0.1', 0))
        self.sock.settimeout(.5)
        self.port = self.sock.getsockname()[1]
        self.velocities, self.keys, self.stops = [], [], []
        # 실행기 앱 STOP 잠금 흉내 (app_input.cpp): 다시 켜진 실행기는 잠긴 채 (locked=True), 옛 번호 해제는 stale
        self.locked, self.stop_id, self.ignored = locked, 0, []

    def serve(self, *, phase='policy', key_result='STARTED', reason=None, reply=True, wait=True, policy='auto',
              extra=None):
        got = []
        self.sock.settimeout(.5 if wait else 0.)
        try:
            while True:
                raw, peer = self.sock.recvfrom(1024)
                got.append((json.loads(raw), peer))
                self.sock.settimeout(0.)
        except (socket.timeout, BlockingIOError):
            pass
        for msg, peer in got:
            assert msg.pop('token') == self.TOKEN
            if 'key' in msg:
                self.keys.append(msg)
                ack = dict(seq=msg['seq'], result=key_result, request_id=msg['request_id'], phase=phase, remote=False)
                if reason: ack['reason'] = reason
                if self.locked and msg['key'] == 'START+UP':   # app_input.cpp: app STOP wins over app START
                    ack.update(result='IGNORED', reason='stopped')
            elif 'stop' in msg:
                if not (type(msg['id']) is int and msg['id'] > 0):
                    continue   # app_input.cpp parse_app_packet: a STOP without a positive id is dropped (Codex r4)
                self.stops.append(msg['stop'])
                ack = dict(seq=msg['seq'], result='ACCEPTED', phase=phase, remote=False)
                if msg['stop']:
                    self.locked, self.stop_id = True, max(self.stop_id, msg['id'])
                elif msg['id'] < self.stop_id:
                    ack.update(result='IGNORED', reason='stale')
                else:
                    self.locked = False
            else:
                self.velocities.append((msg['vx'], msg['vy'], msg['wz']))
                ack = dict(seq=msg['seq'], result='ACCEPTED', phase=phase, remote=False)
                if self.locked:
                    ack.update(result='IGNORED', reason='stopped')
                    self.ignored.append(msg)
            ack['stopped'] = self.locked
            # 정책 중 어느 정책인지 (runner_cpp ack_json: 정책 단계에서만 "policy":"start"). None 이면 칸 없음 (옛 실행기)
            name = ('start' if phase == 'policy' else None) if policy == 'auto' else policy
            if name is not None:
                ack['policy'] = name
            ack.update(extra or {})   # 새 실행기 칸 (예: policy=ame2) 흉내: 연결 프로그램은 모르는 칸을 버린다
            if reply:
                self.sock.sendto(json.dumps(ack).encode(), peer)
        return got

    def close(self):
        self.sock.close()


@pytest.fixture
def runner(tmp_path, monkeypatch):
    from foothold_agent.go2_direct import runner_link
    token = tmp_path / 'runner.token'
    token.write_text(FakeRunner.TOKEN); token.chmod(0o600)
    monkeypatch.setattr(runner_link, 'TOKEN_FILE', str(token))
    fake = FakeRunner()
    yield fake
    fake.close()


def guard(sport):
    for name in ACTIONS | {'Move'}:
        setattr(sport, name, lambda *a, name=name: pytest.fail(f'{name} must not reach the factory SDK during START'))


@pytest.mark.parametrize('key_result,reason,code,status', [
    ('STARTED', None, 'RUNNER_STARTED', 'SUCCEEDED'),
    ('IGNORED', 'phase', 'RUNNER_IGNORED_PHASE', 'REJECTED'),
    ('IGNORED', 'remote', 'RUNNER_IGNORED_REMOTE', 'REJECTED'),
    ('IGNORED', 'not_stopped', 'RUNNER_IGNORED_NOT_STOPPED', 'REJECTED'),
])
def test_runner_ack_turns_sent_into_started_or_ignored(tmp_path, monkeypatch, runner, key_result, reason, code, status):
    _, (_, sink, _, _, session, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    send(frame, 'Sit', request_id='sit-1')
    assert sink.actions.result['code'] == 'RUNNER_SENT'
    runner.serve(key_result=key_result, reason=reason)
    sink.drain()
    assert (sink.actions.result['status'], sink.actions.result['code']) == (status, code)
    assert session._state()['action_result']['code'] == code


def test_no_ack_keeps_runner_sent_and_foreign_ack_is_ignored(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    send(frame, 'Heart', request_id='h')
    runner.serve(reply=False)
    sink.drain(); sink.drain()
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'RUNNER_SENT')
    # 다른 요청 번호 · 보낸 적 없는 seq 의 응답은 결과를 바꾸지 않는다
    msg = runner.keys[-1]
    peer = ('127.0.0.1', sink.runner.sock.getsockname()[1])
    for ack in (dict(seq=msg['seq'], result='STARTED', request_id='other', phase='policy', remote=False),
                dict(seq=msg['seq'] + 10**12, result='STARTED', request_id='h', phase='policy', remote=False),
                dict(seq=msg['seq'], result='MAYBE', request_id='h', phase='policy', remote=False)):
        runner.sock.sendto(json.dumps(ack).encode(), peer)
    sink.drain()
    assert sink.actions.result['code'] == 'RUNNER_SENT'


def test_posture_lie_down_ack(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    frame('posture', request_id='down', lease_id='fake-lease', action='stand_down')
    assert sink.posture_result['code'] == 'RUNNER_SENT'
    runner.serve(key_result='STARTED')
    sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('SUCCEEDED', 'RUNNER_STARTED')
    assert runner.keys[-1]['key'] == LOWLEVEL['StandDown']


def unlocked_start_rig(tmp_path, monkeypatch, runner):
    # 「조종 시작」 (unlock) 뒤: 연결 프로그램 잠금 중에는 START+UP 을 보내지 않는다 (검토 C1). test_go2_gait 가 이 파일을 읽어 순환이라 안에서 읽는다.
    from test_go2_gait import start_rig as gait_start_rig
    return gait_start_rig(tmp_path, monkeypatch, runner.port, runner)


def test_posture_stand_up_from_lying_sends_start_up(tmp_path, monkeypatch, runner):
    # START + 엎드림 (실행기 damping): 일어서기는 START+UP · 실행기 STARTED 를 엎드리기와 같이 결과로 옮긴다.
    _, (_, sink, _, _, session, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('SUCCEEDED', 'RUNNER_SENT')
    runner.serve(phase='damping', key_result='STARTED')
    sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('SUCCEEDED', 'RUNNER_STARTED')
    assert (runner.keys[-1]['key'], runner.keys[-1]['action']) == ('START+UP', 'StartPolicy')
    assert session._state()['posture_result']['code'] == 'RUNNER_STARTED'


def test_posture_stand_up_while_runner_latched_is_ignored_stopped(tmp_path, monkeypatch, runner):
    # 실행기 앱 STOP 잠금 중: 실행기가 START+UP 을 IGNORED stopped 로 버린다 -> 화면 「조종 시작 먼저」.
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    runner.locked = True
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    runner.serve(phase='damping')
    sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'RUNNER_IGNORED_STOPPED')


def test_posture_stand_up_while_app_stop_latched_sends_nothing(tmp_path, monkeypatch, runner):
    # 이쪽이 이미 앱 STOP 으로 잠겨 있으면 키를 보내지도 않는다 (걷기 START 키와 같은 관문 · SF-02).
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    sink._operator_stop = True
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'RUNNER_IGNORED_STOPPED')
    runner.serve(wait=False)
    assert not any(k['key'] == 'START+UP' for k in runner.keys)


def test_posture_stand_up_while_sink_latched_sends_nothing(tmp_path, monkeypatch, runner):
    # 검토 C1 (12/01): 연결 프로그램 잠금 중이면 앱 STOP 이 아니어도 START+UP 을 보내지 않는다 (GAIT_LATCHED 와 같은 관문).
    # 팀장 12/06 04:29 뒤에도 같다: 켜질 때 · 연결 쪽 잠금은 조종권이 확인되면 스스로 풀리지만, 이 rig 는 시험 장치로
    # 스스로 풀기를 막아 두었다 (rig(auto=False) · auto_unlock_blocked). 풀리지 않은 잠금 동안 일어서기는 거절 · 키 0.
    # 후보 1ab7d24e0 은 이 rig 에 latched=false 를 요구해 실패했다 (Codex 12/06 05:51). 기준판 단정으로 되돌린다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port)
    assert not sink.latched   # 12/06 08:10 켜짐은 잠그지 않음 (팀장 12/01 · 12/04)
    sink.latched = True   # 12/06 08:10 켜짐은 잠그지 않음: 예전 켜짐 잠금 (사람 STOP 아닌 잠긴 출력) 을 흉내 내 같은 관문을 본다
    assert sink.latched and not sink._operator_stop and not sink._human_stop
    frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'LATCHED')
    sink.drain(); runner.serve(wait=False)
    assert not any(k['key'] == 'START+UP' for k in runner.keys)


def test_posture_lie_down_while_latched_is_rejected(tmp_path, monkeypatch, runner):
    # mai 12/01 01:33: 잠긴 START 에서는 엎드리기 (StandDown) 도 예외 없이 거절한다. 리모컨이 늘 먼저다.
    for operator_stop in (True,):   # 팀장 12/06 04:29: 사람 STOP 만 잠금 (연결 쪽 잠금은 스스로 풀림, 위 시험)
        rig_dir = tmp_path / str(operator_stop)
        rig_dir.mkdir()
        _, (_, sink, _, _, _, _, _, frame) = start_rig(rig_dir, monkeypatch, runner.port)
        sink._operator_stop = sink._human_stop = sink.latched = operator_stop   # 사람 STOP 잠금 흉내
        frame('posture', request_id='down', lease_id='fake-lease', action='stand_down')
        assert sink.posture_result['status'] == 'REJECTED'
        assert sink.posture_result['code'] in ('LATCHED', 'RUNNER_IGNORED_STOPPED')
        sink.drain(); runner.serve(wait=False)
        assert not any(k['key'] == LOWLEVEL['StandDown'] for k in runner.keys)


def test_posture_result_log_line_start(tmp_path, monkeypatch, runner, caplog):
    _, (_, sink, _, _, _, _, _, frame) = unlocked_start_rig(tmp_path, monkeypatch, runner)
    with caplog.at_level('WARNING', logger='foothold_agent.go2_direct.sink'):
        frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
        runner.serve(phase='damping', key_result='IGNORED', reason='phase')
        sink.drain()
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_POSTURE_RESULT')]
    assert lines == ['GO2_POSTURE_RESULT request_id=up action=stand_up status=SUCCEEDED code=RUNNER_SENT',
                     'GO2_POSTURE_RESULT request_id=up action=stand_up status=REJECTED code=RUNNER_IGNORED_PHASE']


def start_drive_rig(tmp_path, monkeypatch, runner):
    from foothold_agent.policy import trace
    flag = tmp_path / 'foothold-start-active'
    monkeypatch.setattr(trace, 'START_FLAG', flag)
    monkeypatch.setenv('FH_START_MOVE_PORT', str(runner.port))
    now, normal, emergency = Clock(), FakeSport(), FakeSport()
    guard(normal); guard(emergency)
    sink = Go2Sink(normal, emergency, now=now, offline_test_mode=True, phone_watchdog=True)
    feedback = Feedback('1234-5678', now=now)
    feedback.sink = sink
    session = DriveSession(feedback, now=now)
    client = Client(session, ServerSink(sink, session), Settings('ws://127.0.0.1/ws', 'fake-token'))
    flag.touch()
    client._emit(session.connect())
    count = 0

    def measured(phase='policy', reply=True):
        nonlocal count
        count += 1
        sink.drain()
        runner.serve(phase=phase, reply=reply)
        sink.drain()   # 응답을 읽어 실행기 상태를 새로 한다
        feedback.lowstate(low(count))
        return feedback.consume(client)

    def frame(t, **kw):
        client._emit(session.receive({'t': t, **kw}))
    return now, sink, session, feedback, measured, frame


def test_keyboard_drive_under_start_goes_to_runner_not_factory(tmp_path, monkeypatch, runner):
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    assert '응답이 없어' in sink.movement_reason(neutral=True)
    sink.check_watchdog()
    assert measured()   # 실행기 policy · LowState 정지 = 서서 걷기 가능
    assert sink.movement_reason(neutral=True) is None
    assert feedback.posture_snapshot()['state'] == 'STANDING' and feedback.posture_snapshot()['walkable']
    frame('lease', lease_id='fake-lease', holder_type='USER')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
    sink.drain()
    assert not sink.latched
    runner.velocities.clear()
    for i in range(40):   # 2 초 동안 앞으로 (서버 표 1.5 m/s · 2 초 가속)
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain()
        assert not sink.check_watchdog()
    runner.serve()
    assert max(v[0] for v in runner.velocities) > 1.4   # 순정 길과 같은 서버 가속 (2 초에 1.4625)
    assert all(v[1] == 0 and v[2] == 0 for v in runner.velocities)
    # STOP: 실행기에 정지 묶음 (순정 StopMove 없음 · guard 가 막음). cause 없는 옛 STOP 도 operator stop 이다.
    frame('stop', stop_ref=1)
    sink.drain()
    runner.serve()
    assert runner.stops == [1] and runner.velocities[-1] != ZERO   # 속도 대신 정지 묶음


@pytest.mark.parametrize('vy', [.1, -.1, .15, -.15])
def test_measure_vy_under_start_reaches_runner_unchanged_after_the_server_ramp(tmp_path, monkeypatch, runner, vy):
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    sink.check_watchdog()
    assert measured()
    frame('lease', lease_id='fake-lease', holder_type='USER')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
    sink.drain()
    runner.velocities.clear()
    for _ in range(20):   # 1 초 (옆 0.5 m/s² 오름은 0.3 s 안에 끝남)
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[0, vy, 0])
        sink.drain()
        assert not sink.check_watchdog()
    runner.serve()
    assert runner.velocities[-1] == (0, vy, 0)   # 실행기에 닿는 값. 그 뒤 실행기 lateral_min 은 이 저장소 밖
    assert all(v[0] == 0 and v[2] == 0 and abs(v[1]) <= abs(vy) for v in runner.velocities)


def test_drive_under_start_stops_when_runner_goes_quiet_or_leaves_policy(tmp_path, monkeypatch, runner):
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    sink.check_watchdog()
    measured()
    frame('lease', lease_id='fake-lease', holder_type='USER')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
    sink.drain()
    for _ in range(10):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain()
    runner.serve(reply=False)
    assert runner.velocities[-1][0] > 0
    # 실행기 응답이 0.2 초 끊김 → 실행기 상태 없음 → 화면 조종 막힘 · 실행기에는 0
    now.value += .25
    assert not measured(reply=False)
    assert '응답이 없어' in sink.movement_reason(neutral=True)
    frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
    sink.drain()
    runner.serve(reply=False)
    assert runner.velocities[-1] == ZERO
    # 실행기가 정책을 벗어남 (엎드림) → 걷기 불가 · 0
    now.value += .05
    assert not measured(phase='damping')
    assert feedback.posture_snapshot()['state'] == 'LYING' and not feedback.posture_snapshot()['walkable']
    frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
    sink.drain()
    runner.serve()
    assert runner.velocities[-1] == ZERO


def test_factory_path_unchanged_without_start_flag(tmp_path, monkeypatch, runner):
    # 포트를 정해도 START 표시 파일이 없으면 순정 SportClient 길 그대로. 실행기에는 속도 · 키를 보내지 않고,
    # 잠금 풀기 뒤 정지 잠금 풀기만 1 초 창 동안 보낸다 (A7 Codex r3 P1 #1: 새로 뜬 실행기는 잠긴 채)
    from foothold_agent.policy import trace
    monkeypatch.setattr(trace, 'START_FLAG', tmp_path / 'foothold-start-active')
    monkeypatch.setenv('FH_START_MOVE_PORT', str(runner.port))
    from test_go2_server_drive import rig, hold_for
    now, sink, normal, _, session, _, measured, frame = rig()
    actual = hold_for(now, sink, session, measured, frame, (1.5, 0., 0.))
    assert actual[0] > 1.4 and sink.client.calls[-1][0] == 'Move'
    sent = [msg for msg, _ in runner.serve(wait=False)]
    assert sent and all(set(msg) == {'seq', 'stop', 'id'} and msg['stop'] == 0 for msg in sent)
    assert sink._runner_release_until is None   # 응답 없는 실행기: 창이 끝나면 그만 보낸다


class HeldRemote:
    """핸드셋 막대를 쥔 채 (리모컨 쓰는 중)."""
    def __init__(self, clock): self.clock = clock
    def snapshot(self, include_state=True): return (True, self.clock())
    def state_active(self): return False


def drive_forward(now, sink, session, measured, frame):
    sink.check_watchdog()
    measured()
    frame('lease', lease_id='fake-lease', holder_type='USER')
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    frame('cmd', lease_id='fake-lease', seq=0, axes=[0, 0, 0])
    sink.drain()
    for _ in range(10):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain()


@pytest.mark.parametrize('handset', [False, True])
def test_app_stop_under_start_sends_runner_stop_over_handset_until_unlock(tmp_path, monkeypatch, runner, handset):
    # 팀장 11/28: 키보드 전진이든 조이스틱 전진이든 앱 STOP 이 먹어야 한다. 실행기는 앱 속도 0 을
    # 리모컨 막대 때문에 버리므로, 리모컨보다 먼저 받는 정지 묶음 {stop: 1} 을 보낸다 (APP-MOVES.md).
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    runner.serve(reply=False)
    assert runner.velocities[-1][0] > 0 and not runner.stops
    if handset:
        sink.remote = HeldRemote(now)
    frame('stop', cause='user_stop', stop_ref=1)
    sink.check_watchdog()
    for _ in range(3):
        now.value += .05
        sink.drain()
    runner.serve()
    if handset:
        # 팀장 12/03 18:56: 리모컨이 쓰이는 동안 에이전트 정지 묶음은 몸에 닿지 않는다. 잠금은 남는다.
        assert 1 not in runner.stops, '리모컨을 쥔 동안 정지 묶음 없음'
        assert sink.latched
    else:
        assert runner.stops and set(runner.stops) == {1}, '앱 STOP 은 실행기 정지 묶음으로 계속 나간다'
    # 리모컨 막대를 놓으면 정지 묶음이 다시 나가고, 풀리지 않는다 (해제는 앱 잠금 풀기만)
    sink.remote = None
    runner.stops.clear()
    for _ in range(3):
        now.value += .05
        measured()
        sink.drain()
    runner.serve()
    assert runner.stops and set(runner.stops) == {1}
    # 앱 잠금 풀기 -> 해제 묶음 {stop: 0}
    runner.stops.clear()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    sink.drain()
    runner.serve()
    assert not sink.latched
    assert 0 in runner.stops and 1 not in runner.stops[runner.stops.index(0):]


def test_routine_stop_under_start_stays_velocity_zero_without_runner_stop(tmp_path, monkeypatch, runner):
    # 일반 정지 (화면 숨김 등) 는 지금처럼 속도 0 만. 리모컨 우선 규칙은 앱 STOP 에만 예외.
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    frame('stop', cause='screen_hidden', stop_ref=1)
    sink.drain()
    runner.serve()
    assert runner.velocities[-1] == ZERO and not runner.stops


def test_restarted_runner_without_human_stop_is_released_without_latch(tmp_path, monkeypatch, runner):
    # 팀장 12/04 · 12/06 (Codex 05:51 막음 2): 실행기가 다시 켜져 잠긴 채 (stopped=true) 여도 사람 STOP 이 없으면
    # 이쪽은 잠그지 않고 「조종 시작」 도 요구하지 않는다. 새 번호 해제를 보내 실행기를 풀고, 앱 손 뗌 한 번 뒤 다시 걷는다.
    from foothold_agent.go2_direct.sink import RUNNER_RELATCHED
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    assert runner.velocities[-1][0] > 0
    runner.locked = True   # 실행기 재시작
    runner.stops.clear()
    for _ in range(3):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain()
    assert not sink.latched and not sink._operator_stop and not sink._runner_relatched
    assert not session._state()['latched'] and not session.core.latch
    assert 0 in runner.stops and 1 not in runner.stops, '해제만 보내고 정지 묶음은 내지 않는다'
    assert not runner.locked, '새 번호 해제로 실행기가 풀린다'
    assert sink.movement_reason(neutral=True) != RUNNER_RELATCHED
    # 키를 쥔 채로는 바로 움직이지 않는다: 손 뗌 (0) 한 번 뒤 전진
    assert runner.velocities[-1] == ZERO
    frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[0, 0, 0])
    sink.drain()
    for _ in range(4):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0, 0])
        sink.drain(); runner.serve(wait=False)
    assert runner.velocities[-1][0] > 0, '「조종 시작」 없이 조종 복귀'


def test_restarted_runner_after_human_stop_keeps_latch(tmp_path, monkeypatch, runner):
    # 사람 STOP 이 걸려 있으면 실행기 재기동에도 잠금은 그대로 · 정지 묶음만 (「조종 시작」 으로 풂).
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    frame('stop', cause='user_stop', stop_ref=1)
    sink.drain(); runner.serve(); sink.drain()
    runner.locked, runner.stop_id = True, 0   # 실행기 재시작 (잠긴 채, 번호 잊음)
    runner.stops.clear()
    for _ in range(3):
        now.value += .5
        measured()
    assert sink.latched and sink._operator_stop and sink._human_stop
    assert session._state()['latched']
    assert runner.stops and set(runner.stops) == {1}


def test_release_never_confirmed_keeps_releasing_without_latch(tmp_path, monkeypatch, runner):
    # Codex pr550 M6 의 해제 유실: 사람 STOP 을 푼 뒤 해제가 닿지 않아도 이쪽을 다시 잠그지 않는다 (팀장 12/06).
    # 창이 지나면 새 번호로 해제를 다시 보낸다. 실행기는 잠긴 동안 속도를 버린다.
    from foothold_agent.go2_direct.sink import RUNNER_RELATCHED, RUNNER_RELEASE_S
    now, sink, session, feedback, measured, frame = start_drive_rig(tmp_path, monkeypatch, runner)
    drive_forward(now, sink, session, measured, frame)
    frame('stop', cause='user_stop', stop_ref=1)
    sink.drain(); runner.serve(); sink.drain()
    assert runner.locked
    runner.stop_id = 1 << 62   # 해제가 닿지 않는 것과 같다 (stale 로 버림)
    measured()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    measured()
    sink.drain(); runner.serve(); sink.drain()
    assert not sink.latched, '확인 창 안에서는 기다린다'
    runner.stops.clear()
    now.value += RUNNER_RELEASE_S + .1
    measured(); sink.drain(); runner.serve(); sink.drain()
    assert not sink.latched and not sink._operator_stop
    assert sink.movement_reason(neutral=True) != RUNNER_RELATCHED
    assert 0 in runner.stops and 1 not in runner.stops


def test_runner_link_drops_release_older_than_newest_stop(runner):
    # Codex pr550 H2: 비상 작업자가 더 새 STOP 을 보낸 뒤 정상 작업자의 옛 해제는 나가지 않는다.
    from foothold_agent.go2_direct.runner_link import RunnerLink
    link = RunnerLink(runner.port)
    try:
        assert link.stop(True, 9)
        assert not link.stop(False, 8)
        assert link.stop(False, 9)
        runner.serve()
        assert runner.stops == [1, 0]
    finally:
        link.close()


@pytest.mark.parametrize('problem', ['missing', 'mode', 'symlink'])
def test_runner_link_sends_nothing_without_a_private_token(tmp_path, monkeypatch, runner, problem):
    # Codex pr550 H3: 토큰은 내 계정 0600 파일만 믿는다. 아니면 아무 묶음도 보내지 않는다.
    from foothold_agent.go2_direct import runner_link
    path = tmp_path / 'bad.token'
    if problem == 'mode':
        path.write_text(FakeRunner.TOKEN); path.chmod(0o644)
    elif problem == 'symlink':
        real = tmp_path / 'real.token'; real.write_text(FakeRunner.TOKEN); real.chmod(0o600)
        path.symlink_to(real)
    monkeypatch.setattr(runner_link, 'TOKEN_FILE', str(path))
    link = runner_link.RunnerLink(runner.port)
    try:
        link.velocity((.5, 0, 0))
        assert not link.stop(False, 1)
        with pytest.raises(OSError):
            link.key('R1+B', 'Sit', 'r')
        assert runner.serve(wait=False) == []
    finally:
        link.close()


def test_late_runner_ack_is_aged_from_its_request(runner):
    # final9c · Codex START2 막음 1: 실행기의 옛 policy 응답이 3 초 늦게 오면 그 자세는 새것이 아니다
    # (받은 때로 새것처럼 쓰면 잠금 중 앉기 키 R1+B 가 나가 앉은 몸이 일어섰다)
    import json
    from foothold_agent.go2_direct.runner_link import RunnerLink
    clock = [100.]
    link = RunnerLink(runner.port, now=lambda: clock[0])
    try:
        seq = link.key('R1+B', 'Sit', 'r1')
        clock[0] += 3.
        link._feed(json.dumps(dict(seq=seq, result='ACCEPTED', phase='policy', remote=False, stopped=True)).encode())
        assert link.status() is None
        seq = link.key('R1+B', 'Sit', 'r2')
        clock[0] += .05
        link._feed(json.dumps(dict(seq=seq, result='ACCEPTED', phase='dog_sitting', remote=False, stopped=True)).encode())
        assert link.status()['phase'] == 'dog_sitting'
    finally:
        link.close()


def test_late_runner_ack_pushed_out_of_the_send_record_is_never_status(runner):
    # Codex ROBOT3 막음 (안전): 새 요청 256 개 뒤에 온 옛 policy 응답은 보낸 기록에 없어도 새것이 아니다
    import json
    from foothold_agent.go2_direct.runner_link import RunnerLink
    clock = [100.]
    link = RunnerLink(runner.port, now=lambda: clock[0])
    try:
        old = link.key('R1+B', 'Sit', 'r1')
        for _ in range(256):
            clock[0] += .02
            link.velocity((0., 0., 0.))
        link._feed(json.dumps(dict(seq=old, result='ACCEPTED', phase='policy', remote=False, stopped=True)).encode())
        assert link.status() is None
    finally:
        link.close()
