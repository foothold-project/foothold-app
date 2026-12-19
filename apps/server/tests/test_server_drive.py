"""Robot-scoped opt-in reuses the existing arbiter and authenticated WS."""
import asyncio
import time
from uuid import UUID, uuid4
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, event
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event, Organization, Robot, now
from apps.server.fh_server.security import digest
from apps.contracts import models as C
from apps.contracts.server_drive import ALLOWED
from .test_realtime import app_token, drain_audit, hello, receive, reply, screen, send, state, take, agent, rt


@pytest.fixture
def trial(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for index, rid in enumerate(seeded['robots'].values()):
            row = db.get(Robot, rid)
            row.simulation = False
            row.serial = f'1234-{index}'
            row.field_approval_expires_at = now() + timedelta(minutes=30)
            row.agent_token_hash = digest('fake-test-' + str(rid))
        db.commit()
    engine.dispose()
    app = create_app(Settings(seeded['urls']['app'], seeded['org'],
                              server_drive_robots=frozenset({seeded['robots']['mine']})))
    with TestClient(app, base_url='https://testserver') as client:
        yield client
    app.state.engine.dispose()


def test_server_drive_switch_env_is_empty_default_and_strict_uuid(monkeypatch):
    monkeypatch.setenv('FH_DATABASE_URL', 'fake-unused')
    monkeypatch.setenv('FH_ORG_ID', str(uuid4()))
    monkeypatch.delenv('FH_SERVER_DRIVE_ROBOTS', raising=False)
    assert Settings.from_env().server_drive_robots == frozenset()
    rid = uuid4()
    monkeypatch.setenv('FH_SERVER_DRIVE_ROBOTS', f' {rid}, ')
    assert Settings.from_env().server_drive_robots == frozenset({rid})
    monkeypatch.setenv('FH_SERVER_DRIVE_ROBOTS', '*')
    with pytest.raises(ValueError):
        Settings.from_env()


def test_trial_relay_lease_cmd_stop_admin_and_two_connections(trial, seeded):
    client = trial
    rid = seeded['robots']['mine']
    owner, admin, other = app_token(client), app_token(client, 'admin'), app_token(client, 'two')
    detail = client.get(f'/api/v1/robots/{rid}', headers=owner).json()
    assert detail['server_drive_allowed'] is False and detail['simulation'] is False
    with client.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease')
        receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(client, owner) as ws, screen(client, owner) as second, screen(client, admin) as tower:
            lease = take(ws, ag, rid)
            assert client.get(f'/api/v1/robots/{rid}', headers=owner).json()['lease']['holder_type'] == 'USER'
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            assert receive(ag, 'unlock')['stop_gen'] == 3
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[0,0,0]))['ok']
            assert receive(ag, 'cmd')['axes'] == [0,0,0]
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=[1.5,0,.5]))['ok']
            assert receive(ag, 'cmd')['axes'] == [1.5,0,.5]
            denied = reply(second, send(second, 'cmd', rid, lease_id=lease, seq=2, axes=[1,0,0]))
            assert denied['error']['code'] == 'LEASE_MISMATCH'
            assert reply(second, send(second, 'lease.take', rid))['error']['code'] == 'LEASE_HELD'
            # 팀장 결정 2026-11-28 22:22: 총괄은 실기 server_drive 로봇도 강제로 가져온다. 넘김 불변 그대로:
            # lease null 이 STOP 보다 먼저, 같은 stop_ref 의 0 확인 전에는 아무도 쥐지 않는다. 넘김이라 서기만 한
            # (잠기지 않은) 0 확인으로 넘어온다 (HOLD_CAUSES). 서버는 unlock 을 보내지 않는다.
            assert reply(tower, send(tower, 'lease.take', rid))['ok']
            dropped = receive(ag, 'lease')
            assert dropped['lease_id'] is None and dropped['cause'] == 'admin_takeover'
            takeover = receive(ag, 'stop')
            assert takeover['cause'] == 'admin_takeover'
            assert receive(ws, 'lease', predicate=lambda m: m.get('cause') == 'admin_takeover')['holder'] is None
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=2, axes=[1,0,0]))['error']['code'] == 'LEASE_MISMATCH'
            rt = client.app.state.realtime
            moving = state(4, stop_ref=takeover['stop_ref'])
            moving['latched'], moving['applied'] = False, [1, 0, 0]
            ag.send_json(moving)
            assert reply(tower, send(tower, 'ping'))['ok']
            assert rt.arbiter.robot(str(rid)).holder is None  # a moving report never confirms the handover
            standing = state(4, stop_ref=takeover['stop_ref'])
            standing['latched'] = False
            ag.send_json(standing)
            granted = receive(ag, 'lease')['lease_id']
            assert granted is not None and granted != lease
            assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])
            assert reply(second, send(second, 'lease.take', rid))['error']['code'] == 'LEASE_HELD'
            for kind, fields in [('cmd', dict(lease_id=lease, seq=2, axes=[1,0,0])),
                    ('unlock', dict(lease_id=lease, stop_gen=3))]:
                assert reply(tower, send(tower, kind, rid, **fields))['error']['code'] == 'LEASE_MISMATCH'
            assert client.post(f'/api/v1/robots/{rid}/stop', headers=admin).status_code == 202
            receive(ag, 'stop')
            # Any operator in this organization retains STOP, including non-owner.
            assert client.post(f'/api/v1/robots/{rid}/stop', headers=other).status_code == 202
            receive(ag, 'stop')
            # Physical trial never opens RUN/map/SLAM output paths.
            rt = client.app.state.realtime
            async def blocked():
                peer = rt.agents[str(rid)]
                for body in ({'t':'run.start'}, {'t':'slam'}, {'t':'floor.set'},
                             {'t':'lease','lease_id':'fake-run','holder_type':'RUN'}):
                    assert await rt.send_body(peer, body) is False
            client.portal.call(blocked)


def test_outside_list_is_unchanged(trial, seeded):
    rid = seeded['robots']['theirs']
    owner = app_token(trial, 'two')
    assert trial.get(f'/api/v1/robots/{rid}', headers=owner).json()['server_drive_allowed'] is False
    with screen(trial, owner) as ws:
        assert reply(ws, send(ws, 'lease.take', rid))['error']['code'] == 'PHONE_DIRECT_REQUIRED'
        assert reply(ws, send(ws, 'stop', rid))['ok']  # STOP 은 조종 꺼진 실기에도 (mai 11/29 19:34)
    assert trial.post(f'/api/v1/robots/{rid}/stop', headers=owner).status_code == 202


def test_empty_list_retains_real_rejection(client, seeded):
    rid = seeded['robots']['mine']
    owner = app_token(client)
    assert client.get(f'/api/v1/robots/{rid}', headers=owner).json()['server_drive_allowed'] is False
    with screen(client, owner) as ws:
        assert reply(ws, send(ws, 'lease.take', rid))['error']['code'] == 'PHONE_DIRECT_REQUIRED'
        assert reply(ws, send(ws, 'stop', rid))['ok']  # STOP 은 조종 꺼진 실기에도 (mai 11/29 19:34)
    assert client.post(f'/api/v1/robots/{rid}/stop', headers=owner).status_code == 202


@pytest.mark.parametrize('bad', [[0,1.5,0],[0,-1.5,0],[1.5000000001,0,0],[-1.5,0,.5],[1.5,1.5,0],[1,0,0],[True,0,0]])
def test_outside_exact_table_is_stopped_and_rejected(trial,seeded,bad):
    rid=seeded['robots']['mine']
    with trial.websocket_connect('/api/v1/agent/ws',headers={
            'authorization':'Bearer fake-test-'+str(rid)}) as ag:
        ag.send_json(hello()); receive(ag,'lease'); receive(ag,'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial,app_token(trial)) as ws:
            lease=take(ws,ag,rid)
            result=reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=1,axes=bad))
            assert not result['ok'] and result['error']['code'] in ('SERVER_DRIVE_COMMAND','VALIDATION')
            receive(ag,'stop')


def test_simulation_takes_screen_si_within_the_ceiling(client, seeded, rt):
    # 11/29 조종 길 통일: a sim robot gets the screen's teleop SI unchanged (W at full = 1.5 m/s),
    # bounded by SIM_CEILING (vx ±1.5 · vy ±0.5 · wz ±1.2), not by -1..1 any more.
    rid=seeded['robots']['mine']
    with agent(client,seeded) as ag, screen(client,app_token(client)) as ws:
        lease=take(ws,ag,rid)
        rejected=reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=1,axes=[0,.6,0]))
        assert rejected['error']['code']=='VALIDATION'
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=2,axes=[1.5,0,0]))['ok']
        assert receive(ag,'cmd')['axes']==[1.5,0,0]


def test_simulation_cmd_obeys_a_lowered_organization_cap(client, seeded, rt):
    # An admin's lower sim_max_vx binds any cmd to a sim robot (not only the web's own stick math).
    assert client.patch('/api/v1/org/settings', headers=app_token(client, 'admin'),
                        json={'sim_max_vx': 1.0, 'sim_key_vx': 1.0}).status_code == 200
    rid=seeded['robots']['mine']
    with agent(client,seeded) as ag, screen(client,app_token(client)) as ws:
        lease=take(ws,ag,rid)
        rejected=reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=1,axes=[1.5,0,0]))
        assert rejected['error']['code']=='VALIDATION'
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=2,axes=[1.0,0,0]))['ok']
        assert receive(ag,'cmd')['axes']==[1.0,0,0]



# 서버 시뮬 몸 (mujoco_bridge · simagent) 은 START 정책으로 돈다. 그 모델별 덮어쓰기가 공통 값을 이긴다
# (contracts README: 모델별 실효값 = 공통 값 + 덮어쓴 칸). 다른 모델의 덮어쓰기는 상관없다.
@pytest.mark.parametrize('patch,over,under', [
    ({'model_overrides': {'start-demo': {'sim_max_vx': 1.0, 'sim_key_vx': 1.0}}}, [1.5, 0, 0], [1.0, 0, 0]),
    ({'model_overrides': {'start-demo': {'sim_max_wz': .6}}}, [0, 0, 1.2], [0, 0, .6]),
    ({'sim_max_vx': 1.0, 'sim_key_vx': 1.0, 'model_overrides': {'start-demo': {'sim_max_vx': 1.5, 'sim_key_vx': 1.5}}},
     None, [1.5, 0, 0]),
    ({'model_overrides': {'nvidia-demo': {'sim_max_vx': 1.0, 'sim_key_vx': 1.0}}}, None, [1.5, 0, 0]),
])
def test_simulation_cmd_uses_the_start_policy_override(client, seeded, rt, patch, over, under):
    assert client.patch('/api/v1/org/settings', headers=app_token(client, 'admin'), json=patch).status_code == 200
    rid=seeded['robots']['mine']
    with agent(client,seeded) as ag, screen(client,app_token(client)) as ws:
        lease=take(ws,ag,rid)
        if over is not None:
            rejected=reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=1,axes=over))
            assert rejected['error']['code']=='VALIDATION'
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=2,axes=under))['ok']
        assert receive(ag,'cmd')['axes']==under


# 조종권을 쥔 열린 소켓: 관리자가 시뮬 상한을 낮추면 커밋 뒤 첫 cmd 부터 옛 상한으로 통과하지 않는다
# (실기 상한의 real_settings_changed_at 과 같은 방식).
@pytest.mark.parametrize('patch', [{'sim_max_vx': 1.0, 'sim_key_vx': 1.0},
                                   {'model_overrides': {'start-demo': {'sim_max_vx': 1.0, 'sim_key_vx': 1.0}}}])
def test_lowering_simulation_caps_binds_an_open_controller_socket(client, seeded, rt, patch):
    rid=seeded['robots']['mine']
    admin=app_token(client,'admin')
    with agent(client,seeded) as ag, screen(client,app_token(client)) as ws:
        lease=take(ws,ag,rid)
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=1,axes=[1.5,0,0]))['ok']
        assert receive(ag,'cmd')['axes']==[1.5,0,0]
        assert client.patch('/api/v1/org/settings', headers=admin, json=patch).status_code == 200
        stale=reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=2,axes=[1.5,0,0]))
        assert not stale['ok'] and stale['error']['code'] in ('POLICY_STALE','VALIDATION'), stale
        async def refreshed():
            async with asyncio.timeout(2):
                while any(p.policy.checked < client.app.state.realtime.sim_settings_changed_at
                          for p in client.app.state.realtime.screens.values()):
                    await asyncio.sleep(0.01)
        client.portal.call(refreshed)
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=3,axes=[1.5,0,0]))['error']['code']=='VALIDATION'
        assert reply(ws,send(ws,'cmd',rid,lease_id=lease,seq=4,axes=[1.0,0,0]))['ok']
        assert receive(ag,'cmd')['axes']==[1.0,0,0]

@pytest.mark.parametrize('no_fast', [False, True])
def test_org_fast_drive_restriction_only_narrows_existing_table(trial, seeded, no_fast):
    rid = seeded['robots']['mine']
    admin = app_token(trial, 'admin')
    if no_fast:
        assert trial.patch('/api/v1/org/settings', headers=admin,
            json={'real_no_fast_server_drive': True}).status_code == 200
    else:
        assert trial.get('/api/v1/org/settings', headers=admin).json()['real_no_fast_server_drive'] is False
    owner = app_token(trial)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello()); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, owner) as ws, screen(trial, owner) as second:
            lease = take(ws, ag, rid)
            for seq, axes in enumerate(sorted(ALLOWED)):
                trial.portal.call(asyncio.sleep, 0.05)  # Respect the existing intent rate limit.
                result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq, axes=axes))
                if no_fast and any(axes[:2]):
                    assert result['ok'] is False
                    assert result['error']['code'] == 'SERVER_DRIVE_COMMAND'
                    receive(ag, 'stop')
                else:
                    assert result['ok'] is True, (axes, result)
                    assert receive(ag, 'cmd')['axes'] == list(axes)
            # A second connection cannot use this policy to stop the holder.
            denied = reply(second, send(second, 'cmd', rid,
                lease_id=lease, seq=100, axes=[1.5, 0, 0]))
            assert denied['error']['code'] == 'LEASE_MISMATCH'
            # An already-open control connection picks up the organization policy.
            assert trial.patch('/api/v1/org/settings', headers=admin,
                json={'real_no_fast_server_drive': not no_fast}).status_code == 200
            async def refreshed():
                async with asyncio.timeout(2):
                    while any(p.policy.settings.real_no_fast_server_drive == no_fast
                              for p in trial.app.state.realtime.screens.values()):
                        await asyncio.sleep(0.01)
            trial.portal.call(refreshed)
            result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=101, axes=[1.5, 0, 0]))
            assert result['ok'] == no_fast
            receive(ag, 'cmd' if no_fast else 'stop')
            assert reply(ws, send(ws, 'stop', rid))['ok']
            receive(ag, 'stop')


def test_real_fast_drive_setting_does_not_restrict_simulation(client, seeded, rt):
    assert client.patch('/api/v1/org/settings', headers=app_token(client, 'admin'),
        json={'real_no_fast_server_drive': True}).status_code == 200
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as ws:
        lease = take(ws, ag, rid)
        assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=[1, 0, 0]))['ok']
        assert receive(ag, 'cmd')['axes'] == [1, 0, 0]


@pytest.mark.parametrize('axes', ([1.5, 0, 0], [-1.5, 0, 0], [0, 0, .5], [0, 0, 0]))
def test_enable_stops_last_translation_once_after_commit(trial, seeded, monkeypatch, axes):
    rid = seeded['robots']['mine']
    owner, admin = app_token(trial), app_token(trial, 'admin')
    realtime = trial.app.state.realtime
    stops, original = [], realtime.arbiter.stop
    def stop(robot, actor):
        # This is the existing arbiter path on the ASGI loop, after durability.
        asyncio.get_running_loop()
        with DBSession(trial.app.state.engine) as db:
            assert db.get(Organization, seeded['org']).settings['real_no_fast_server_drive'] is True
        stops.append(robot)
        return original(robot, actor)
    monkeypatch.setattr(realtime.arbiter, 'stop', stop)
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello()); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=axes))['ok']
            receive(ag, 'cmd')  # No new cmd or moving-state report is needed.
            for patch in ({'sim_runner_vx': .5}, {'real_no_fast_server_drive': False}):
                assert trial.patch('/api/v1/org/settings', headers=admin, json=patch).status_code == 200
            assert stops == []
            # Invalid combined PATCH rolls back without sending STOP.
            assert trial.patch('/api/v1/org/settings', headers=admin, json={
                'real_no_fast_server_drive': True, 'sim_max_vx': .3}).status_code == 422
            assert stops == []
            result = trial.patch('/api/v1/org/settings', headers=admin,
                json={'real_no_fast_server_drive': True})
            assert result.status_code == 200
            assert result.json()['sim_runner_vx'] == .5
            assert result.json() == trial.get('/api/v1/org/settings', headers=admin).json()
            expected = [str(rid)] if any(axes[:2]) else []
            assert stops == expected
            if expected:
                assert receive(ag, 'stop')['by_user_id'] == str(seeded['users']['admin'])
            for patch in ({'real_no_fast_server_drive': True}, {'sim_runner_wz': .7},
                          {'real_no_fast_server_drive': False}, {'real_no_fast_server_drive': True}):
                assert trial.patch('/api/v1/org/settings', headers=admin, json=patch).status_code == 200
            assert stops == expected  # STOP cleared the retained translation.
            drain_audit(trial, realtime)
            with DBSession(trial.app.state.engine) as db:
                records = list(db.scalars(select(Event).where(Event.robot_id == rid,
                    Event.code == 'SERVER_DRIVE_COMMAND')))
                assert len(records) == len(expected)
                if records:
                    assert records[0].category == 'SAFETY'
                    assert records[0].data['reason'] == 'SERVER_DRIVE_COMMAND'


def test_enable_commit_failure_never_stops_or_saves(trial, seeded, monkeypatch):
    admin = app_token(trial, 'admin')
    stops = []
    monkeypatch.setattr(trial.app.state.realtime, 'stop_fast_server_drives',
        lambda *args: stops.append(args))
    def reject(db):
        if any(isinstance(row, Event) and row.code == 'ORG_SETTINGS_UPDATED'
               for row in db.new):
            raise RuntimeError('fake settings commit failure')
    event.listen(DBSession, 'before_commit', reject)
    try:
        with pytest.raises(RuntimeError, match='fake settings commit failure'):
            trial.patch('/api/v1/org/settings', headers=admin,
                json={'real_no_fast_server_drive': True})
    finally:
        event.remove(DBSession, 'before_commit', reject)
    assert stops == []
    assert trial.get('/api/v1/org/settings', headers=admin).json()['real_no_fast_server_drive'] is False


@pytest.mark.parametrize('caps', [dict(sim_max_vx=1.5, sim_key_vx=1.5, sim_max_vy=.5, sim_max_wz=1.2),
    dict(sim_max_vx=.2, sim_min_vx=0, sim_key_vx=.1, sim_max_vy=0, sim_max_wz=0)])
def test_browser_org_caps_do_not_change_physical_server_drive_alphabet(trial, seeded, caps):
    assert ALLOWED == frozenset(((0., 0., 0.), (1.5, 0., 0.), (-1.5, 0., 0.),
        (0., 1., 0.), (0., -1., 0.), (0., 0., .5), (0., 0., -.5),
        (1.5, 0., .5), (1.5, 0., -.5), (0., 0., 2.5), (0., 0., -2.5),
        (1.5, 0., 2.5), (1.5, 0., -2.5),
        (1.5, 1., 0.), (1.5, -1., 0.), (-1.5, 1., 0.), (-1.5, -1., 0.)))   # 대각선 (팀장 12/05 19:46)
    admin = app_token(trial, 'admin')
    assert trial.patch('/api/v1/org/settings', headers=admin, json=caps).status_code == 200
    rid = seeded['robots']['mine']
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello()); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=0, axes=[0, 0, 0]))['ok']
            receive(ag, 'cmd')
            for seq, axes in enumerate(sorted(ALLOWED), start=1):
                time.sleep(.06)  # Keep the real 20 Hz command-rate guard enabled.
                ack = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=seq, axes=list(axes)))
                assert ack['ok'], (axes, ack)
                assert receive(ag, 'cmd')['axes'] == list(axes)
            result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=len(ALLOWED)+1, axes=[0, 0, 1.2]))
            # A real trial robot still refuses it and STOPs: the screen schema now admits simulation SI
            # (11/29), so the refusal comes from the trial table instead of the schema.
            assert result['error']['code'] == 'SERVER_DRIVE_COMMAND'
            receive(ag, 'stop')


@pytest.mark.parametrize('patch,axes', [({'real_max_vx': 1.49}, [1.5, 0, 0]),
    ({'real_max_vx_back': 0}, [-1.5, 0, 0]), ({'real_max_vy': .99}, [0, 1, 0]),
    ({'real_max_wz': 2.49}, [0, 0, 2.5]), ({'real_max_wz': .49}, [0, 0, .5]), ({'real_max_wz': 0}, [1.5, 0, -.5])])
def test_real_caps_reject_over_limit_table_commands_with_stop(trial, seeded, patch, axes):
    assert trial.patch('/api/v1/org/settings', headers=app_token(trial, 'admin'), json=patch).status_code == 200
    test_outside_exact_table_is_stopped_and_rejected(trial, seeded, axes)


@pytest.mark.parametrize('axes,patch', [([1.5, 0, 0], {'real_max_vx': .5}),
                                      ([0, 0, .5], {'real_max_wz': 0})])
def test_lowering_caps_stops_retained_translation_or_rotation_after_commit(trial, seeded, axes, patch):
    rid = seeded['robots']['mine']
    owner, admin = app_token(trial), app_token(trial, 'admin')
    with trial.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello()); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, owner) as ws:
            lease = take(ws, ag, rid)
            assert reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=axes))['ok']
            receive(ag, 'cmd')
            assert trial.patch('/api/v1/org/settings', headers=admin, json=patch).status_code == 200
            assert receive(ag, 'stop')['by_user_id'] == str(seeded['users']['admin'])
            time.sleep(.1)
            rejected = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=2, axes=axes))
            assert not rejected['ok'] and rejected['error']['code'] in ('POLICY_STALE', 'SERVER_DRIVE_COMMAND')


MEASURE_AXES = [[0, .1, 0], [0, -.1, 0], [0, .15, 0], [0, -.15, 0]]


def trial_agent(trial, rid):
    ag = trial.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)})
    return ag


@pytest.mark.parametrize('axes', MEASURE_AXES)
def test_measure_vy_from_an_operator_is_stopped_like_any_outside_frame(trial, seeded, axes):
    """mai 18:37: 측정 고정 옆 속도 ±0.10 · ±0.15 는 총괄만 (권한 'A'). 담당자가 보내면 표 밖 입력과 같이 STOP + 400."""
    rid = seeded['robots']['mine']
    with trial_agent(trial, rid) as ag:
        ag.send_json(hello(drive_features=['measure_vy'])); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial)) as ws:
            lease = take(ws, ag, rid)
            result = reply(ws, send(ws, 'cmd', rid, lease_id=lease, seq=1, axes=axes))
            assert not result['ok'] and result['error']['code'] == 'SERVER_DRIVE_COMMAND'
            assert receive(ag, 'stop')['cause'] == 'drive_command_rejected'


@pytest.mark.parametrize('axes', MEASURE_AXES)
def test_measure_vy_to_an_agent_that_did_not_announce_it_is_stopped_even_for_the_chief(trial, seeded, axes):
    """Codex e099175c P2: 옛 Jetson 에이전트는 표 밖 값에 STOP 한다. hello 에 drive_features 'measure_vy' 가 없으면
    서버가 먼저 STOP + 400 으로 막는다 (ok 를 돌려주지 않는다)."""
    rid = seeded['robots']['mine']
    with trial_agent(trial, rid) as ag:
        ag.send_json(hello()); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as tower:
            lease = take(tower, ag, rid)
            result = reply(tower, send(tower, 'cmd', rid, lease_id=lease, seq=1, axes=axes))
            assert not result['ok'] and result['error']['code'] == 'SERVER_DRIVE_COMMAND'
            assert receive(ag, 'stop')['cause'] == 'drive_command_rejected'


def test_measure_vy_reaches_agent_unchanged_for_the_chief(trial, seeded):
    from apps.contracts.server_drive import MEASURE, MEASURE_VY
    assert MEASURE_VY == (.10, .15) and not MEASURE & ALLOWED
    assert MEASURE == frozenset(tuple(float(a) for a in axes) for axes in MEASURE_AXES)
    rid = seeded['robots']['mine']
    with trial_agent(trial, rid) as ag:
        ag.send_json(hello(drive_features=['measure_vy'])); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, app_token(trial, 'admin')) as tower:
            lease = take(tower, ag, rid)
            assert reply(tower, send(tower, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            for seq, axes in enumerate(MEASURE_AXES, start=1):
                time.sleep(.06)  # Keep the real 20 Hz command-rate guard enabled.
                ack = reply(tower, send(tower, 'cmd', rid, lease_id=lease, seq=seq, axes=axes))
                assert ack['ok'], (axes, ack)
                assert receive(ag, 'cmd')['axes'] == axes
            time.sleep(.06)
            result = reply(tower, send(tower, 'cmd', rid, lease_id=lease, seq=9, axes=[0, .12, 0]))
            assert not result['ok'] and result['error']['code'] == 'SERVER_DRIVE_COMMAND'
            assert receive(ag, 'stop')['cause'] == 'drive_command_rejected'


def test_measure_vy_obeys_the_organization_caps_for_the_chief(trial, seeded):
    admin = app_token(trial, 'admin')
    assert trial.patch('/api/v1/org/settings', headers=admin, json={'real_no_fast_server_drive': True}).status_code == 200
    rid = seeded['robots']['mine']
    with trial.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello(drive_features=['measure_vy'])); receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, admin) as tower:
            lease = take(tower, ag, rid)
            result = reply(tower, send(tower, 'cmd', rid, lease_id=lease, seq=1, axes=[0, .1, 0]))
            assert not result['ok'] and result['error']['code'] == 'SERVER_DRIVE_COMMAND'
            assert receive(ag, 'stop')['cause'] == 'drive_command_rejected'


def test_session_features_report_measure_vy(trial):
    assert trial.get('/api/v1/auth/session', headers=app_token(trial)).json()['features']['measure_vy'] is True


@pytest.mark.parametrize('features,expected', [(['measure_vy'], True), (None, False)])
def test_robot_summary_reports_whether_the_connected_agent_announced_measure_vy(trial, seeded, features, expected):
    """웹이 로봇마다 측정 단추를 켤지 본다: 연결된 에이전트가 hello drive_features 에 'measure_vy' 를 알렸을 때만 true."""
    rid = seeded['robots']['mine']
    admin = app_token(trial, 'admin')
    def summary():
        detail = trial.get(f'/api/v1/robots/{rid}', headers=admin).json()
        listed = next(r for r in trial.get('/api/v1/robots', headers=admin).json()['items'] if r['id'] == str(rid))
        assert listed['measure_vy'] == detail['measure_vy']
        return detail['measure_vy']
    assert summary() is False
    with trial_agent(trial, rid) as ag:
        ag.send_json(hello(**({'drive_features': features} if features else {})))
        receive(ag, 'lease'); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        assert summary() is expected
    deadline = time.monotonic() + 3
    while summary() and time.monotonic() < deadline:
        time.sleep(.05)
    assert summary() is False   # 연결이 끊기면 false
