"""12/06 05:10 실기 정지 폭주 (조정 세션 msg_c0eaf2ba75ba): 에이전트를 멈춘 뒤에도 리모컨이 안 먹었고 몸 재전원 뒤에야 살아났다.
사람 STOP 이 아닌 잠금에서 StopMove 가 3104 (RPC 시간 초과) 로 끝없이 재발행된 길로 본다.

1) 사람 STOP 이 아닌 잠금 · 앱 움직임 없음 · 앉음 · 엎드림: StopMove 를 한 번도 내지 않는다.
2) 사람 STOP 이 아닌 잠금 재발행: 같은 세대 길마다 NONHUMAN_STOP_MAX 번 상한 · 첫 실패 (3104) 에서 멈춤 · 사건 한 줄.
3) 앉음 · 엎드림은 관절 떨림이 아니라 몸통 각속도 · 속도로 정지를 본다.
4) 사람 STOP 이 아니면 앉음 · 엎드림의 같은 세대 재발행은 먼저 보낸 길만 (두 길이 같은 StopMove 를 겹쳐 되풀이하지 않음).
   새 세대의 첫 StopMove 는 두 길 한 번씩 (한 길이 막혀도 다른 길이 닿게 · test_go2_standing_stop 규칙).
사람 STOP (앱 · 음성) 은 지금 그대로 두 길 모두 낸다 (test_go2_remote_quiet 의 explicit stop 시험).
"""
import foothold_agent.go2_direct.sink as sink_mod
from foothold_agent.go2_direct.sink import STOP_BACKOFF_S

NONHUMAN_STOP_MAX = getattr(sink_mod, 'NONHUMAN_STOP_MAX', 3)   # 고침을 뺀 판에서도 모아 돌리도록
from test_go2_direct import FakeSport
from test_go2_remote_quiet import sample
from test_go2_server_drive import hold_for, rig


class Timeout3104(FakeSport):
    def StopMove(self):
        self.calls.append(('StopMove', ()))
        return 3104   # 순정 RPC 응답 시간 초과 (actions.py TIMEOUT)


def stops(client):
    return sum(1 for name, _ in client.calls if name == 'StopMove')


def run(now, sink, session, client, seq0, n, step=STOP_BACKOFF_S, **values):
    for seq in range(seq0, seq0+n):
        now.value += step
        sample(session.feedback, client, seq, dq=.155, **values)   # 떨림이 있어 관절 기준 정지 확인은 서지 않음
        client._emit(session.tick())
        sink.check_watchdog()
        sink.drain()


def test_nonhuman_latch_on_a_sitting_body_without_app_motion_sends_no_stopmove():
    now, sink, normal, emergency, session, client, _, frame = rig()
    run(now, sink, session, client, 100, 10, step=.05, mode=10)   # 손 리모컨으로 앉힌 몸 (떨림 0.155)
    normal.calls.clear(); emergency.calls.clear()
    session.core.stop('startup')
    assert sink._lying_or_sitting(sink._posture_sample())
    run(now, sink, session, client, 200, 40, step=.05, mode=10)
    assert stops(normal) == 0 and stops(emergency) == 0   # Move(0) 은 지금 규칙 그대로 · StopMove 는 0


def test_nonhuman_stop_gives_up_after_first_3104_and_logs_once(caplog):
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.])
    sink.drain()
    hold_for(now, sink, session, measured, frame, [1.5, 0., 0.], .5)   # 앱 움직임이 있어 정지 RPC 를 낼 자리
    assert any(name == 'Move' and v[0] > 0 for name, v in normal.calls)
    normal.calls.clear(); emergency.calls.clear()
    normal.__class__ = emergency.__class__ = Timeout3104
    session.core.stop('identity changed')
    run(now, sink, session, client, 200, 30)
    assert stops(normal) + stops(emergency) <= 2   # 새 세대 첫 번은 두 길 한 번씩 · 첫 3104 뒤 재발행 없음
    assert caplog.text.count('GO2_STOP_GAVE_UP') == 1


def test_nonhuman_stop_is_capped_even_when_rpc_succeeds():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.5, 0., 0.])
    sink.drain()
    hold_for(now, sink, session, measured, frame, [1.5, 0., 0.], .5)
    normal.calls.clear(); emergency.calls.clear()
    session.core.stop('identity changed')
    run(now, sink, session, client, 200, 30, velocity=(.3, 0., 0.))   # 몸이 계속 움직이는 표본: 정지 확인이 서지 않음
    assert stops(normal) <= NONHUMAN_STOP_MAX and stops(emergency) <= NONHUMAN_STOP_MAX   # 길마다 상한


def test_sitting_stop_is_judged_by_body_rates_not_joint_jitter():
    now, sink, normal, emergency, session, client, _, frame = rig()
    for seq in range(50, 60):
        now.value += .05
        sample(session.feedback, client, seq, dq=.155, mode=10)
    current = sink._posture_sample()
    assert sink._lying_or_sitting(current) and not current['still']   # 관절 떨림 0.155 > 0.10
    assert current['body_still'] and sink._resting_for_stop(current)
