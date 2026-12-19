from .test_agent_voice import STAND, _confirm_handover, _post_in_thread, _pump, _state, _unlock_and_stand
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state, take


def test_voice_posture_returns_granted_app_user(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    original_apply = rt.apply
    causes = []
    def apply(effects):
        causes.extend(effect.body.get("cause") for effect in effects if effect.body.get("t") == "stop")
        return original_apply(effects)
    monkeypatch.setattr(rt, "apply", apply)
    admin_login = app_token(client, 'admin')
    borrower_login = app_token(client, 'two')
    with agent(client, seeded) as ag, screen(client, admin_login) as admin, screen(client, borrower_login) as borrower:
        take(admin, ag, rid)
        assert reply(borrower, send(borrower, 'lease.request', rid))['ok']
        request = receive(admin, 'lease.requested')
        assert reply(admin, send(admin, 'lease.respond', rid, request_id=request['request_id'], accept=True))['ok']
        original_lease = _confirm_handover(ag, 4)
        initial = rt.arbiter.robot(rid).holder
        assert initial.granted and initial.actor.user == str(seeded['users']['two'])
        assert receive(borrower, 'lease.result')['result'] == 'ACCEPTED'
        thread, box = _post_in_thread(client, seeded, STAND)
        voice_lease = _confirm_handover(ag, 5)
        assert receive(borrower, 'lease', predicate=lambda f: f.get('cause') == 'voice_takeover')
        done = _unlock_and_stand(ag, voice_lease, 6)
        thread.join(6)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        done['stop_ref'] = 0
        halt = _pump(ag, done, 'stop')
        ag.send_json(_state(6, halt['stop_ref'], False))
        try:
            refused = _pump(ag, _state(6, halt['stop_ref'], False), 'stop', lambda f: f.get('cause') == 'transfer_access_lost', total=2)
        except AssertionError:
            refused = None
        row = rt.arbiter.robot(rid)
        print(f'borrowed original lease={original_lease is not None}; granted={initial.granted}; stop={refused and refused["cause"]}; applied_stops={causes}; holder={row.holder}')
        assert row.holder is not None and row.holder.actor == initial.actor
