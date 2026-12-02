import asyncio
from dataclasses import replace
from threading import Event
from types import SimpleNamespace
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

import pytest

from apps.server.fh_server import runs, sim_low_battery
from apps.server.fh_server.models import (Assignment, Floor, MapVersion, Mission, MissionVersion, Organization,
                                          Run, ScenarioVersion)
from apps.server.fh_server.models import Event as RunEvent
from apps.server.tests.test_realtime import app_token, hello, receive, reply, screen, send, state, take
from apps.server.tests.test_run_relay import synthetic_assignment
from apps.server.tests.test_server_drive import trial  # noqa: F401


@pytest.mark.parametrize('condition', ['normal', 'stop', 'stop_during_record', 'stop_before_ack', 'zero_policy',
                                      'handover', 'handover_disabled', 'handover_latched', 'handover_restart',
                                      'handover_disabled_restart'])
def test_real_mission_public_relays_and_durable_idempotence(trial, seeded, monkeypatch, condition):
    rid = seeded['robots']['mine']
    actor = seeded['users']['one']
    org = seeded['org']
    scope = synthetic_assignment(seeded)
    floor_id, map_id = scope['floor_id'], scope['map_version_id']
    engine = create_engine(seeded['urls']['migrate'])
    entered, resume = Event(), Event()
    rt = trial.app.state.realtime
    # The fake agent only sends observations explicitly. Advance the test clock
    # with those observations so DB latency cannot make them stale. STOP cases
    # still change the STOP epoch.
    clock = [rt.clock()]
    monkeypatch.setattr(rt, 'clock', lambda: clock[0])
    waiting_id = None
    if condition.startswith('handover'):
        rt.settings = replace(rt.settings, sim_low_battery_pairs=((seeded['robots']['theirs'], rid),),
                              schedule_real_robots='disabled' not in condition)
    if condition == 'stop_during_record':
        original = runs.apply_report

        def held_record(*args, **kwargs):
            original(*args, **kwargs)
            if args[2].code == 'RUN_STARTED':
                entered.set()
                assert resume.wait(1.)

        monkeypatch.setattr(runs, 'apply_report', held_record)
    elif condition == 'stop_before_ack':
        original_send = rt.send_body

        async def held_send(peer, frame, *args, **kwargs):
            if frame.get('t') == 'run.recorded':
                entered.set()
                assert await asyncio.to_thread(resume.wait, 1.)
            return await original_send(peer, frame, *args, **kwargs)

        monkeypatch.setattr(rt, 'send_body', held_send)
    try:
        with Session(engine) as db:
            if condition == 'zero_policy':
                db.get(Organization, org).settings = {'real_max_vx': 0., 'real_max_wz': 0.,
                    'real_no_fast_server_drive': True}
            floor = db.get(Floor, UUID(floor_id))
            floor.approved_version_id = UUID(map_id)
            version = db.get(MapVersion, UUID(map_id))
            version.features = {'zones': [], 'connectors': [], 'waypoints': []}
            mission_id = uuid4()
            db.add(Mission(id=mission_id, org_id=org, name='review-waypoint',
                           created_by=actor, latest_version=1, version=1))
            db.flush()
            db.add(MissionVersion(org_id=org, name='review-waypoint', number=1, created_by=actor,
                                  required_devices=[], mission_id=mission_id, steps=[]))
            assignment = db.get(Assignment, UUID(scope['assignment_id']))
            scenario = db.get(ScenarioVersion, assignment.scenario_version_id)
            scenario.waypoints = [dict(x=1., y=0., yaw=0., waypoint_ref=None, floor_id=floor_id,
                                      map_version_id=map_id, mission_id=str(mission_id), mission_version=1)]
            if condition.startswith('handover'):
                scenario.waypoints = [*scenario.waypoints, dict(scenario.waypoints[0], x=2.)]
                waiting = RunEvent(org_id=org, robot_id=rid, category='RUN',
                    code=sim_low_battery.WAITING, message_code=sim_low_battery.WAITING, message='waiting',
                    data={k: scope[k] for k in ('assignment_id', 'floor_id', 'map_version_id')} | {'start_from': 1})
                db.add(waiting)
                db.flush()
                waiting_id = waiting.id
            db.commit()

        headers = {rid_key: {'authorization': 'Bearer fake-test-' + str(seeded['robots'][rid_key])}
                   for rid_key in ('mine', 'theirs')}
        owner = app_token(trial)
        with trial.websocket_connect('/api/v1/agent/ws', headers=headers['mine']) as agent:
            agent.send_json(hello(execution_capabilities={'contract': 'scenario/2', 'revision': 1, 'actions': []}))
            receive(agent, 'lease')
            receive(agent, 'stop')
            receive(agent, 'field_approval', predicate=lambda msg: msg['expires_at'] is not None)
            with screen(trial, owner) as ws:
                lease = take(ws, agent, rid)
                assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
                receive(agent, 'unlock')
                placed = trial.put(f'/api/v1/robots/{rid}/map-alignment', headers=owner,
                    json=dict(floor_id=floor_id, map_version_id=map_id, x=0., y=0., yaw=0.))
                assert placed.status_code == 200, placed.text
                alignment = receive(agent, 'map.align', predicate=lambda msg: msg['anchor'])
                assert alignment['alignment']['map_version_id'] == map_id
                observation = state(3, stop_ref=agent.stop_ref)
                observation.update(latched=False, field_gate='OPEN', mode='USER', devices_changed=[],
                    remote_held=False, battery={'soc': 75}, pose=dict(x=0., y=0., yaw=0., confidence=.9,
                    floor_id=floor_id, map_version_id=map_id))
                assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
                clock[0] += .125  # allow the next throttled screen state broadcast
                agent.send_json(observation)
                receive(ws, 'state', predicate=lambda msg: msg.get('real_run_ready') is True and msg.get('latched') is False)
                if condition == 'handover_latched':
                    clock[0] += .125
                    agent.send_json(dict(observation, latched=True))
                    receive(ws, 'state', predicate=lambda msg: msg.get('latched') is True)
                run_id, screen_id = str(uuid4()), str(uuid4())
                choice = {'start_from_beginning': True} if condition.endswith('_restart') else {}
                ident = send(ws, 'run.start', rid, lease_id=lease, run_id=run_id, screen_id=screen_id, **scope, **choice)
                answer = reply(ws, ident)
                if condition == 'zero_policy':
                    assert not answer['ok'] and answer['error']['code'] == 'RUN_SPEED_POLICY', answer
                    return
                if 'disabled' in condition or condition == 'handover_latched':
                    expected = 'REAL_ROBOT_SCHEDULE_DISABLED' if 'disabled' in condition else 'RUN_PRECHECK_FAILED'
                    assert not answer['ok'] and answer['error']['code'] == expected, answer
                    assert rt.real_plan_proof(str(rid), run_id) is None
                    return
                assert answer['ok'], answer
                agent_start = receive(agent, 'run.start')
                assert agent_start['run_id'] == run_id
                assert agent_start.get('start_from') == (1 if condition == 'handover' else None)
                url = (f"/api/v1/agent/scenarios/{scope['scenario_id']}?version=1&run_contract=scenario/2"
                       f"&execution_capability_revision=1&run_id={run_id}")
                wrong = trial.get(url, headers=headers['theirs'])
                assert wrong.status_code in (403, 422)
                plan = trial.get(url, headers=headers['mine'])
                assert plan.status_code == 200, plan.json()
                authorization = plan.json()['real_authorization']
                assert authorization['lease_id'] == lease
                assert (authorization['max_vx'], authorization['max_wz']) == (1.5, .5)
                if condition == 'normal':
                    replay_plan = trial.get(url, headers=headers['mine'])
                    assert replay_plan.status_code == 422
                agent_instance = str(uuid4())
                report = dict(t='event', code='RUN_STARTED', severity='INFO', robot_at=None,
                    data={k: agent_start[k] for k in ('run_id', 'user_id', 'screen_id', 'scenario_id',
                        'scenario_version', 'floor_id', 'map_version_id')},
                    agent_instance_id=agent_instance, report_seq=1, monotonic_s=1.0)
                report['data'].update(surface='server', simulation=False, run_contract='scenario/2',
                    execution_capability_revision=1, map_proof=plan.json()['map_proofs'][0],
                    device_id=str(uuid5(NAMESPACE_URL, 'fh-server-relay:' + str(rid))))
                if condition == 'stop':
                    assert reply(ws, send(ws, 'stop', rid))['ok']
                    receive(agent, 'stop')
                    assert trial.get(url, headers=headers['mine']).status_code == 422
                agent.send_json(report)
                if condition in ('stop_during_record', 'stop_before_ack'):
                    try:
                        assert entered.wait(1.)
                        assert reply(ws, send(ws, 'stop', rid))['ok']
                        receive(agent, 'stop')
                    finally:
                        resume.set()
                ack = receive(agent, predicate=lambda msg: msg['t'] in ('run.recorded', 'run.report_rejected'))
                if condition.startswith('stop'):
                    assert ack['t'] == 'run.report_rejected', ack
                    agent.send_json(report)
                    assert receive(agent, 'run.report_rejected') == ack
                    with Session(engine) as db:
                        run = db.get(Run, UUID(run_id))
                        if condition == 'stop_before_ack':
                            assert run.status == 'CANCELED' and run.fail_code == 'START_AUTHORIZATION_LOST'
                        else:
                            assert run is None
                    return
                assert ack['t'] == 'run.recorded', ack
                agent.send_json(report)
                assert receive(agent, 'run.recorded') == ack
                agent.send_json({**report, 'report_seq': 2, 'monotonic_s': 2.0})
                reject = receive(agent, 'run.report_rejected')
                assert reject['code'] == 'RUN_REPORT_CONFLICT', reject
                with Session(engine) as db:
                    recorded = db.get(Run, UUID(run_id))
                    assert recorded.assignment_id == UUID(scope['assignment_id'])
                    assert recorded.started_by == actor and recorded.plan['start_precheck']['ok'] is True
                    assert recorded.plan.get('low_battery_handover_id') == (waiting_id if condition == 'handover' else None)
                if condition in ('handover', 'handover_restart'):
                    request = SimpleNamespace(**scope)
                    assert sim_low_battery.pending_start(rt.factory, org, str(rid), request) is None
    finally:
        resume.set()
        engine.dispose()
