"""One QR for field Wi-Fi + server pairing (wifiqr-1202): the server sees the SSID, never the password."""
import logging
from datetime import timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import PairingOffer, now
from foothold_agent.setup.pairing import build_setup_qr, parse_setup_qr
from .test_realtime import app_token

P = '/api/v1'
PSK = 'field-wifi-PW-7731'
SSID = '현장 Wi-Fi 2G'


def offer_with(client, auth, ssid=SSID):
    response = client.post(P + '/pairing/offer', headers=auth, json={'network': {'ssid': ssid}})
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


def test_offer_without_network_keeps_old_shape(client):
    made = client.post(P + '/pairing/offer', headers=app_token(client)).json()
    assert set(made) == {'offer_id', 'code', 'expires_at'}


def test_offer_returns_qr_fields_without_password(client):
    made = offer_with(client, app_token(client))
    assert made['setup'] == {'v': 1, 'scheme': 'foothold-setup:', 'code': made['code'], 'ssid': SSID}
    assert 'psk' not in str(made) and 'password' not in str(made)


def test_qr_round_trip_with_server_fields(client):
    made = offer_with(client, app_token(client))
    qr = build_setup_qr(made['setup'], server='https://app.example.invalid', psk=PSK)
    assert qr.startswith('foothold-setup:') and PSK not in qr  # encoded, not plain
    got = parse_setup_qr(qr)
    assert (got.server, got.code, got.ssid, got.psk) == ('https://app.example.invalid', made['code'], SSID, PSK)
    assert PSK not in repr(got)
    claimed = client.post(P + '/pairing/offer/claim', json={'code': got.code, 'robot_serial': '2234-5678'})
    assert claimed.status_code == 200


def test_password_sent_to_server_is_refused_and_never_stored_or_logged(client, caplog):
    own = app_token(client)
    caplog.set_level(logging.DEBUG)
    for body in ({'network': {'ssid': SSID, 'psk': PSK}}, {'network': {'ssid': SSID}, 'password': PSK}):
        refused = client.post(P + '/pairing/offer', headers=own, json=body)
        assert refused.status_code == 400 and PSK not in refused.text
    made = offer_with(client, own)
    qr = build_setup_qr(made['setup'], server='https://app.example.invalid', psk=PSK)
    client.post(P + '/pairing/offer/claim', json={'code': parse_setup_qr(qr).code, 'robot_serial': '2234-5678'})
    assert PSK not in caplog.text and qr not in caplog.text
    with DBSession(client.app.state.engine) as db:
        for table in ('pairing_offers', 'pairings'):
            dump = db.execute(text(f'SELECT CAST(t AS text) FROM {table} t')).scalars().all()
            assert PSK not in ' '.join(dump)
            assert SSID not in ' '.join(dump)  # SSID is echoed only; nothing new stored


def test_bad_ssid_refused(client):
    own = app_token(client)
    for ssid in ('', 'x' * 33, 'a\x00b', '가' * 11, '-x'):  # 33 bytes UTF-8
        assert client.post(P + '/pairing/offer', headers=own, json={'network': {'ssid': ssid}}).status_code == 400


def test_setup_code_single_use_and_expires(client):
    own = app_token(client)
    made = offer_with(client, own)
    claim = lambda s: client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': s})
    assert claim('2234-5678').status_code == 200
    assert claim('3234-5678').status_code == 404
    late = offer_with(client, own)
    expires = now() + timedelta(minutes=5)
    with DBSession(client.app.state.engine) as db:
        row = db.get(PairingOffer, UUID(late['offer_id']))
        assert abs((row.expires_at - expires).total_seconds()) < 5
        row.expires_at = now() - timedelta(seconds=1)
        db.commit()
    assert client.post(P + '/pairing/offer/claim', json={'code': late['code'], 'robot_serial': '2234-5678'}).status_code == 404


# Added scope (coordinator 1202): progress the app polls on GET /pairing/offer/{id} + failure reason codes.
def wifi(client, code, stage, reason=None):
    body = {'code': code, 'stage': stage, **({'reason': reason} if reason else {})}
    return client.post(P + '/pairing/offer/wifi', json=body)


def seen(client, auth, offer_id):
    got = client.get(P + f'/pairing/offer/{offer_id}', headers=auth).json()
    return got['wifi_stage'], got['wifi_reason']


def test_status_starts_without_wifi_progress(client):
    own = app_token(client)
    made = offer_with(client, own)
    assert seen(client, own, made['offer_id']) == (None, None)


def test_robot_reports_switching_joined_and_app_sees_it(client):
    own = app_token(client)
    made = offer_with(client, own)
    assert wifi(client, made['code'], 'SWITCHING').status_code == 204
    assert seen(client, own, made['offer_id']) == ('SWITCHING', None)
    assert wifi(client, made['code'], 'JOINED').status_code == 204
    assert seen(client, own, made['offer_id']) == ('JOINED', None)
    # Reporting never consumes the single-use code.
    assert client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': '2234-5678'}).status_code == 200


def test_returned_needs_reason_and_reason_only_with_returned(client):
    own = app_token(client)
    made = offer_with(client, own)
    assert wifi(client, made['code'], 'RETURNED').status_code == 400
    assert wifi(client, made['code'], 'JOINED', 'TIMEOUT').status_code == 400
    assert wifi(client, made['code'], 'RETURNED', 'NOT_A_CODE').status_code == 400
    assert wifi(client, made['code'], 'RETURNED', 'AUTH_FAILED').status_code == 204
    assert seen(client, own, made['offer_id']) == ('RETURNED', 'AUTH_FAILED')


def test_report_with_unknown_or_expired_code_refused(client):
    own = app_token(client)
    assert wifi(client, 'Z' * 24, 'SWITCHING').status_code == 404
    made = offer_with(client, own)
    with DBSession(client.app.state.engine) as db:
        db.get(PairingOffer, UUID(made['offer_id'])).expires_at = now() - timedelta(seconds=1)
        db.commit()
    assert wifi(client, made['code'], 'SWITCHING').status_code == 404
    assert seen(client, own, made['offer_id']) == (None, 'QR_EXPIRED')


def test_claim_expired_and_reused_leave_reason_for_app(client):
    own = app_token(client)
    made = offer_with(client, own)
    claim = lambda s: client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': s})
    assert claim('2234-5678').status_code == 200
    again = claim('3234-5678')
    assert again.status_code == 404 and 'REUSED' not in again.text  # robot side learns nothing extra
    got = client.get(P + f'/pairing/offer/{made["offer_id"]}', headers=own).json()
    assert got['state'] == 'READ' and got['robot_serial'] == '2234-5678' and got['wifi_reason'] == 'QR_REUSED'
    late = offer_with(client, own)
    with DBSession(client.app.state.engine) as db:
        db.get(PairingOffer, UUID(late['offer_id'])).expires_at = now() - timedelta(seconds=1)
        db.commit()
    assert client.post(P + '/pairing/offer/claim', json={'code': late['code'], 'robot_serial': '2234-5678'}).status_code == 404
    assert seen(client, own, late['offer_id']) == (None, 'QR_EXPIRED')


def test_report_cannot_overwrite_paired_or_expired_offer(client, seeded):
    own = app_token(client)
    made = offer_with(client, own)
    claimed = client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': '2234-5678'}).json()
    assert wifi(client, made['code'], 'JOINED').status_code == 204
    confirmed = client.post(P + f'/pairing/{claimed["pairing_id"]}/confirm', headers=own, json={'name': 'QR 기체'})
    assert confirmed.status_code == 200, confirmed.text
    assert wifi(client, made['code'], 'RETURNED', 'TIMEOUT').status_code == 404
    got = client.get(P + f'/pairing/offer/{made["offer_id"]}', headers=own).json()
    assert got['state'] == 'PAIRED' and (got['wifi_stage'], got['wifi_reason']) == ('JOINED', None)
    gone = offer_with(client, own)
    with DBSession(client.app.state.engine) as db:
        row = db.get(PairingOffer, UUID(gone['offer_id']))
        row.state, row.wifi_stage = 'EXPIRED', 'SWITCHING'
        db.commit()
    assert wifi(client, gone['code'], 'JOINED').status_code == 404
    with DBSession(client.app.state.engine) as db:
        assert db.get(PairingOffer, UUID(gone['offer_id'])).wifi_stage == 'SWITCHING'


def test_report_rate_limited_on_its_own_lane(client):
    own = app_token(client)
    made = offer_with(client, own)
    codes = [wifi(client, 'Q' * 24, 'SWITCHING').status_code for _ in range(21)]
    assert codes[:20] == [404] * 20 and codes[20] == 429
    # Progress reports do not use up the claim lane (coordinator N1).
    assert client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': '2234-5678'}).status_code == 200
