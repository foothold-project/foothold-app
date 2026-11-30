"""로봇 추가 QR · 폰으로 보내기 (팀장 18:59 · OWNER-1859 「PC 에서 시작」).

PC 가 QR (POST /pairing/offer) 을 만들고 「폰으로 보내기」 를 누르면, 서버는 같은 사람의 다른 연결 (다른 로그인 세션,
보통 폰 앱) 에 실시간 프레임 pairing_qr 로 같은 코드를 보낸다. 로봇이 폰 화면 QR 을 읽으면 그 뒤는 지금 흐름 그대로:
GET /pairing/offer/{offer_id} 는 만든 사람의 것이라 PC · 폰 둘 다 PAIRED 와 robot_id 를 본다.
코드는 경로가 아닌 본문으로 받는다 (주소 기록에 남지 않게). 코드는 해시로만 맞춰 본다.
"""
from uuid import uuid4

from .test_pairing_offer import P, offer, robot_claim, status
from .test_realtime import app_token, receive, screen


def send_to_phone(client, auth, offer_id, code):
    return client.post(P + f'/pairing/offer/{offer_id}/send-to-phone', headers=auth, json={'code': code})


def test_pc_qr_goes_to_the_same_users_other_connection(client):
    pc, phone = app_token(client), app_token(client)
    made = offer(client, pc)
    with screen(client, phone) as on_phone, screen(client, pc) as on_pc:
        sent = send_to_phone(client, pc, made['offer_id'], made['code'])
        assert sent.status_code == 200, sent.text
        assert sent.json() == {'delivered': 1}
        frame = receive(on_phone, 'pairing_qr')
        assert (frame['offer_id'], frame['code'], frame['expires_at']) == (made['offer_id'], made['code'],
                                                                          made['expires_at'])
        # The PC's own session gets nothing (it already shows the QR).
        try:
            receive(on_pc, 'pairing_qr', timeout=.3)
            raise AssertionError('the sending session must not receive its own QR')
        except TimeoutError:
            pass


def test_no_other_connection_reports_zero(client):
    pc = app_token(client)
    made = offer(client, pc)
    assert send_to_phone(client, pc, made['offer_id'], made['code']).json() == {'delivered': 0}


def test_wrong_code_other_user_or_used_offer_is_refused(client):
    pc = app_token(client)
    made = offer(client, pc)
    assert send_to_phone(client, pc, made['offer_id'], 'x' * len(made['code'])).status_code == 404
    assert send_to_phone(client, pc, str(uuid4()), made['code']).status_code == 404
    other = app_token(client, 'two')
    assert send_to_phone(client, other, made['offer_id'], made['code']).status_code in (403, 404)
    assert robot_claim(client, made['code']).status_code == 200  # the robot read it: no longer WAITING
    assert send_to_phone(client, pc, made['offer_id'], made['code']).status_code == 404
    assert status(client, pc, made['offer_id']).json()['state'] == 'READ'


def test_requires_login(client):
    made = offer(client, app_token(client))
    assert send_to_phone(client, {}, made['offer_id'], made['code']).status_code == 401
