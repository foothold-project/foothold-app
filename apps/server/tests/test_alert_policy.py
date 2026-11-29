"""Org alert policy (u9_5): stored joint temperature tiers and sound switch, used by the server."""
import pytest
from sqlalchemy import select

from apps.contracts import models as C
from apps.server.fh_server.models import Event, Notification, Robot
from .test_api import csrf
from .test_maps import auth, maps  # noqa: F401 (fixture)
from .test_runs import event, save, scenario, stored  # noqa: F401 (fixture)

P = '/api/v1/org/settings'
DEFAULTS = dict(joint_temp_caution_c=50, joint_temp_warning_c=60, joint_temp_danger_c=70, alert_sound=True)


def test_defaults_round_trip_and_only_admin_writes(client):
    operator = csrf(client, 'one')
    got = client.get(P).json()
    assert {k: got[k] for k in DEFAULTS} == DEFAULTS
    change = dict(joint_temp_caution_c=45, joint_temp_warning_c=55, joint_temp_danger_c=65, alert_sound=False)
    assert client.patch(P, headers=operator, json=change).status_code == 403
    assert {k: client.get(P).json()[k] for k in DEFAULTS} == DEFAULTS
    admin = csrf(client, 'admin')
    result = client.patch(P, headers=admin, json=change)
    assert result.status_code == 200, result.text
    assert {k: result.json()[k] for k in change} == change
    csrf(client, 'two')
    assert {k: client.get(P).json()[k] for k in change} == change


@pytest.mark.parametrize('bad', [
    {'joint_temp_caution_c': 29}, {'joint_temp_caution_c': 101}, {'joint_temp_warning_c': 101},
    {'joint_temp_danger_c': 29}, {'joint_temp_danger_c': 111}, {'joint_temp_caution_c': 50.5},
    {'joint_temp_warning_c': True}, {'joint_temp_danger_c': '70'}, {'alert_sound': 'yes'}, {'alert_sound': 1},
    {'joint_temp_caution_c': None}])
def test_out_of_range_is_400_validation(client, bad):
    admin = csrf(client, 'admin')
    response = client.patch(P, headers=admin, json=bad)
    assert response.status_code == 400, response.text
    assert response.json()['error']['code'] == 'VALIDATION'
    assert {k: client.get(P).json()[k] for k in DEFAULTS} == DEFAULTS


@pytest.mark.parametrize('bad', [
    {'joint_temp_caution_c': 60},                      # == stored warning
    {'joint_temp_caution_c': 65},                      # above stored warning
    {'joint_temp_warning_c': 50},                      # == stored caution
    {'joint_temp_warning_c': 70},                      # == stored danger
    {'joint_temp_danger_c': 55},                       # below stored warning
    {'joint_temp_caution_c': 58, 'joint_temp_warning_c': 57}])
def test_tiers_must_rise_against_merged_values(client, bad):
    admin = csrf(client, 'admin')
    response = client.patch(P, headers=admin, json=bad)
    assert response.status_code == 422, response.text
    assert response.json()['error']['code'] == 'VALIDATION'
    assert {k: client.get(P).json()[k] for k in DEFAULTS} == DEFAULTS


def test_tier_fields_are_not_model_overridable():
    with pytest.raises(Exception):
        C.OrgSettingsPatch.model_validate({'model_overrides': {'nvidia-demo': {'joint_temp_caution_c': 40}}})


def demo_temp(s, seq, celsius, code='DEMO_TEMP_CAUTION'):
    # Same shape and severity as mujoco_bridge.demo_incidents sends.
    return C.AgentEvent(t='event', code=code, severity='error' if code == 'DEMO_TEMP_WARNING' else 'warn',
        robot_at=None, data={'run_id': s['started']['run_id'], 'source': 'SIMULATION',
        'temperature_c': celsius, 'joint': 'FR_calf'},
        agent_instance_id=s['instance'], report_seq=seq, monotonic_s=float(seq))


def temp_events(s):
    with s['factory']() as db:
        return [(e.code, e.severity) for e in db.scalars(select(Event).where(
            Event.code.in_(('DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING'))).order_by(Event.at))]


def test_temperature_alert_tier_follows_stored_policy(scenario):
    s = scenario
    with s['factory'].begin() as db:
        db.get(Robot, s['seeded']['robots']['mine']).demo = True
    save(s, event(s))
    admin = auth(s['client'])

    # Defaults (50 / 60): 57 °C is caution, as the fixed agent tiers were.
    assert save(s, demo_temp(s, 2, 57.))['t'] == 'run.recorded'
    assert temp_events(s) == [('DEMO_TEMP_CAUTION', 'WARN')]

    # Warning lowered to 55: the same 57 °C report is now a warning.
    assert s['client'].patch(P, headers=admin, json={'joint_temp_warning_c': 55}).status_code == 200
    assert save(s, demo_temp(s, 3, 57.))['t'] == 'run.recorded'
    assert temp_events(s)[-1] == ('DEMO_TEMP_WARNING', 'ERROR')

    # Warning raised to 65: a 62 °C "warning" from the agent is only a caution.
    assert s['client'].patch(P, headers=admin, json={'joint_temp_warning_c': 65}).status_code == 200
    assert save(s, demo_temp(s, 4, 62., 'DEMO_TEMP_WARNING'))['t'] == 'run.recorded'
    assert temp_events(s)[-1] == ('DEMO_TEMP_CAUTION', 'WARN')

    # Caution raised to 58: 57 °C is normal. Acknowledged, nothing stored or paged.
    assert s['client'].patch(P, headers=admin, json={'joint_temp_caution_c': 58}).status_code == 200
    with s['factory']() as db:
        pages = len(list(db.scalars(select(Notification))))
    assert save(s, demo_temp(s, 5, 57.))['t'] == 'run.recorded'
    assert len(temp_events(s)) == 3
    with s['factory']() as db:
        assert len(list(db.scalars(select(Notification)))) == pages
