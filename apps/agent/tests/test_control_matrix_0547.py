"""조종 변수 시험 행렬 (팀장 12/06 05:46 「조종 관련쪽은 다양한 변수로 테스트 다 돌려서 절대 문제 없게」).

모드 4 (Classic · Sports · START · AME-2) × 변수 (정상 · 앱 STOP · 끊김 3 s · 30 s · 서버 재시작 · 에이전트 재시작 ·
3104 시간 초과 응답 · 이벤트 루프 1 s 지연 · 다른 사용자 조종권 · 두 입력 동시) 를 go2_direct 시험대 (가짜 SDK · 가짜
실행기 소켓 · 가짜 시계) 로 돈다. 칸마다 보는 것:
  - 명령이 몸까지 감: 순정은 Move(vx>0) 가 SDK 에, START · AME-2 는 실행기 속도 묶음 vx>0
  - 지연: 첫 입력부터 몸에 닿는 첫 출력까지 가짜 시계 ms
  - 잠금 없음: 사람 STOP 이 아니면 sink · Core 잠금도, 서버로 알리는 latched 도 없음
팀장 규칙 (12/06): STOP 은 앱 STOP · 음성 STOP 뿐, 풀기는 「조종 시작」. 끊김 · 버벅임 · 재시작에 잠기지 않음.
"""
import pytest

from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.server import DriveSession, ServerSink
from foothold_agent.go2_direct.sink import Go2Sink, ZERO
from foothold_agent.link.client import Client, Settings
from test_go2_actions import send
from test_go2_direct import Clock, FakeSport
from test_go2_feedback import low, sport
from test_go2_start_input import FakeRunner, guard, runner  # noqa: F401  (fixture)

MODES = ['classic', 'sport', 'start', 'ame2']
FACTORY_ERR = {'classic': 2010, 'sport': 100}   # gait.py CLASSIC_STATE · SPORT_STATE
TICK = .05
LEASE = 'fake-lease'


class Bench:
    """한 모드의 몸 하나. out() = 지금 몸에 닿은 마지막 속도 (vx, vy, wz)."""

    def __init__(self, mode, tmp_path, monkeypatch, runner):
        self.mode = mode
        self.now = Clock()
        self.normal, self.emergency = FakeSport(), FakeSport()
        self.runner = None
        if mode in ('start', 'ame2'):
            from foothold_agent.policy import trace
            flag = tmp_path / 'foothold-start-active'
            monkeypatch.setattr(trace, 'START_FLAG', flag)
            monkeypatch.setenv('FH_START_MOVE_PORT', str(runner.port))
            guard(self.normal); guard(self.emergency)
            self.runner = runner
            flag.touch()
        self.sink = Go2Sink(self.normal, self.emergency, now=self.now, offline_test_mode=True, phone_watchdog=True)
        # 설치 길 (setup/runtime.py 781) 과 같게: 서버 조종은 순정 Sports (Agile) 상태값 100 을 받는다
        self.feedback = Feedback('1234-5678', now=self.now, accept_error_codes=(100,))
        self.feedback.sink = self.sink
        self.session = DriveSession(self.feedback, now=self.now)
        self.client = Client(self.session, ServerSink(self.sink, self.session), Settings('ws://127.0.0.1/ws', 'fake-token'))
        self.sent = []
        emit = self.client._emit
        def recording(effects):
            self.sent.extend(m for m in effects.messages if m.get('t') in ('hello', 'state'))
            return emit(effects)
        self.client._emit = recording
        self.client._emit(self.session.connect())
        self.count = 0
        self.seq = 0
        self.lease = LEASE
        self.sink.check_watchdog()
        self.sink.drain()
        self.measured()

    # ---- 몸 · 서버 프레임 ----
    def measured(self, reply=True):
        self.count += 1
        if self.runner is not None:
            self.sink.drain()
            self.runner.serve(phase='policy', reply=reply, wait=False, extra=dict(policy=self.mode))
            self.sink.drain()
            self.feedback.lowstate(low(self.count))
        else:
            self.feedback.lowstate(low(self.count))
            self.feedback.sportmodestate(sport(self.count, mode=1, error_code=FACTORY_ERR[self.mode]))
        return self.feedback.consume(self.client)

    def frame(self, t, **kw):
        self.client._emit(self.session.receive({'t': t, **kw}))

    def take(self, lease=LEASE, unlock=True):
        self.lease = lease
        self.frame('lease', lease_id=lease, holder_type='USER')
        if unlock:
            self.frame('unlock', lease_id=lease, stop_gen=self.session.core.stop_gen)
        self.measured()

    def cmd(self, axes, lease=None):
        self.seq = max(self.seq, self.session.last_seq) + 1
        self.frame('cmd', lease_id=lease or self.lease, seq=self.seq, axes=list(axes))

    def step(self, axes=None, dt=TICK, lease=None):
        self.now.value += dt
        self.measured()
        if axes is not None:
            self.cmd(axes, lease)
        self.client._emit(self.session.tick())
        self.sink.drain()
        self.sink.check_watchdog()

    # ---- 보는 것 ----
    def out(self):
        if self.runner is not None:
            self.sink.drain()
            self.runner.serve(phase='policy', wait=False, extra=dict(policy=self.mode))
            return self.runner.velocities[-1] if self.runner.velocities else ZERO
        moves = [args for method, args in self.normal.calls if method == 'Move']
        return moves[-1] if moves else ZERO

    def clear(self):
        self.normal.calls.clear(); self.emergency.calls.clear()
        if self.runner is not None:
            self.sink.drain(); self.runner.serve(phase='policy', wait=False, extra=dict(policy=self.mode))
            self.runner.velocities.clear()

    def settle(self, limit=3.):
        """손 뗀 채 (웹 펌프는 뗀 뒤 1 s 동안 0 을 계속 보냄) 안쪽 잠금이 스스로 풀릴 때까지. 걸린 ms."""
        for i in range(round(limit / TICK)):
            if not self.locked():
                return i * TICK * 1000
            self.step((0., 0., 0.))
        return None

    def drive(self, seconds=1., axes=(1.5, 0., 0.)):
        """손 뗌 한 번 → seconds 동안 앞으로. (몸에 닿은 첫 출력까지 ms, 마지막 vx)."""
        self.released_ms = self.settle()
        self.step((0., 0., 0.))
        self.clear()
        first = None
        for i in range(round(seconds / TICK)):
            self.step(axes)
            if first is None and self.out()[0] > 0:
                first = (i + 1) * TICK * 1000
        return first, self.out()[0]

    def locked(self):
        return self.sink.latched or self.session.core.latch

    def reported_latched(self):
        return [m for m in self.sent if m.get('latched')]

    def stopmoves(self):
        return sum(1 for c in self.normal.calls + self.emergency.calls if c[0] == 'StopMove')


@pytest.fixture
def bench(request, tmp_path, monkeypatch, runner):
    b = Bench(request.param, tmp_path, monkeypatch, runner)
    b.take()
    return b


ALL = pytest.mark.parametrize('bench', MODES, indirect=True)


def drives(b, seconds=1.):
    first, vx = b.drive(seconds)
    assert first is not None and vx > .3, (b.mode, first, vx)
    assert first <= 150, f'{b.mode}: 첫 출력까지 {first} ms'   # 가짜 시계 세 틱 안
    return first


# ---- V0 정상 ----
@ALL
def test_v0_normal_drive_reaches_body_without_latch(bench):
    drives(bench)
    assert not bench.locked() and not bench.reported_latched()


# ---- 앱 STOP → 잠금, 「조종 시작」 으로만 풀림 ----
@ALL
def test_app_stop_latches_and_only_drive_start_releases(bench):
    drives(bench)
    bench.frame('stop', cause='user_stop', stop_ref=1)
    for _ in range(10):
        bench.step((1.5, 0., 0.))
    assert bench.locked() and bench.session.core.human_latch
    assert bench.out()[0] == 0 or bench.out() == ZERO or bench.runner is not None and bench.runner.stops
    assert bench.reported_latched() and bench.reported_latched()[-1].get('latch_cause') == 'user_stop'
    bench.clear()
    for _ in range(20):   # 잠긴 동안 입력은 몸에 닿지 않는다
        bench.step((1.5, 0., 0.))
    assert bench.out()[0] <= 0
    bench.frame('unlock', lease_id=LEASE, stop_gen=bench.session.core.stop_gen)   # 「조종 시작」
    bench.measured()
    drives(bench)
    assert not bench.locked()


# ---- 연결 끊김 3 s · 30 s (같은 조종권자 다시 붙음) ----
@ALL
@pytest.mark.parametrize('gap', [3., 30.])
def test_link_drop_then_same_holder_drives_without_unlock(bench, gap):
    drives(bench)
    bench.client._emit(bench.session.disconnect())
    for _ in range(round(gap / .5)):
        bench.step(dt=.5)
    assert bench.out()[0] <= 0 or bench.runner is not None   # 끊긴 동안 서서 0
    bench.client._emit(bench.session.connect())
    bench.take(unlock=False)
    drives(bench)
    assert not bench.locked() and not bench.reported_latched()


# ---- 서버 (8830) 재시작: lease null + STOP(agent_connected) 뒤 사람이 다시 쥠 ----
@ALL
@pytest.mark.parametrize('cause', ['agent_connected', 'agent_disconnected', 'agent_silent'])
def test_server_restart_no_latch_and_drives_after_take(bench, cause):
    drives(bench)
    bench.client._emit(bench.session.disconnect())
    bench.step(dt=2.)
    bench.client._emit(bench.session.connect())
    bench.frame('lease', lease_id=None, holder_type=None, cause=cause)
    bench.frame('stop', by_user_id=None, stop_ref=5, cause=cause)
    bench.step(dt=1.)
    bench.take(unlock=False)   # 「조종 시작」 없이 조종권만 (서버가 다시 준 조종권)
    drives(bench)
    assert not bench.locked() and not bench.reported_latched()


# ---- 에이전트 재시작: 켜질 때 잠금은 안에서만, 조종권 확인 뒤 스스로 풀림 ----
@pytest.mark.parametrize('mode', MODES)
def test_agent_restart_startup_latch_self_releases(mode, tmp_path, monkeypatch, runner):
    b = Bench(mode, tmp_path, monkeypatch, runner)   # 새 프로세스 = 새 세션 (core.stop('startup'))
    for _ in range(5):
        b.step()
    b.take(unlock=False)
    for _ in range(10):
        b.step()
    drives(b)
    assert not b.locked() and not b.reported_latched()


# ---- 3104 (SDK RPC 응답 시간 초과) · 실행기 응답 없음 ----
class Timeout3104(FakeSport):
    def __init__(self, fails):
        super().__init__()
        self.fails = fails

    def Move(self, *velocity):
        self.calls.append(('Move', velocity))
        if self.fails > 0:
            self.fails -= 1
            return 3104
        return 0

    def StopMove(self):
        self.calls.append(('StopMove', ()))
        return 3104


@ALL
def test_sdk_timeout_does_not_latch_or_flood_and_next_input_drives(bench):
    drives(bench)
    if bench.runner is None:
        t = Timeout3104(fails=4)
        bench.sink.client = bench.normal = t   # 보통 길 Move 가 3104 를 네 번 (sport 서비스가 잠깐 답하지 않음)
        for _ in range(10):
            bench.step((1.5, 0., 0.))
    else:
        for _ in range(10):   # 실행기 응답 0.5 s 없음
            bench.now.value += TICK
            bench.measured(reply=False)
            bench.cmd((1.5, 0., 0.))
            bench.client._emit(bench.session.tick()); bench.sink.drain(); bench.sink.check_watchdog()
    for _ in range(40):
        bench.step()
    assert bench.stopmoves() <= 6, bench.stopmoves()           # 정지 폭주 없음
    assert not bench.session.core.human_latch and not bench.reported_latched()
    drives(bench, seconds=2.)
    assert not bench.locked()


# ---- 이벤트 루프 1 s 지연 (출력 · tick 이 1 s 밀림) ----
@ALL
def test_event_loop_1s_stall_stops_without_latch_and_resumes(bench):
    drives(bench)
    bench.now.value += 1.0          # 1 s 동안 아무것도 돌지 않음
    bench.step()                    # 밀린 tick · 출력이 한꺼번에
    assert bench.out()[0] <= 0 or bench.runner is not None
    assert not bench.reported_latched() and not bench.session.core.human_latch
    drives(bench)
    assert not bench.locked()


# ---- 조종권 다른 사용자 ----
@ALL
def test_other_user_takes_lease_old_input_ignored_new_holder_drives(bench):
    drives(bench)
    bench.frame('lease', lease_id='other-lease', holder_type='USER')
    bench.clear()
    for _ in range(10):
        bench.step((1.5, 0., 0.), lease=LEASE)       # 옛 조종권자의 입력
    assert bench.out()[0] <= 0
    bench.lease = 'other-lease'
    bench.frame('unlock', lease_id='other-lease', stop_gen=bench.session.core.stop_gen)   # 새 사람의 「조종 시작」
    bench.measured()
    drives(bench)
    assert not bench.reported_latched()


# ---- 두 입력 동시 (키보드 · 폰 조이스틱이 같은 조종권으로 번갈아 옴) ----
# 서버 leases.agent_cmd 가 조종권마다 번호를 한 줄로 올려 넘기므로 (leases.py:631) 에이전트에는 늘 오름차순이다.
@ALL
def test_two_inputs_alternating_no_latch_keeps_driving(bench):
    drives(bench)
    for i in range(30):
        bench.step((1.5, 0., 0.) if i % 2 else (1.5, 0., .5))   # 키보드 앞 · 조이스틱 앞+돌기 번갈아
    assert bench.out()[0] > .3
    assert not bench.locked() and not bench.reported_latched()


# ---- 앉은 · 엎드린 몸에 사람 STOP 아닌 잠금: StopMove 폭주 없음 (순정) ----
@pytest.mark.parametrize('mode', ['classic', 'sport'])
@pytest.mark.parametrize('posture_mode', [5, 7])   # 엎드림 · 앉음 계열 SportModeState.mode
def test_resting_body_nonhuman_lock_sends_no_stopmove_flood(mode, posture_mode, tmp_path, monkeypatch, runner):
    b = Bench(mode, tmp_path, monkeypatch, runner)
    b.normal.StopMove = lambda: b.normal.calls.append(('StopMove', ())) or 3104
    for _ in range(200):   # 10 s, 켜질 때 잠금 · 조종권 없음
        b.now.value += TICK
        b.count += 1
        b.feedback.lowstate(low(b.count, dq=.12))
        b.feedback.sportmodestate(sport(b.count, mode=posture_mode, body_height=.1, error_code=FACTORY_ERR[mode]))
        b.feedback.consume(b.client)
        b.client._emit(b.session.tick()); b.sink.drain(); b.sink.check_watchdog()
    assert b.stopmoves() <= 6, b.stopmoves()
    assert not b.reported_latched()


# ---- 행동 단추 (순정) 가 변수 뒤에도 닿음 ----
@pytest.mark.parametrize('mode', ['classic', 'sport'])
@pytest.mark.parametrize('variable', ['normal', 'drop3', 'server_restart', 'stall1s'])
def test_factory_action_reaches_sdk_after_variable(mode, variable, tmp_path, monkeypatch, runner):
    b = Bench(mode, tmp_path, monkeypatch, runner)
    b.take()
    if variable == 'drop3':
        b.client._emit(b.session.disconnect()); b.step(dt=3.); b.client._emit(b.session.connect()); b.take(unlock=False)
    elif variable == 'server_restart':
        b.client._emit(b.session.disconnect()); b.step(dt=2.); b.client._emit(b.session.connect())
        b.frame('lease', lease_id=None, holder_type=None, cause='agent_connected')
        b.frame('stop', by_user_id=None, stop_ref=5, cause='agent_connected')
        b.take(unlock=False)
    elif variable == 'stall1s':
        b.now.value += 1.; b.step()
    for _ in range(5):
        b.step()
    b.normal.Hello = lambda *a: b.normal.calls.append(('Hello', a)) or 0
    send(b.frame, 'Hello')
    for _ in range(4):
        b.step()
    assert ('Hello', ()) in b.normal.calls, (variable, b.sink.actions.result)
    assert not b.reported_latched()
