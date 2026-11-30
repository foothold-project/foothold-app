"""음성 「Hey Foothold, QR 등록」 (팀장 18:59 · OWNER-1859): 로봇이 QR 읽기 대기로 간다.

몸은 움직이지 않는다 (조종권 · 정지 잠김 · 임무와 상관없이 대기만 켠다). 대기는 PAIR_QR_WAIT_S 동안이고, 서버로 가는
상태 (Observer._state) 의 qr_wait = {state: WAITING, left_s} 로 화면에 보인다. 끝나면 null.
앞 카메라로 QR 을 실제로 읽는 길 (setup/pairing.read_offer_qr_from_front_camera) 은 아직 없다 (현장 확인 먼저).
"""
from foothold_agent.phone.observer import Observer
from foothold_agent.voice import actor as A

from test_voice_wake import actor, h, moved, run, voice_events  # noqa: F401


PAIR = {'transcript': 'QR 등록', 'command': 'pair_qr'}


def test_pair_qr_puts_the_robot_into_qr_wait_without_moving(h):
    a = actor(h)
    before = len(h.outputs)
    assert run(h, a.execute(PAIR)) == 'qr_wait'
    assert not moved(h, before) and h.hub.owner is None
    state = Observer(h.hub)._state()['qr_wait']
    assert state == {'state': 'WAITING', 'left_s': A.PAIR_QR_WAIT_S}
    assert voice_events(h)[-1]['outcome'] == 'qr_wait'
    assert voice_events(h)[-1]['reason'].startswith('음성으로 QR 등록 대기 켬 · ') and voice_events(h)[-1]['reason'].endswith('들은 말 QR 등록')


def test_qr_wait_ends_after_its_time(h):
    a = actor(h)
    run(h, a.execute(PAIR))
    h.clock.t += A.PAIR_QR_WAIT_S - 10
    assert Observer(h.hub)._state()['qr_wait']['left_s'] == 10
    h.clock.t += 10
    assert Observer(h.hub)._state().get('qr_wait') is None


def test_no_qr_wait_by_default(h):
    assert Observer(h.hub)._state().get('qr_wait') is None


def test_pair_qr_works_even_while_someone_drives(h):
    peer, _ = h.moving()
    a = actor(h)
    assert run(h, a.execute(PAIR)) == 'qr_wait'
    assert h.hub.owner is peer  # 그 사람은 계속 조종한다


def test_reply_does_not_promise_a_camera_read(h):
    """reviewer U4 (20:58): 돌고 있는 에이전트에는 QR 을 읽는 곳이 없다. 답 문구 · 소리가 읽기나 성공을 약속하지 않는다.
    대기만 켰다고 말하고 앱의 로봇 추가 화면으로 보낸다. 소리는 done 이 아니라 refused (할 수 없는 일을 들었을 때와 같음)."""
    from foothold_agent.voice.runner import REPLY
    text = A.QR_WAIT_KO
    assert not any(word in text for word in ('보여 주세요', '보여주세요', '읽습니다', '읽어요', '읽을게'))
    assert '아직 없' in text and '앱' in text and '로봇 추가' in text
    assert REPLY['qr_wait'] != 'done'
    a = actor(h)
    run(h, a.execute(PAIR))
    reason = voice_events(h)[-1]['reason']
    assert '카메라에' not in reason and '아직 없' in reason
