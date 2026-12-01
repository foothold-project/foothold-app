"""A stalled server with a burst of same-session GETs must recover (12/01 8840 hang).

Real PostgreSQL and a real uvicorn child: SIGSTOP, N GET /slam with one login,
SIGCONT, then /me must answer 200 within 30 s.
"""
import os
from concurrent.futures import ThreadPoolExecutor
import signal
import threading
import time
from urllib.request import Request, urlopen

import pytest
from sqlalchemy import text

from .ws_process import server_process


def _get(url, access, timeout):
    req = Request(url, headers={'authorization': 'Bearer ' + access})
    with urlopen(req, timeout=timeout) as response:
        return response.status


def test_concurrent_normal_reads_keep_serving(seeded, tmp_path, monkeypatch):
    monkeypatch.setenv('FH_FILES_ROOT', str(tmp_path / 'files'))
    monkeypatch.setenv('FH_ROBOT_INSTALLER_ENABLED', '0')
    monkeypatch.setenv('FH_SCHEDULE_RUNNER', '0')
    count = 80
    with server_process(seeded, tmp_path) as server:
        url = server['base'].replace('ws://', 'http://') + '/api/v1/me'
        assert _get(url, server['access'], 3) == 200
        with server['engine'].begin() as db:
            db.execute(text("UPDATE sessions SET last_seen_at = now() - interval '2 minutes'"))
        ready = threading.Barrier(count)

        def read():
            ready.wait(timeout=5)
            return _get(url, server['access'], 8)

        with ThreadPoolExecutor(count) as workers:
            responses = [workers.submit(read) for _ in range(count)]
            assert [response.result() for response in responses] == [200] * count
        assert _get(url, server['access'], 3) == 200


@pytest.mark.parametrize('burst', [80, 200])
def test_me_answers_after_stalled_burst(seeded, tmp_path, burst):
    with server_process(seeded, tmp_path) as server:
        http = server['base'].replace('ws://', 'http://')
        access, pid = server['access'], server['process'].pid
        slam = f"{http}/api/v1/robots/{seeded['robots']['mine']}/slam"
        with server['engine'].begin() as conn:  # /slam serves real robots only
            conn.execute(text('UPDATE robots SET simulation = false WHERE id = :id'),
                         {'id': seeded['robots']['mine']})
        assert _get(slam, access, 5) == 200
        threads = []
        def fire():
            try:
                _get(slam, access, 120)
            except Exception:
                pass
        os.kill(pid, signal.SIGSTOP)
        try:
            for _ in range(burst):
                thread = threading.Thread(target=fire, daemon=True)
                thread.start()
                threads.append(thread)
                time.sleep(.3 if burst <= 80 else .1)
        finally:
            os.kill(pid, signal.SIGCONT)
        deadline = time.monotonic() + 30
        status = None
        while time.monotonic() < deadline:
            try:
                status = _get(http + '/api/v1/me', access, 1)
                if status == 200:
                    break
            except Exception:
                pass
            time.sleep(.5)
        assert status == 200, 'no /me 200 within 30 s after SIGCONT'


def test_session_touch_is_throttled_and_outside_request_transaction(seeded, client):
    from datetime import timedelta
    from sqlalchemy import create_engine
    from .conftest import login
    assert login(client).status_code == 200
    engine = create_engine(seeded['urls']['migrate'])
    def seen():
        with engine.connect() as conn:
            return conn.scalar(text('SELECT last_seen_at FROM sessions'))
    first = seen()
    assert client.get('/api/v1/me').status_code == 200
    assert seen() == first  # fresh: no write at all
    with engine.begin() as conn:
        conn.execute(text("UPDATE sessions SET last_seen_at = last_seen_at - interval '2 minutes'"))
    stale = seen()
    # A request holding the session row must not block this GET: the touch is
    # skipped after lock_timeout instead of queueing the request behind it.
    with engine.connect() as blocker:
        blocker.execute(text('SELECT 1 FROM sessions FOR UPDATE'))
        started = time.monotonic()
        assert client.get('/api/v1/me').status_code == 200
        assert time.monotonic() - started < 10  # lock_timeout 5 s, not statement_timeout
        blocker.rollback()
    assert seen() == stale
    assert client.get('/api/v1/me').status_code == 200
    assert seen() - stale > timedelta(seconds=100)
    engine.dispose()


def test_url_options_survive_next_to_request_limits(seeded):
    # reviewer C1: the timeouts must be appended to options already in the URL,
    # not replace them (a URL timezone would silently vanish).
    from sqlalchemy.engine import make_url
    from apps.server.fh_server.api import Settings, create_app
    url = make_url(seeded['urls']['app']).update_query_dict({'options': '-c timezone=Pacific/Chatham'})
    app = create_app(Settings(url.render_as_string(hide_password=False), seeded['org']))
    try:
        with app.state.engine.connect() as conn:
            assert conn.scalar(text('SHOW timezone')) == 'Pacific/Chatham'
            assert conn.scalar(text('SHOW lock_timeout')) == '5s'
            assert conn.scalar(text('SHOW statement_timeout')) == '1min'
    finally:
        app.state.engine.dispose()
