"""DB request slots under a stalled pool (12/03 8830): bounded wait, and no work for a read whose
client has already gone (uvicorn does not cancel the handler when the client disconnects)."""
import threading
import time

from sqlalchemy import create_engine, text

from apps.server.fh_server import api
from .conftest import login

SLOTS = 6
HOLD = 'LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE'  # every authenticated request reads sessions first


def test_waiting_read_gets_503_when_all_slots_stay_busy(client, seeded, monkeypatch):
    monkeypatch.setattr(api, 'DB_SLOT_WAIT', .3)
    assert login(client).status_code == 200
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with engine.connect() as blocker:
            blocker.execute(text(HOLD))
            held = [threading.Thread(target=client.get, args=('/api/v1/me',), daemon=True) for _ in range(SLOTS)]
            for thread in held:
                thread.start()
            time.sleep(.5)  # six requests now hold every slot, waiting on the lock
            started = time.monotonic()
            response = client.get('/api/v1/me')
            elapsed = time.monotonic() - started
            blocker.rollback()
        for thread in held:
            thread.join(10)
    finally:
        engine.dispose()
    assert response.status_code == 503 and response.json()['error']['code'] == 'SERVER_BUSY'
    assert elapsed < 2
    assert client.get('/api/v1/me').status_code == 200  # slots came back


def test_read_whose_client_left_gets_no_db_work(client):
    access = client.post('/api/v1/auth/login', json={'username': 'one', 'password': 'fake-test-password',
                                                     'client': 'app'}).json()['access_token']
    sent = []

    async def gone():
        return {'type': 'http.disconnect'}

    async def send(message):
        sent.append(message)

    def scope(method):
        return {'type': 'http', 'asgi': {'version': '3.0'}, 'http_version': '1.1', 'method': method,
                'scheme': 'https', 'path': '/api/v1/me', 'raw_path': b'/api/v1/me', 'root_path': '',
                'query_string': b'', 'headers': [(b'host', b'testserver'), (b'authorization', b'Bearer ' + access.encode())],
                'client': ('127.0.0.1', 1), 'server': ('testserver', 443)}

    client.portal.call(client.app, scope('GET'), gone, send)
    assert sent[0]['status'] == 499
    sent.clear()

    async def body():
        return {'type': 'http.request', 'body': b'', 'more_body': False}

    client.portal.call(client.app, scope('GET'), body, send)
    assert sent[0]['status'] == 200  # a live client is served as before
