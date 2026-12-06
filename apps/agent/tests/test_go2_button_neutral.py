"""Go2 X 12/06 15:26: 리모컨을 쓴 뒤 앱 영점 cmd 가 서버에서 버려지면 「손 뗌 한 번」 기다림이 풀리지 않아
앱 동작 단추가 「움직이는 중」 (MOVING) 으로 거절됐다. 조종권자의 동작 단추 자체를 손 뗌으로 친다."""
from test_go2_actions import send
from test_go2_server_drive import rig


def test_action_button_counts_as_operator_neutral_after_remote():
    _, sink, normal, _, session, _, measured, frame = rig()
    assert not session.core.latch
    calls = []
    normal.Hello = lambda: calls.append('Hello') or 0
    sink._wait_operator_neutral = True   # 리모컨을 쓴 뒤 (sink._remote_active 가 세움)
    send(frame, 'Hello')
    sink.drain()
    assert sink.actions.result['code'] != 'MOVING' and calls == ['Hello']
    assert sink._wait_operator_neutral is False


def test_other_lease_button_does_not_clear_wait():
    _, sink, normal, _, session, _, measured, frame = rig()
    assert not session.core.latch
    normal.Hello = lambda: 0
    sink._wait_operator_neutral = True
    send(frame, 'Hello', lease_id='other-lease')
    assert sink._wait_operator_neutral is True
