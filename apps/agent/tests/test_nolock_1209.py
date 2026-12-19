"""팀장 12/09 01:53 「에이전트 잠금 없앰」. 실기 5898 s (d3520976a 설치 뒤): low_rx 231 ms 한 번에 nic_check_failed → revoke 가
조종권을 거두고 (control-end) 출력을 닫아, 26 s 뒤 새 승인이 와도 「조종 시작」 다시 전까지 방향키 · 엎드리기가 안 됐다.
이제 신호가 늦거나 끊긴 까닭은 출력만 그 순간 거두고 조종권 · 승인을 두어, 확인이 돌아오면 출력을 다시 만들고 안쪽 잠금을
사람 손 없이 푼다."""
import pytest

from test_setup_identity_transient import _grace_rig, _recovered, _activate


@pytest.mark.parametrize('cause', ['nic_check_failed', 'nic_check_delayed'])
def test_nic_gap_keeps_lease_and_resumes_without_control_start(cause):
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    assert session.lease_id == 'lease-1'
    gate.nic_matches = lambda: False
    gate.nic_cause = lambda: cause
    assert not gate.allowed() and gate.active is None            # 그 순간 출력만 거둠
    assert session.lease_id == 'lease-1' and session.lease_confirmed   # 조종권 그대로 (control-end 없음)
    assert not session.core.human_latch and not session._reported_latch()   # 화면에 잠금으로 알리지 않음
    assert gate.rearm is not None and not gate.body_hold
    gate.nic_matches = lambda: True
    _recovered(clock, inputs, identity)
    _activate(gate)
    assert gate.active is not None                               # 새 승인 없이 곧 다시 붙음
    state = session._state()
    assert state.get('field_gate_cause') != 'body_link_revoked'
    frame = session._auto_unlock_frame()                         # 「조종 시작」 다시 없이 안쪽 풀기
    assert frame is not None and frame['lease_id'] == 'lease-1'


def test_other_robot_evidence_still_revokes_lease():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    session.receive({'t': 'lease', 'lease_id': 'lease-1', 'holder_type': 'USER'})
    inputs.identity = lambda: 'different'
    assert not gate.allowed()
    assert session.lease_id is None


def _stand_and_drive(code):
    from test_stock_classic_final9c import Replay
    r = Replay(code=code)
    # 실기는 순정 Sports error_code 100 을 승인 설정 (FH_GO2_ACCEPT_ERROR_CODES) 으로 걷게 둔다. 시험 rig 는 비어 있어 같게 맞춤
    r.session.feedback.accept_error_codes = frozenset({100})
    r.frame('unlock', lease_id='fake-lease', stop_gen=r.session.core.stop_gen)
    r.go(.25)
    r.code, r.height = 1001, .07     # 엎드림
    r.go(.5)
    r.frame('posture', request_id='up-1', lease_id='fake-lease', action='stand_up')
    r.go(.2)
    assert any(c[0] == 'StandUp' for c in r.calls), r.calls
    r.code, r.height = 1002, .30
    r.go(.3)
    r.code = code                    # 순정 일어섬 끝 (Classic 2010 · Sports 100)
    r.go(1.0)
    r.normal.calls.clear()
    for seq in range(1, 10):         # 일어선 바로 뒤 방향키 (누른 채, 손 뗌 없이)
        r.frame('cmd', lease_id='fake-lease', seq=seq, axes=[1.5, 0., 0.]); r.go(.05)
    moves = [c[1] for c in r.normal.calls if c[0] == 'Move']
    assert any(m[0] > 0 for m in moves), (moves, r.session.core.reason, r.session.core.latch_cause, r.sink.movement_reason())
    return r


@pytest.mark.parametrize('code', [2010, 100])
def test_stand_up_then_arrow_moves_at_once(code):
    r = _stand_and_drive(code)
    assert not r.session._reported_latch()


def test_sports_drive_then_lie_down():
    r = _stand_and_drive(100)
    r.go(.5)
    r.frame('posture', request_id='down-1', lease_id='fake-lease', action='stand_down')
    r.go(1.0)
    assert any(c[0] == 'StandDown' for c in r.calls), r.calls[-10:]
