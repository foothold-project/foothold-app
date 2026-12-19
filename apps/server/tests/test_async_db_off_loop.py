"""Async write endpoints must not run blocking DB calls on the event loop (12/01 hang).

Real PostgreSQL and a real uvicorn child: another connection holds the lock the endpoint
waits for (lock_timeout 5 s), and GET /me on the same server must still answer within 1 s.
"""
import json
import threading
import time
from uuid import uuid4
from urllib.request import Request, urlopen

import pytest
from sqlalchemy import text

from .ws_process import server_process


def _call(url, access, timeout, body=None, out=None):
    req = Request(url, headers={'authorization': 'Bearer ' + access, 'content-type': 'application/json'},
                  data=None if body is None else json.dumps(body).encode(), method='GET' if body is None else 'POST')
    try:
        with urlopen(req, timeout=timeout) as response:
            if out is not None:
                out.update(json.load(response))
            return response.status
    except Exception as exc:
        return getattr(exc, 'code', None)


# The org row lock is taken by the write dependency (threadpool), so hold a table the body reads.
SESSIONS = 'LOCK TABLE mapping_sessions IN ACCESS EXCLUSIVE MODE'
CASES = {
    'slam_start': ('LOCK TABLE floors IN ACCESS EXCLUSIVE MODE', lambda s: (f"/api/v1/robots/{s['robots']['mine']}/slam/start", {'floor_id': str(uuid4())})),
    'slam_save': (SESSIONS, lambda s: (f"/api/v1/robots/{s['robots']['mine']}/slam/save", {'session_id': str(uuid4())})),
    'slam_pause': (SESSIONS, lambda s: (f"/api/v1/robots/{s['robots']['mine']}/slam/pause", {'session_id': str(uuid4())})),
    'slam_cancel': (SESSIONS, lambda s: (f"/api/v1/robots/{s['robots']['mine']}/slam/cancel", {'session_id': str(uuid4())})),
    'offer_send': ('LOCK TABLE pairing_offers IN ACCESS EXCLUSIVE MODE',
                   lambda s: (f'/api/v1/pairing/offer/{uuid4()}/send-to-phone', {'code': 'A' * 24})),
    # reviewer R2 (c9bfd700): the handover POST reads both robots before any lease or mission gate.
    # /me reads robots too, so this case probes the loop with /openapi.json (async, no DB) instead.
    'handover': ('LOCK TABLE robots IN ACCESS EXCLUSIVE MODE',
                 lambda s: (f"/api/v1/robots/{s['robots']['mine']}/mission/handover",
                            {'to_robot_id': str(s['robots']['theirs']), 'lease_id': str(uuid4())})),
}
PROBE = {'handover': '/openapi.json'}
# reviewer R2b (3e306431): the POST's second read (mission(): runs · scenario_versions) and the GET
# status read. Both need server memory (an agent reporting a run, a handover record), seeded through
# the test-only target tests/handover_offloop_app.py.
SEEDED = {
    'handover_mission': ('LOCK TABLE runs IN ACCESS EXCLUSIVE MODE',
                         lambda s, seed: (f"/api/v1/robots/{s['robots']['mine']}/mission/handover",
                                          {'to_robot_id': str(s['robots']['theirs']), 'lease_id': str(uuid4())})),
    'handover_status': ('LOCK TABLE robots IN ACCESS EXCLUSIVE MODE',
                        lambda s, seed: (f"/api/v1/robots/{s['robots']['mine']}/mission/handover/{seed['handover_id']}",
                                         None)),
}
PROBE['handover_status'] = '/openapi.json'  # /me reads robots too


@pytest.mark.parametrize('case', ['slam_start', 'slam_save', 'slam_pause', 'slam_cancel', 'offer_send', 'handover',
                                  'handover_mission', 'handover_status'])
def test_me_answers_while_write_waits_on_lock(seeded, tmp_path, case):
    if case in SEEDED:
        lock, make = SEEDED[case]
        app_target = 'apps.server.tests.handover_offloop_app:app'
    else:
        lock, target = CASES[case]
        app_target = 'apps.server.fh_server.main:app'
    with server_process(seeded, tmp_path, app_target=app_target) as server:
        http = server['base'].replace('ws://', 'http://')
        access = server['access']
        with server['engine'].begin() as conn:  # mapping serves real robots only
            conn.execute(text('UPDATE robots SET simulation = false WHERE id = :id'), {'id': seeded['robots']['mine']})
        assert _call(http + '/api/v1/me', access, 5) == 200
        if case in SEEDED:
            with server['engine'].begin() as conn:  # both() passes only when one owns both robots
                conn.execute(text('UPDATE robots SET owner_user_id = :u WHERE id = :id'),
                             {'u': seeded['users']['one'], 'id': seeded['robots']['theirs']})
            seed = {}
            assert _call(http + '/_ho/seed', access, 5, {'robot_id': str(seeded['robots']['mine']),
                         'to_robot_id': str(seeded['robots']['theirs'])}, seed) == 200
            target = lambda s: make(s, seed)  # noqa: E731
        path, body = target(seeded)
        with server['engine'].connect() as blocker:
            for statement in lock.split(';'):
                blocker.execute(text(statement))
            writer = threading.Thread(target=_call, args=(http + path, access, 30, body), daemon=True)
            writer.start()
            time.sleep(.5)  # the write is now waiting on the held lock
            started = time.monotonic()
            status = _call(http + PROBE.get(case, '/api/v1/me'), access, 1)
            elapsed = time.monotonic() - started
            blocker.rollback()
        writer.join(30)
        assert status == 200 and elapsed < 1, f'{PROBE.get(case, "/me")} {status} after {elapsed:.2f} s while {case} waited on a lock'
