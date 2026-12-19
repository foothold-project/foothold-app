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
from apps.server.fh_server.simulation import last_vitals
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
    assert vitals['battery_soc'] == 73.25 and vitals['joint_temp_c'] == TEMPS  # link losses only: no charge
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


# S16b (11/29): the time a sim was off counts as charging time (Go2 X charges with the battery out).
# soc + CHARGE_PCT_PER_H x off hours, at most 100. Codex P2 (d80b7259): only a confirmed stop counts (a
# SIM_ROBOT_REMOVED of that body, not a link loss): AGENT_DISCONNECTED alone adds no charge.
def removed(client, seeded, rid, *, ago_s, reason='time_limit', generation=1):
    with Session(client.app.state.engine) as db:
        db.add(Event(org_id=seeded['org'], at=now() - timedelta(seconds=ago_s), category='LINK',
                     code='SIM_ROBOT_REMOVED', severity='INFO', message='종료',
                     data={'robot_id': rid, 'generation': generation, 'reason': reason}))
        db.commit()


def off_for(context, seeded, ago_s, soc=0.0, stop_ago_s=None):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    disconnected(client, seeded, rid, ago_s=ago_s, data={'sim_vitals': {
        'battery_soc': soc, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    if stop_ago_s is not None:
        removed(client, seeded, rid, ago_s=stop_ago_s)
    return start(client, cfg, rid)


def test_empty_sim_stopped_one_hour_ago_starts_charged_by_the_charger_rate(context, seeded):
    vitals = off_for(context, seeded, 3600, stop_ago_s=3602)  # the stop logged just before the link loss
    assert 80 <= vitals['battery_soc'] < 80 + 0.2, vitals


def test_stopped_three_hours_starts_full(context, seeded):
    assert off_for(context, seeded, 3 * 3600, stop_ago_s=3 * 3600)['battery_soc'] == 100


def test_a_link_loss_alone_adds_no_charge(context, seeded):
    vitals = off_for(context, seeded, 3600, soc=12.5)  # body may have kept running: no confirmed stop
    assert vitals['battery_soc'] == 12.5 and vitals['rest_s'] >= 3600


def test_charge_counts_from_the_confirmed_stop_not_the_link_loss(context, seeded):
    vitals = off_for(context, seeded, 3600, stop_ago_s=1800)  # link lost 1 h ago, body stopped 30 min ago
    assert 40 <= vitals['battery_soc'] < 40 + 0.2, vitals   # 30 분 × 80 %/h


def test_an_older_bodys_stop_is_not_this_ones(context, seeded):
    vitals = off_for(context, seeded, 600, stop_ago_s=7200)  # a stop long before this body's last report
    assert vitals['battery_soc'] == 0


def test_off_time_in_the_future_adds_nothing(context, seeded):
    vitals = off_for(context, seeded, -3600, soc=12.5, stop_ago_s=-3600)
    assert vitals['battery_soc'] == 12.5 and vitals['rest_s'] == 0


def test_no_event_starts_from_the_simulator_default(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None  # no vitals: child.mjs --battery-start default 100


def test_server_charge_rate_matches_the_sim_charger():
    import re
    from apps.server.fh_server.simulation import CHARGE_PCT_PER_H
    text = (Path(__file__).resolve().parents[2] / 'simagent' / 'vitals.mjs').read_text()
    amps, amp_hours = map(float, re.search(r'CHARGER = \{ currentA: ([\d.]+), capacityAh: ([\d.]+) \}', text).groups())
    assert CHARGE_PCT_PER_H == 100 * amps / amp_hours == 80


def test_an_out_of_range_recorded_soc_is_still_never_used(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None
    disconnected(client, seeded, rid, ago_s=60, data={'sim_vitals': {
        'battery_soc': 180, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    assert start(client, cfg, rid) is None


# Codex P2 (8a8dbf93): the slot's previous generation was removed by its time limit, then a new generation started,
# reported and lost its link within STOP_MATCH_S. That removal is not this generation's stop: no charge.
def test_a_previous_generations_removal_is_not_this_generations_stop(context, seeded):
    client, cfg, rid = context
    assert start(client, cfg, rid) is None  # generation 1
    removed(client, seeded, rid, ago_s=50, generation=1)
    with Session(client.app.state.engine) as db:
        db.add(Event(org_id=seeded['org'], robot_id=rid, at=now() - timedelta(seconds=40), category='LINK',
                     code='SIM_ROBOT_REQUESTED', severity='INFO', message='요청',
                     data={'robot_id': rid, 'world_id': 'test', 'generation': 2, 'simulation': True}))
        db.commit()
    disconnected(client, seeded, rid, ago_s=20, data={'sim_vitals': {
        'battery_soc': 10.0, 'joint_temp_c': [30] * 12, 'state_age_s': 0}})
    with Session(client.app.state.engine) as db:
        assert last_vitals(db, seeded['org'], rid)['battery_soc'] == 10.0
    removed(client, seeded, rid, ago_s=10, generation=2)  # its own stop does count (10 s of charge)
    with Session(client.app.state.engine) as db:
        assert last_vitals(db, seeded['org'], rid)['battery_soc'] > 10.0
