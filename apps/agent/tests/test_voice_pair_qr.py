"""음성 「Hey Foothold, QR 등록」 (팀장 18:59 · OWNER-1859): 로봇이 QR 읽기 대기로 간다.

몸은 움직이지 않는다 (조종권 · 정지 잠김 · 임무와 상관없이 대기만 켠다). 대기는 PAIR_QR_WAIT_S 동안이고, 서버로 가는
상태 (Observer._state) 의 pairing_qr = {state: WAITING, left_s} 로 화면에 보인다. 끝나면 null.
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
    state = Observer(h.hub)._state()['pairing_qr']
    assert state == {'state': 'WAITING', 'left_s': A.PAIR_QR_WAIT_S}
    assert voice_events(h)[-1]['outcome'] == 'qr_wait'
    assert voice_events(h)[-1]['reason'].startswith('「QR 등록」 → QR 등록')


def test_qr_wait_ends_after_its_time(h):
    a = actor(h)
    run(h, a.execute(PAIR))
    h.clock.t += A.PAIR_QR_WAIT_S - 10
    assert Observer(h.hub)._state()['pairing_qr']['left_s'] == 10
    h.clock.t += 10
    assert Observer(h.hub)._state().get('pairing_qr') is None


def test_no_qr_wait_by_default(h):
    assert Observer(h.hub)._state().get('pairing_qr') is None


def test_pair_qr_works_even_while_someone_drives(h):
    peer, _ = h.moving()
    a = actor(h)
    assert run(h, a.execute(PAIR)) == 'qr_wait'
    assert h.hub.owner is peer  # 그 사람은 계속 조종한다
