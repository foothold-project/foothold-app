"""같은 시뮬 몸을 다시 띄울 때 마지막 배터리 · 관절 온도로 시작 (11/29 01:2x: 재기동 뒤 K-04 98 % · 관절 29~30 °C 로 돌아감).

값의 출처는 서버가 마지막으로 받은 상태 보고뿐이다: 시뮬 몸이 끊길 때 서버가 남긴 AGENT_DISCONNECTED 의
data.sim_vitals (test_restart_quiet_disconnect). 그 뒤 흐른 시간은 rest_s 로 넘기고, 식는 계산은 시뮬
(apps/simagent/vitals.mjs) 의 같은 열 모형이 한다. 기록이 없으면 아무것도 보내지 않는다 (시뮬 기본값).
"""
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Event, now
from apps.server.tests.test_simulation import (clean_ros_environment, isolated_manager_startup,  # noqa: F401
    LocalRelay, manager_app)
from apps.simmgr.config import Settings as ManagerSettings, Slot, World
from apps.simmgr.launcher import FakeLauncher
from .test_api import csrf

TEMPS = [52, 51, 50, 49, 48, 47, 46, 45, 44, 43, 42, None]


class Capture(FakeLauncher):
    async def add(self, slot, credentials):
        self.vitals = credentials.get('vitals', 'missing')
        await super().add(slot, credentials)


@pytest.fixture
def context(client, seeded):
    rid = str(uuid4())
    cfg = ManagerSettings({'test': World('test', Path('unused.sdf'), Path('unused.yaml'))},
                          {rid: Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)}, 'x' * 32)
    client.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
    return client, cfg, rid


def disconnected(client, seeded, rid, *, ago_s, data):
    with Session(client.app.state.engine) as db:
        db.add(Event(org_id=seeded['org'], robot_id=rid, at=now() - timedelta(seconds=ago_s), category='LINK',
                     code='AGENT_DISCONNECTED', severity='INFO', message='끊김', data=data))
        db.commit()


def start(client, cfg, rid):
    launcher = Capture()
    with TestClient(manager_app(cfg, launcher), client=('127.0.0.1', 9438)) as sim:
        client.app.state.simmgr = LocalRelay(sim, cfg.secret)
        result = client.post('/api/v1/simulation/robots', headers=csrf(client, 'one'),
                             json=dict(world_id='test', robot_id=rid))
        assert result.status_code == 201, result.text
        sim.portal.call(sim.app.state.manager.remove, rid, result.json()['generation'])
    return launcher.vitals


def test_restart_starts_from_the_last_reported_vitals(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None  # first start: nothing reported yet, simulator defaults
    disconnected(client, seeded, rid, ago_s=900, data={'close_code': 1000, 'notify': False, 'sim_vitals': {
        'battery_soc': 80.0, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    disconnected(client, seeded, rid, ago_s=600, data={'close_code': 1000, 'notify': False, 'sim_vitals': {
        'battery_soc': 73.25, 'joint_temp_c': TEMPS, 'state_age_s': 0.5}})
    # a later link that never reported a state leaves no vitals; the earlier report stays the last one
    disconnected(client, seeded, rid, ago_s=300, data={'close_code': 1006, 'notify': True})
    vitals = start(client, cfg, rid)  # same owner after the manager restart: re-attach (test_sim_restart_keep)
    assert vitals['battery_soc'] == 73.25 and vitals['joint_temp_c'] == TEMPS
    assert 600.5 <= vitals['rest_s'] < 620


def test_malformed_or_foreign_record_is_never_used(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    disconnected(client, seeded, rid, ago_s=60, data={'sim_vitals': {'battery_soc': 180, 'joint_temp_c': [1] * 3}})
    disconnected(client, seeded, seeded['robots']['mine'], ago_s=30, data={'sim_vitals': {
        'battery_soc': 50.0, 'joint_temp_c': [40] * 12, 'state_age_s': 0}})
    assert start(client, cfg, rid) is None


def test_user_delete_ends_the_body_history(context, seeded):
    """Review R3: after the user releases the slot (DELETE), a new start does not inherit the old body's vitals."""
    client, cfg, rid = context
    launcher = Capture()
    with TestClient(manager_app(cfg, launcher), client=('127.0.0.1', 9438)) as sim:
        client.app.state.simmgr = LocalRelay(sim, cfg.secret)
        one = csrf(client, 'one')
        assert client.post('/api/v1/simulation/robots', headers=one, json=dict(world_id='test', robot_id=rid)).status_code == 201
        disconnected(client, seeded, rid, ago_s=5, data={'sim_vitals': {
            'battery_soc': 40.0, 'joint_temp_c': [60] * 12, 'state_age_s': 0}})
        assert client.delete(f'/api/v1/simulation/robots/{rid}', headers=one).status_code == 204
    # the deleted body's own link record can land after the release (audit queue): still the old body
    disconnected(client, seeded, rid, ago_s=0, data={'sim_vitals': {
        'battery_soc': 39.0, 'joint_temp_c': [59] * 12, 'state_age_s': 0}})
    assert start(client, cfg, rid) is None
    assert start(client, cfg, rid) is None  # a later restart still finds only the old body's records
    # the new body's own report after that start is used again
    disconnected(client, seeded, rid, ago_s=0, data={'sim_vitals': {
        'battery_soc': 88.0, 'joint_temp_c': [33] * 12, 'state_age_s': 0}})
    assert start(client, cfg, rid)['battery_soc'] == 88.0
