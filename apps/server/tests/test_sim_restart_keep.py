"""재기동 뒤 같은 시뮬 로봇 다시 붙이기 (11/29 01:20 팀장 「재가동해도 데이터 등 모든 게 새롭게 바뀌지 않게」).

simmgr 가 새로 떠 (다른 manager_instance_id) 몸이 없는데 서버 DB 는 ACTIVE 로 남은 슬롯을,
같은 주인이 같은 세계로 다시 POST 하면 사용자 DELETE 없이 새 세대로 붙는다. 데모 · 주인 · 이름은 그대로.
사용자 DELETE 의 뜻 (IDLE · 주인 없음 · 데모 끔) 은 그대로다.
"""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, Robot
from apps.server.tests.test_simulation import (simulation_context, clean_ros_environment,  # noqa: F401
    isolated_manager_startup, LocalRelay, manager_app)
from apps.simmgr.launcher import FakeLauncher
from .test_api import csrf


def row_of(client, rid):
    with Session(client.app.state.engine) as db:
        row = db.get(Robot, rid)
        return dict(state=row.sim_state, owner=row.owner_user_id, demo=row.demo, name=row.name,
                    generation=row.sim_generation, manager=row.sim_manager_instance_id)


def codes(client, rid):
    with Session(client.app.state.engine) as db:
        return [e.code for e in db.scalars(select(Event).where(Event.code.like('SIM_%')).order_by(Event.id))
                if e.data.get('robot_id') == str(rid)]


def start(client, headers, rid, **extra):
    return client.post('/api/v1/simulation/robots', headers=headers,
                       json=dict(world_id='test', robot_id=rid, **extra))


def restart_manager(context):
    """The old manager process is gone (its slot no longer runs); a new one starts empty."""
    client, sim, cfg, rid, launcher = context
    generation = row_of(client, rid)['generation']
    sim.portal.call(sim.app.state.manager.remove, rid, generation)
    return TestClient(manager_app(cfg, FakeLauncher()), client=('127.0.0.1', 9438))


def test_same_owner_reattaches_after_manager_restart_without_delete(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    before = row_of(client, rid)
    with restart_manager(simulation_context) as restarted:
        client.app.state.simmgr = LocalRelay(restarted, cfg.secret)
        listed = client.get('/api/v1/simulation/robots', headers=one).json()
        assert [c['robot_id'] for c in listed['cleanup']] == [rid]  # the restart is visible, nothing released
        # fleet_up and the web start button send demo=false by default: an owned slot keeps its own demo flag.
        again = start(client, csrf(client, 'one'), rid, demo=False)
        assert again.status_code == 201, again.text
        assert again.json()['generation'] == before['generation'] + 1
        after = row_of(client, rid)
        assert after['state'] == 'ACTIVE' and after['owner'] == before['owner'] == seeded['users']['one']
        assert after['demo'] is True and after['name'] == before['name']
        assert after['manager'] != before['manager']
        assert restarted.app.state.manager.robots[rid].generation == before['generation'] + 1
        assert 'SIM_ROBOT_REMOVED' not in codes(client, rid)
        assert codes(client, rid)[-3:] == ['SIM_ROBOT_RESUMED', 'SIM_ROBOT_REQUESTED', 'SIM_ROBOT_REGISTERED']
        assert client.get('/api/v1/simulation/robots', headers=csrf(client, 'one')).json()['cleanup'] == []


def test_user_delete_after_restart_keeps_release_meaning(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    with restart_manager(simulation_context) as restarted:
        client.app.state.simmgr = LocalRelay(restarted, cfg.secret)
        assert client.delete(f'/api/v1/simulation/robots/{rid}', headers=one).status_code == 204
        after = row_of(client, rid)
        assert (after['state'], after['owner'], after['demo']) == ('IDLE', None, False)
        assert 'SIM_ROBOT_RESUMED' not in codes(client, rid)


def test_other_user_or_other_world_cannot_reattach(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    assert start(client, csrf(client, 'one'), rid, demo=True).status_code == 201
    before = row_of(client, rid)
    with restart_manager(simulation_context) as restarted:
        client.app.state.simmgr = LocalRelay(restarted, cfg.secret)
        assert start(client, csrf(client, 'two'), rid).status_code in (403, 409)
        assert start(client, csrf(client, 'admin'), rid).status_code == 409
        assert row_of(client, rid) == before
        assert not restarted.app.state.manager.robots


def test_same_manager_absence_is_not_restart_proof(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    before = row_of(client, rid)
    # Same manager instance, slot missing from its listing: never a restart proof.
    sim.portal.call(sim.app.state.manager.remove, rid, before['generation'])
    assert start(client, one, rid).status_code == 409
    assert row_of(client, rid) == before


def test_unproven_fence_keeps_slot_as_is(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    before = row_of(client, rid)
    with restart_manager(simulation_context) as restarted:
        relay = LocalRelay(restarted, cfg.secret)
        original = relay.request
        def dirty(method, path, body=None):
            result = original(method, path, body)
            if method == 'DELETE':
                result['startup_clean'] = False
            return result
        relay.request = dirty
        client.app.state.simmgr = relay
        assert start(client, one, rid).status_code == 409
        assert row_of(client, rid) == before
        assert not restarted.app.state.manager.robots


@pytest.fixture
def two_world_context(client, seeded):
    from pathlib import Path
    from uuid import uuid4
    from apps.simmgr.config import Settings as ManagerSettings, Slot, World
    rid = str(uuid4())
    cfg = ManagerSettings({'test': World('test', Path('unused.sdf'), Path('unused.yaml')),
                           'other': World('other', Path('unused2.sdf'), Path('unused2.yaml'))},
                          {rid: Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)}, 'x' * 32)
    launcher = FakeLauncher()
    with TestClient(manager_app(cfg, launcher), client=('127.0.0.1', 9438)) as sim:
        client.app.state.simmgr = LocalRelay(sim, cfg.secret)
        client.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
        yield client, sim, cfg, rid, launcher


def test_other_world_never_reattaches(two_world_context, seeded):
    """Review R2: the restart re-attach keeps the world it had; another world needs the user's DELETE first."""
    client, sim, cfg, rid, launcher = two_world_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    before = row_of(client, rid)
    with restart_manager(two_world_context) as restarted:
        client.app.state.simmgr = LocalRelay(restarted, cfg.secret)
        moved = client.post('/api/v1/simulation/robots', headers=one, json=dict(world_id='other', robot_id=rid))
        assert moved.status_code == 409
        assert row_of(client, rid) == before and not restarted.app.state.manager.robots
        assert 'SIM_ROBOT_RESUMED' not in codes(client, rid)


@pytest.mark.parametrize('field', ['request_nonce', 'generation', 'manager_instance_id', 'absent'])
def test_fence_receipt_must_be_this_request(simulation_context, seeded, field):
    """Review R2: a receipt for another request, generation or manager never proves the fence."""
    client, sim, cfg, rid, launcher = simulation_context
    one = csrf(client, 'one')
    assert start(client, one, rid, demo=True).status_code == 201
    before = row_of(client, rid)
    with restart_manager(simulation_context) as restarted:
        relay = LocalRelay(restarted, cfg.secret)
        original = relay.request
        def forged(method, path, body=None):
            result = original(method, path, body)
            if method == 'DELETE':
                from uuid import uuid4
                result[field] = {'request_nonce': str(uuid4()), 'generation': result['generation'] + 1,
                                 'manager_instance_id': str(uuid4()), 'absent': False}[field]
            return result
        relay.request = forged
        client.app.state.simmgr = relay
        assert start(client, one, rid).status_code == 409
        assert row_of(client, rid) == before and not restarted.app.state.manager.robots
