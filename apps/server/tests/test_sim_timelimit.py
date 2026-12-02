"""Private DB + authenticated synthetic manager; no runtime or real units."""
import asyncio
import time
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, PhonePass, PhoneRevocation, Robot
from apps.server.fh_server.simulation import RelayError
from .test_simulation import (simulation_context, start_slot, clean_ros_environment,
                              isolated_manager_startup)
from .test_sim_recovery import snapshot


async def expire_now(manager):
    manager.expiry_task.cancel()
    await asyncio.gather(manager.expiry_task, return_exceptions=True)
    manager.expiry_task = asyncio.create_task(manager._expire_at(asyncio.get_running_loop().time()))
    await manager.expiry_task


def test_background_deadline_release_revokes_pass_and_allows_next_generation(simulation_context):
    client, sim, cfg, rid, launcher = simulation_context
    result, headers = start_slot(simulation_context)
    assert result.status_code == 201 and result.json()['expires_at']
    assert 1799 <= result.json()['remaining_s'] <= 1800
    assert 1799 <= client.get('/api/v1/simulation/robots').json()['items'][0]['remaining_s'] <= 1800
    before = snapshot(client, rid)
    issued = client.post(f'/api/v1/robots/{rid}/phone-pass', headers=headers,
                         json={'device': str(uuid4()), 'purpose': 'view'})
    assert issued.status_code == 200
    manager = sim.app.state.manager
    sim.portal.call(expire_now, manager)
    # No phone/list request: the lifespan worker must release independently.
    end = time.monotonic() + 5
    while snapshot(client, rid)[0] != 'IDLE' and time.monotonic() < end:
        time.sleep(.05)
    after = snapshot(client, rid)
    assert after[:3] == ('IDLE', None, 1) and after[3] != before[3]
    assert manager.failed is False and not manager.robots
    with Session(client.app.state.engine) as db:
        passes = set(db.scalars(select(PhonePass.jti).where(PhonePass.robot_id == rid)))
        revoked = set(db.scalars(select(PhoneRevocation.jti).where(PhoneRevocation.robot_id == rid)))
        assert passes and passes <= revoked
        events = list(db.scalars(select(Event).where(Event.code == 'SIM_ROBOT_REMOVED')))
        assert len(events) == 1 and events[0].data['reason'] == 'time_limit'
    body = client.get('/api/v1/simulation/robots').json()
    assert body['items'] == body['cleanup'] == []
    assert body['expired'] == [dict(robot_id=rid, owner_id=str(before[1]), generation=1, reason='time_limit')]
    again = client.post('/api/v1/simulation/robots', headers=headers,
                        json={'robot_id': rid, 'world_id': 'test'})
    assert again.status_code == 201 and again.json()['generation'] == 2
    assert client.get('/api/v1/simulation/robots').json()['expired'] == []


def test_background_deadline_retries_after_lost_removal_receipt(simulation_context, monkeypatch):
    client, sim, _, rid, _ = simulation_context
    started, _ = start_slot(simulation_context)
    assert started.status_code == 201
    before = snapshot(client, rid)
    reconcile = client.app.state.simulation_reconcile
    monkeypatch.setattr(client.app.state, 'simulation_reconcile', lambda: None)
    relay = client.app.state.simmgr
    original = relay.request
    nonces = []

    def lose_first_receipt(method, path, body=None):
        result = original(method, path, body)
        if method == 'DELETE':
            nonces.append(body['request_nonce'])
            if len(nonces) == 1:
                raise RelayError()
        return result

    monkeypatch.setattr(relay, 'request', lose_first_receipt)
    sim.portal.call(expire_now, sim.app.state.manager)
    reconcile()
    assert snapshot(client, rid) == ('STOPPING', *before[1:])
    reconcile()
    assert snapshot(client, rid)[:3] == ('IDLE', None, before[2])
    assert len(nonces) == len(set(nonces)) == 2
    next_start, _ = start_slot(simulation_context, 'two')
    assert next_start.status_code == 201, next_start.text


@pytest.mark.parametrize('proof', ['matching', 'wrong_manager', 'failed_cleanup'])
def test_deadline_receipt_with_startup_resource_warning(simulation_context, monkeypatch, proof):
    client, sim, _, rid, launcher = simulation_context
    sim.app.state.preflight = {'resources_ok': False}
    reconcile = client.app.state.simulation_reconcile
    monkeypatch.setattr(client.app.state, 'simulation_reconcile', lambda: None)
    started, _ = start_slot(simulation_context)
    assert started.status_code == 201
    before = snapshot(client, rid)

    async def fail_world_cleanup():
        raise RuntimeError('synthetic world cleanup failure')

    if proof == 'failed_cleanup':
        with monkeypatch.context() as cleanup:
            cleanup.setattr(launcher, 'close_world', fail_world_cleanup)
            sim.portal.call(expire_now, sim.app.state.manager)
    else:
        sim.portal.call(expire_now, sim.app.state.manager)

    relay = client.app.state.simmgr
    original = relay.request
    receipts = []

    def capture(method, path, body=None):
        reply = original(method, path, body)
        if method == 'DELETE':
            if proof == 'wrong_manager':
                reply['manager_instance_id'] = str(uuid4())
            receipts.append(reply)
        return reply

    monkeypatch.setattr(relay, 'request', capture)
    reconcile()
    assert len(receipts) == 1 and receipts[0]['startup_clean'] is False
    if proof == 'matching':
        assert snapshot(client, rid)[:3] == ('IDLE', None, before[2])
        assert start_slot(simulation_context, 'two')[0].status_code == 201
    else:
        assert snapshot(client, rid) == ('STOPPING', *before[1:])


def test_listing_relays_stopping_without_timeout_or_cleanup_card(simulation_context, monkeypatch):
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context)
    assert result.status_code == 201
    manager = sim.app.state.manager

    async def begin():
        entered, release = asyncio.Event(), asyncio.Event()
        original = launcher.stop_agent

        async def paused(slot):
            entered.set()
            await release.wait()
            await original(slot)

        monkeypatch.setattr(launcher, 'stop_agent', paused)
        manager.expiry_task.cancel()
        await asyncio.gather(manager.expiry_task, return_exceptions=True)
        task = asyncio.create_task(manager._expire_at(asyncio.get_running_loop().time()))
        await asyncio.wait_for(entered.wait(), 1)
        return release, task

    release, task = sim.portal.call(begin)
    try:
        started = time.monotonic()
        listed = client.get('/api/v1/simulation/robots')
        assert time.monotonic() - started < 2
        assert listed.status_code == 200
        body = listed.json()
        assert body['manager_error'] is None and body['cleanup'] == []
        assert body['items'][0]['state'] == 'STOPPING'
        assert body['items'][0]['remaining_s'] is not None
    finally:
        async def finish():
            release.set()
            await task
        sim.portal.call(finish)


@pytest.mark.parametrize('broken', ['request_nonce', 'robot_id', 'generation', 'startup_clean'])
def test_expiration_release_requires_existing_bound_removal_proof(simulation_context, broken, monkeypatch):
    client, sim, cfg, rid, launcher = simulation_context
    result, headers = start_slot(simulation_context)
    assert result.status_code == 201
    before = snapshot(client, rid)
    reconcile = client.app.state.simulation_reconcile
    monkeypatch.setattr(client.app.state, 'simulation_reconcile', lambda: None)
    original = client.app.state.simmgr.request
    def corrupt(method, path, body=None):
        result = original(method, path, body)
        if method == 'DELETE':
            result[broken] = (False if broken == 'startup_clean' else
                              99 if broken == 'generation' else str(uuid4()))
        return result
    client.app.state.simmgr.request = corrupt
    sim.portal.call(expire_now, sim.app.state.manager)
    reconcile()
    assert snapshot(client, rid) == ('STOPPING', *before[1:])
    reconcile()
    with Session(client.app.state.engine) as db:
        failures = list(db.scalars(select(Event).where(Event.code == 'SIM_ROBOT_REMOVE_FAILED')))
        assert len(failures) == 1
    listed = client.get('/api/v1/simulation/robots').json()
    assert listed['expired'] == [] and listed['cleanup'][0]['robot_id'] == rid
    client.app.state.simmgr.request = original
    assert client.delete(f'/api/v1/simulation/robots/{rid}', headers=headers).status_code == 204


@pytest.mark.parametrize('broken', ['owner_id', 'robot_id', 'generation'])
def test_stale_completion_does_not_touch_live_generation(simulation_context, broken):
    client, sim, cfg, rid, launcher = simulation_context
    result, headers = start_slot(simulation_context)
    assert result.status_code == 201
    before = snapshot(client, rid)
    original = client.app.state.simmgr.request
    deletes = []
    def stale(method, path, body=None):
        result = original(method, path, body)
        if method == 'GET' and path.startswith('/v1/robots'):
            completed = dict(robot_id=rid, owner_id=str(before[1]), generation=1, reason='time_limit')
            completed[broken] = 99 if broken == 'generation' else str(uuid4())
            result['expired'] = [completed]
        if method == 'DELETE':
            deletes.append(body)
        return result
    client.app.state.simmgr.request = stale
    client.app.state.simulation_reconcile()
    assert snapshot(client, rid) == before and deletes == []
    assert sim.app.state.manager.robots[rid].generation == 1


def test_failed_deadline_cleanup_retains_active_slot_and_no_completion(simulation_context):
    client, sim, cfg, rid, launcher = simulation_context
    result, headers = start_slot(simulation_context)
    assert result.status_code == 201
    before = snapshot(client, rid)
    original = launcher.stop_agent
    async def broken(slot):
        raise RuntimeError('unconfirmed STOP/zero')
    launcher.stop_agent = broken
    sim.portal.call(expire_now, sim.app.state.manager)
    client.app.state.simulation_reconcile()
    assert snapshot(client, rid) == before
    body = client.get('/api/v1/simulation/robots').json()
    assert body['items'][0]['state'] == 'ERROR' and body['expired'] == []
    assert sim.app.state.manager.failed
    launcher.stop_agent = original


def test_keep_world_robot_is_started_again_after_time_limit(simulation_context):
    """지형 코스 상시 로봇 (팀장 12/03 04:03): 시간 만료로만 내려간 상시 세계 몸은 서버가 같은 담당 · 세계로 다시 띄운다."""
    client, sim, _, rid, _ = simulation_context
    client.app.state.sim_keep_worlds = ('test',)
    started, _ = start_slot(simulation_context)
    assert started.status_code == 201
    owner = snapshot(client, rid)[1]
    sim.portal.call(expire_now, sim.app.state.manager)
    end = time.monotonic() + 8
    while snapshot(client, rid)[:3] != ('ACTIVE', owner, 2) and time.monotonic() < end:
        time.sleep(.05)
    assert snapshot(client, rid)[:3] == ('ACTIVE', owner, 2)
    items = client.get('/api/v1/simulation/robots').json()['items']
    assert [(i['robot_id'], i['world_id'], i['generation']) for i in items] == [(rid, 'test', 2)]
    with Session(client.app.state.engine) as db:
        reasons = [e.data['reason'] for e in db.scalars(select(Event).where(Event.code == 'SIM_ROBOT_REMOVED'))]
        assert reasons == ['time_limit']


def test_keep_world_robot_stays_down_after_person_removes_it(simulation_context, seeded, monkeypatch):
    client, sim, _, rid, _ = simulation_context
    monkeypatch.setattr(client.app.state, 'simulation_reconcile', lambda: None)
    client.app.state.sim_keep_worlds = ('test',)
    started, headers = start_slot(simulation_context)
    assert started.status_code == 201
    assert client.delete(f'/api/v1/simulation/robots/{rid}', headers=headers).status_code == 204
    with Session(client.app.state.engine) as db:
        client.app.state.simulation_revive_kept(db, seeded['org'])
    assert snapshot(client, rid)[:3] == ('IDLE', None, 1)


def test_time_limit_outside_keep_worlds_stays_idle(simulation_context, monkeypatch):
    client, sim, _, rid, _ = simulation_context
    client.app.state.sim_keep_worlds = ('terrain_course',)
    started, _ = start_slot(simulation_context)
    assert started.status_code == 201
    sim.portal.call(expire_now, sim.app.state.manager)
    end = time.monotonic() + 5
    while snapshot(client, rid)[0] != 'IDLE' and time.monotonic() < end:
        time.sleep(.05)
    time.sleep(2.5)  # one more background sweep
    assert snapshot(client, rid)[:3] == ('IDLE', None, 1)
