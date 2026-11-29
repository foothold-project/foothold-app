from uuid import uuid4

from sqlalchemy import select

from apps.server.fh_server.models import Event
from .test_realtime import agent, app_token, drain_audit, receive, reply, screen, send, state, take
from .test_server_drive import trial  # noqa: F401


def ready(ag):
    receive(ag, 'field_approval', predicate=lambda msg: msg['expires_at'] is not None)


def subscribe(ws, rid):
    assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']


def remote_state(ws, held):
    return receive(ws, 'state', predicate=lambda msg: msg.get('remote_held') is held)


def test_remote_held_on_hello_blocks_take_but_delivers_stop(trial, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(trial)
    operator = app_token(trial, 'two')
    with agent(trial, seeded, remote_held=True) as ag, screen(trial, owner) as ws:
        ready(ag)
        denied = reply(ws, send(ws, 'lease.take', rid))
        assert denied['error']['code'] == 'REMOTE_HELD'
        with screen(trial, app_token(trial, 'admin')) as admin:
            for kind in ('lease.take', 'lease.recall', 'lease.return'):
                assert reply(admin, send(admin, kind, rid))['error']['code'] == 'REMOTE_HELD'
        subscribe(ws, rid)
        assert remote_state(ws, True)['robot'] == str(rid)

        # Replayable event history cannot clear a live handset hold.
        ag.send_json(dict(t='event', code='REMOTE_CONTROL_CHANGED', severity='info',
                          robot_at=None, data={'held': False}))
        ag.send_json(state())  # absent telemetry also leaves the gate unchanged
        with screen(trial, operator) as safety:
            assert reply(safety, send(safety, 'stop', rid))['delivered'] is True
        assert receive(ag, 'stop')['cause'] == 'user_stop'
        response = trial.post(f'/api/v1/robots/{rid}/stop', headers=operator)
        assert response.status_code == 202 and response.json()['delivered'] is True
        assert receive(ag, 'stop')['cause'] == 'user_stop'
        assert reply(ws, send(ws, 'lease.take', rid))['error']['code'] == 'REMOTE_HELD'

        ag.send_json(state(remote_held=False))
        remote_state(ws, False)
        take(ws, ag, rid)


def test_handset_takeover_revokes_an_active_app_lease(trial, seeded):
    rid = seeded['robots']['mine']
    realtime = trial.app.state.realtime
    with agent(trial, seeded) as ag, screen(trial, app_token(trial)) as ws:
        ready(ag)
        subscribe(ws, rid)
        lease = take(ws, ag, rid)
        ag.send_json(state(3, remote_held=True))
        remote_state(ws, True)
        assert receive(ag, 'lease')['lease_id'] is None
        assert receive(ag, 'stop')['cause'] == 'remote_takeover'
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1,
                              axes=[1.5, 0, 0]))['error']['code'] == 'REMOTE_HELD'
        assert reply(ws, send(ws, 'cmd', rid, lease_id=str(uuid4()), seq=2,
                              axes=[0, 0, 0]))['error']['code'] == 'REMOTE_HELD'
        drain_audit(trial, realtime)
        with realtime.audit_factory() as db:
            refusal = db.scalar(select(Event).where(Event.robot_id == rid, Event.code == 'REMOTE_HELD'))
            assert refusal is not None and '리모컨' in refusal.message
        ag.send_json(state(4, remote_held=False))
        remote_state(ws, False)
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=3,
                              axes=[1.5, 0, 0]))['error']['code'] == 'LEASE_MISMATCH'


def test_held_state_cannot_complete_an_inflight_take(trial, seeded):
    rid = seeded['robots']['mine']
    with agent(trial, seeded) as ag, screen(trial, app_token(trial)) as ws:
        ready(ag)
        assert reply(ws, send(ws, 'lease.take', rid))['ok']
        receive(ag, 'lease')
        stop = receive(ag, 'stop')
        ag.send_json(state(3, stop_ref=stop['stop_ref'], remote_held=True))
        result = receive(ws, 'lease.result')
        assert (result['result'], result['error']) == ('CANCELED', 'REMOTE_HELD')
        assert receive(ag, 'lease')['lease_id'] is None
