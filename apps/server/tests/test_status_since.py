"""RobotSummary.status_since: server time the current status was first received."""
from .test_direct_server import real_ping, real_robot, wait_detail
from .test_realtime import app_token, hello, rt, state  # noqa: F401  (rt is a fixture)


def connect(client, rid):
    return client.websocket_connect('/api/v1/agent/ws', headers={
        'authorization': 'Bearer fake-test-' + str(rid)})


def send_and_wait(client, ag, rid, admin, previous, **fields):
    payload = state()
    payload.update(fields)
    ag.send_json(payload)
    return wait_detail(client, rid, admin, lambda v: v['last_state_received_at'] not in (None, previous))


def test_status_since_tracks_first_receipt_of_current_status(client, seeded, rt):
    rid = real_robot(client, seeded)
    admin = app_token(client, 'admin')
    with connect(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        # (4) no state yet: unknown, not invented
        before = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
        assert before['status'] is None and before['status_since'] is None
        # (1) STOP_LATCHED twice keeps the first server receipt time
        first = send_and_wait(client, ag, rid, admin, None, latched=True)
        assert first['status'] == 'STOP_LATCHED'
        assert first['status_since'] == first['last_state_received_at']
        again = send_and_wait(client, ag, rid, admin, first['last_state_received_at'], latched=True)
        assert again['status'] == 'STOP_LATCHED'
        assert again['last_state_received_at'] != first['last_state_received_at']
        assert again['status_since'] == first['status_since']
        # (2) a changed status restarts at the time that status was received
        running = send_and_wait(client, ag, rid, admin, again['last_state_received_at'],
                                latched=False, mode='RUN')
        assert running['status'] == 'RUNNING'
        assert running['status_since'] == running['last_state_received_at'] != first['status_since']
        # (4) stale state hides status and status_since together
        async def age():
            rt.agents[str(rid)].state_received_at = rt.clock() - 4
        client.portal.call(age)
        stale = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
        assert stale['state_stale'] is True and stale['status'] is None and stale['status_since'] is None
    offline = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
    assert offline['status_since'] is None
    # (3) after reconnect the same status counts again from the new first receipt
    with connect(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        fresh = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
        assert fresh['status_since'] is None
        back = send_and_wait(client, ag, rid, admin, running['last_state_received_at'],
                             latched=False, mode='RUN')
        assert back['status'] == 'RUNNING'
        assert back['status_since'] == back['last_state_received_at']
        assert back['status_since'] > running['status_since']
