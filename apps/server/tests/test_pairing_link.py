"""PC 실기 로봇 추가 · 폰 앱 짝 맺기 세션 (wifilink-1202 · 조정 14:57 · 시안 4차).

PC 가 세션을 만들고 앱 열기 QR 의 합류 코드로 같은 사람의 폰이 합류한다. 폰은 찾은 망을 올리고, 어느 쪽이든 망을 고르면
상대가 본다. 비밀번호는 URL 조각의 일회용 키로 봉한 덩어리로만 중계되고, 서버의 DB · 로그 · 응답 어디에도 평문이 없다.
"""
import base64
import hashlib
import hmac
import json
import logging
import os
from uuid import uuid4

from sqlalchemy import create_engine, text

from .test_pairing_offer import P
from .test_realtime import app_token

PSK = 'plain-text-psk-6f1d0c2b'


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


def seal(key: bytes, by: str, plain: dict) -> dict:
    """웹 apps/web/src/seal.ts 와 같은 봉하기 (시험용 사본)."""
    data = json.dumps(plain).encode()
    nonce = os.urandom(16)
    stream = b''.join(hmac.new(key, b'fh-link-enc' + nonce + i.to_bytes(4, 'big'), hashlib.sha256).digest()
                      for i in range((len(data) + 31) // 32))
    sealed = bytes(a ^ b for a, b in zip(data, stream))
    mac = hmac.new(key, b'fh-link-mac' + by.encode() + nonce + sealed, hashlib.sha256).digest()
    return {'by': by, 'nonce': b64(nonce), 'data': b64(sealed), 'mac': b64(mac)}


def create(client, auth):
    response = client.post(P + '/pairing/link', headers=auth)
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


def join(client, auth, code):
    return client.post(P + '/pairing/link/join', headers=auth, json={'code': code})


def get(client, auth, link_id):
    return client.get(P + f'/pairing/link/{link_id}', headers=auth)


def patch(client, auth, link_id, **body):
    return client.patch(P + f'/pairing/link/{link_id}', headers=auth, json=body)


NETS = [{'ssid': '현장-WiFi', 'signal': 96, 'locked': True}, {'ssid': '방문자-WiFi', 'signal': 58, 'locked': True},
        {'ssid': '현장-WiFi', 'signal': 40, 'locked': True}, {'ssid': '창고-WiFi', 'signal': 74, 'locked': True}]


def test_phone_joins_and_both_sides_see_the_same_state(client):
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    assert made['step'] == 'PICK' and 'phone' not in made and len(made['code']) == 24
    joined = join(client, phone, made['code'])
    assert joined.status_code == 200, joined.text
    assert 'code' not in joined.json() and joined.json()['phone']['label']
    # 폰이 찾은 망: 같은 이름은 센 신호 하나로, 신호 순
    seen = patch(client, phone, made['link_id'], networks=NETS).json()
    assert [(n['ssid'], n['signal']) for n in seen['networks']] == [('현장-WiFi', 96), ('창고-WiFi', 74), ('방문자-WiFi', 58)]
    # PC 가 고르면 폰이 보고, 폰이 고르면 PC 가 본다
    assert patch(client, pc, made['link_id'], ssid='창고-WiFi').status_code == 200
    on_phone = get(client, phone, made['link_id']).json()
    assert (on_phone['ssid'], on_phone['ssid_by']) == ('창고-WiFi', 'PC')
    patch(client, phone, made['link_id'], ssid='현장-WiFi')
    on_pc = get(client, pc, made['link_id']).json()
    assert (on_pc['ssid'], on_pc['ssid_by'], on_pc['rev']) == ('현장-WiFi', 'PHONE', on_phone['rev'] + 1)


def test_sealed_password_is_relayed_opaque_and_never_stored_or_logged(client, migrated, caplog):
    caplog.set_level(logging.DEBUG)
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    join(client, phone, made['code'])
    key = os.urandom(32)  # 앱 열기 QR 의 # 뒤에만 있는 키: 서버로 보내지 않는다
    patch(client, pc, made['link_id'], ssid='현장-WiFi')
    offer = client.post(P + '/pairing/offer', headers=pc, json={'network': {'ssid': '현장-WiFi'}}).json()
    box = seal(key, 'PC', {'code': offer['code'], 'psk': PSK})
    sent = patch(client, pc, made['link_id'], offer_id=offer['offer_id'], sealed=box)
    assert sent.status_code == 200, sent.text
    got = get(client, phone, made['link_id']).json()
    assert got['step'] == 'QR' and got['offer_id'] == offer['offer_id'] and got['sealed'] == box
    # 폰은 키로 푼다 (서버 응답에서 키 없이 평문을 얻을 길이 없다)
    nonce, data = (base64.urlsafe_b64decode(got['sealed'][k] + '==') for k in ('nonce', 'data'))
    stream = hmac.new(key, b'fh-link-enc' + nonce + (0).to_bytes(4, 'big'), hashlib.sha256).digest()
    stream += hmac.new(key, b'fh-link-enc' + nonce + (1).to_bytes(4, 'big'), hashlib.sha256).digest()
    stream += hmac.new(key, b'fh-link-enc' + nonce + (2).to_bytes(4, 'big'), hashlib.sha256).digest()
    assert json.loads(bytes(a ^ b for a, b in zip(data, stream)))['psk'] == PSK
    # 서버 어디에도 평문 · 키가 없다: 응답 · 로그 · DB 전체
    assert PSK not in json.dumps(got) and PSK not in sent.text
    assert PSK not in caplog.text and b64(key) not in caplog.text
    engine = create_engine(migrated['migrate'])
    with engine.connect() as conn:
        tables = conn.execute(text("SELECT tablename FROM pg_tables WHERE schemaname='public'")).scalars().all()
        for table in tables:
            dump = conn.execute(text(f'SELECT COALESCE(string_agg(t::text, \'\n\'), \'\') FROM "{table}" t')).scalar()
            assert PSK not in dump and box['data'] not in dump and box['mac'] not in dump, table
    engine.dispose()


def test_plaintext_password_field_is_refused(client):
    pc = app_token(client)
    made = create(client, pc)
    for body in ({'psk': PSK}, {'password': PSK}, {'ssid': '현장-WiFi', 'psk': PSK}):
        response = patch(client, pc, made['link_id'], **body)
        assert response.status_code in (400, 422), response.text
    assert client.post(P + '/pairing/offer', headers=pc, json={'network': {'ssid': 'x', 'psk': PSK}}).status_code in (400, 422)


def test_changing_network_or_clear_drops_the_sealed_box(client):
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    join(client, phone, made['code'])
    patch(client, phone, made['link_id'], ssid='현장-WiFi')
    box = seal(os.urandom(32), 'PHONE', {'code': 'x' * 24, 'psk': PSK})
    assert patch(client, phone, made['link_id'], offer_id=str(uuid4()), sealed=box).json()['step'] == 'QR'
    cleared = patch(client, pc, made['link_id'], clear=True).json()
    assert cleared['step'] == 'PICK' and 'sealed' not in cleared and cleared['ssid'] == '현장-WiFi'
    patch(client, phone, made['link_id'], offer_id=str(uuid4()), sealed=box)
    moved = patch(client, pc, made['link_id'], ssid='창고-WiFi').json()
    assert moved['step'] == 'PICK' and 'sealed' not in moved and 'offer_id' not in moved


def test_only_the_two_sessions_of_the_same_user(client):
    pc, phone, third = app_token(client), app_token(client), app_token(client)
    made = create(client, pc)
    other = app_token(client, 'two')
    assert join(client, other, made['code']).status_code == 404          # 다른 사람
    assert join(client, pc, made['code']).status_code == 404             # 만든 PC 세션 자신
    assert join(client, phone, 'x' * 24).status_code == 404              # 틀린 코드
    assert get(client, phone, made['link_id']).status_code == 404        # 합류 전
    assert get(client, other, made['link_id']).status_code == 404
    assert join(client, phone, made['code']).status_code == 200
    assert get(client, third, made['link_id']).status_code == 404        # 합류하지 않은 같은 사람의 세 번째 세션
    assert patch(client, pc, made['link_id'], networks=NETS).status_code == 403   # 망 목록은 폰만
    assert patch(client, pc, made['link_id'], hotspot=True).status_code == 403
    box = seal(os.urandom(32), 'PHONE', {'code': 'x' * 24, 'psk': PSK})
    assert patch(client, pc, made['link_id'], offer_id=str(uuid4()), sealed=box).status_code == 409  # 망 먼저
    patch(client, pc, made['link_id'], ssid='현장-WiFi')
    assert patch(client, pc, made['link_id'], offer_id=str(uuid4()), sealed=box).status_code == 400  # 봉한 쪽 다름
    assert client.get(P + f'/pairing/link/{made["link_id"]}').status_code == 401
    # 새 세션은 앞 세션을 닫는다 · 닫기는 PC 만
    assert client.delete(P + f'/pairing/link/{made["link_id"]}', headers=phone).status_code == 404
    again = create(client, pc)
    assert get(client, pc, made['link_id']).status_code == 404
    assert client.delete(P + f'/pairing/link/{again["link_id"]}', headers=pc).status_code == 204
    assert get(client, pc, again['link_id']).status_code == 404


def test_hotspot_is_a_phone_choice(client):
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    join(client, phone, made['code'])
    seen = patch(client, phone, made['link_id'], hotspot=True, ssid='현장폰-핫스팟').json()
    assert seen['hotspot'] is True and (seen['ssid'], seen['ssid_by']) == ('현장폰-핫스팟', 'PHONE')
    assert get(client, pc, made['link_id']).json()['hotspot'] is True
    assert patch(client, pc, made['link_id'], hotspot=False, ssid='현장-WiFi').json()['hotspot'] is False


def test_sealed_box_expires_after_five_minutes(client, monkeypatch):
    from datetime import timedelta
    from apps.server.fh_server import pairing_link
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    join(client, phone, made['code'])
    patch(client, pc, made['link_id'], ssid='현장-WiFi')
    patch(client, pc, made['link_id'], offer_id=str(uuid4()), sealed=seal(os.urandom(32), 'PC', {'code': 'x' * 24, 'psk': PSK}))
    later = pairing_link.now() + timedelta(minutes=5, seconds=1)
    monkeypatch.setattr(pairing_link, 'now', lambda: later)
    gone = get(client, phone, made['link_id']).json()
    assert gone['step'] == 'PICK' and 'sealed' not in gone


def test_robot_id_moves_both_sides_and_drops_the_box(client):
    pc, phone = app_token(client), app_token(client)
    made = create(client, pc)
    join(client, phone, made['code'])
    patch(client, phone, made['link_id'], ssid='현장-WiFi')
    patch(client, phone, made['link_id'], offer_id=str(uuid4()), sealed=seal(os.urandom(32), 'PHONE', {'code': 'x' * 24, 'psk': PSK}))
    rid = str(uuid4())
    done = patch(client, pc, made['link_id'], robot_id=rid).json()
    assert done['robot_id'] == rid and 'sealed' not in done and done['step'] == 'PICK'
    assert get(client, phone, made['link_id']).json()['robot_id'] == rid
