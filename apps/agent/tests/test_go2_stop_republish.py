"""실기 잠금 중 정지 재발행 고리 (LINK-CHAIN-1201 L5 · mai 03:57).

12/01 03:51~03:53 실기 Go2 X: Classic (error_code 2010) 에서는 피드백의 stop_requested 가 서지 않아
Core.want_stop_pub 이 잠긴 동안 늘 참이었고, 정지 명령이 매 틱 다시 나가 StopMove 3104 (순정 시간 초과)
기록이 10 초에 35~67 줄 남았다.
- T6: 실기 (Core.physical) 잠금 중 측정 정지 (body_still) 가 1 s 이어지면 재발행을 멈춘다. 기록 1 줄. 다시 움직이면 재개.
- T7: StopMove 3104 가 되풀이되면 5 회 뒤부터 그 길의 재시도 간격을 1 s 이상으로, 기록 줄 수도 줄인다.
- T9: 시뮬 길 (physical 아님) 은 st.stop_requested 로만 멈춘다 (지금 그대로).
가짜 SDK · 시계만.
"""
import logging
from types import SimpleNamespace

from foothold_agent.go2_direct.sink import Go2Sink
from foothold_agent.safety.core import Core, SCHEMA
from test_go2_direct import Clock, FakeSport


def core_at(physical):
    t = [0.0]
    c = Core(now=lambda: t[0])
    c.physical = physical
    return t, c


def state(c, *, stop=False, still=True):
    return c.on_state({'schema': SCHEMA, 'episode': 0, 'stop_requested': stop, 'reset_in_progress': False,
                       'policy_running': True, 'sim_t': None, 'body_still': still, 'fallen': False})


def run(t, c, seconds, **kw):
    for _ in range(round(seconds / .05)):
        t[0] += .05
        state(c, **kw)


def test_t6_physical_latched_still_one_second_stops_republish_once(caplog):
    t, c = core_at(True)
    c.stop('server STOP')
    caplog.clear()
    run(t, c, .9)
    assert c.want_stop_pub()           # 1 s 전에는 다시 보낸다
    run(t, c, .2)
    assert not c.want_stop_pub()       # 측정 정지 1 s: 재발행 멈춤
    run(t, c, 2.)
    assert not c.want_stop_pub()
    quiet = [r for r in caplog.records if 'GO2_STOP_QUIET' in r.getMessage()]
    assert len(quiet) == 1, [r.getMessage() for r in caplog.records]
    run(t, c, .1, still=False)          # 다시 움직임: 재발행
    assert c.want_stop_pub()
    run(t, c, .5)
    assert c.want_stop_pub()           # 정지가 다시 1 s 이어질 때까지
    c.stop('server STOP')              # 새 잠금 세대도 처음부터
    run(t, c, .5)
    assert c.want_stop_pub()


def test_t9_simulation_path_unchanged():
    t, c = core_at(False)
    c.stop('server STOP')
    run(t, c, 3.)                      # body_still 이어져도 시뮬은 stop_requested 로만
    assert c.want_stop_pub()
    state(c, stop=True)
    assert not c.want_stop_pub()


class TimeoutSport(FakeSport):
    def StopMove(self):
        self.calls.append(('StopMove', ()))
        return 3104


def test_t7_repeated_3104_backs_off_after_five_and_limits_lines(caplog):
    clock = Clock()
    normal, emergency = TimeoutSport(), TimeoutSport()
    sink = Go2Sink(normal, emergency, now=clock, offline_test_mode=True)
    sink.select_source('phone')
    sink.drain()
    stamps = {id(normal): [], id(emergency): []}
    def timed(client):
        original = client.StopMove
        def call():
            stamps[id(client)].append(clock())
            return original()
        client.StopMove = call
    timed(normal); timed(emergency)
    caplog.set_level(logging.WARNING)
    caplog.clear()
    for _ in range(200):               # 10 s, 잠긴 채 정지 요청이 매 틱 온다 (Core 재발행)
        clock.value += .05
        # 실기처럼 Core 의 같은 잠금 세대 (stop_gen) 를 단 정지가 매 틱 온다
        sink.apply(SimpleNamespace(kind='stop', stop_generation=7), source='phone', operator_stop=True)
        sink.check_watchdog()
        sink.drain()
    for lane in (normal, emergency):
        at = stamps[id(lane)]
        assert len(at) >= 6, at
        gaps = [b - a for a, b in zip(at, at[1:])]
        assert all(gap >= 1. - 1e-9 for gap in gaps[5:]), gaps   # 5 회 뒤부터 1 s 이상
        assert len(at) <= 5 + 10, len(at)
    lines = [r.getMessage() for r in caplog.records
             if r.getMessage().startswith(('GO2_STOP_RESULT', 'GO2_EMERGENCY_OUTPUT_FAILED'))]
    assert len(lines) <= 30, len(lines)   # 예전: 10 초에 35~67 줄 (실기 03:51)


def test_go2_drive_session_core_is_physical():
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.go2_direct.server import DriveSession
    from foothold_agent.link.session import Session
    assert DriveSession(Feedback('1234-5678', now=Clock()), now=Clock()).core.physical is True
    assert Session(identity={}).core.physical is False   # 시뮬 · 서버 길은 그대로
