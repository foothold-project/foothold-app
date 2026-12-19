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


def test_danger_accepts_up_to_110(client):
    admin = csrf(client, 'admin')
    for value in (101, 110):
        response = client.patch(P, headers=admin, json={'joint_temp_danger_c': value})
        assert response.status_code == 200, response.text
        assert client.get(P).json()['joint_temp_danger_c'] == value


def test_tier_fields_are_not_model_overridable():
    with pytest.raises(Exception):
        C.OrgSettingsPatch.model_validate({'model_overrides': {'nvidia-demo': {'joint_temp_caution_c': 40}}})


def demo_temp(s, seq, celsius, code='DEMO_TEMP_CAUTION', **extra):
    # Same shape and severity as mujoco_bridge.demo_incidents sends (no 'rise': an older agent).
    return C.AgentEvent(t='event', code=code, severity='error' if code == 'DEMO_TEMP_WARNING' else 'warn',
        robot_at=None, data={'run_id': s['started']['run_id'], 'source': 'SIMULATION',
        'temperature_c': celsius, 'joint': 'FR_calf', **extra},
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


def demo_robot(s):
    with s['factory'].begin() as db:
        db.get(Robot, s['seeded']['robots']['mine']).demo = True
    save(s, event(s))


def test_exact_threshold_is_in_the_tier_and_bool_is_not_a_temperature(scenario):
    s = scenario
    demo_robot(s)
    save(s, demo_temp(s, 2, 50))
    save(s, demo_temp(s, 3, 60, 'DEMO_TEMP_WARNING'))
    save(s, demo_temp(s, 4, 60., 'DEMO_TEMP_CAUTION'))
    assert temp_events(s) == [('DEMO_TEMP_CAUTION', 'WARN'), ('DEMO_TEMP_WARNING', 'ERROR'),
                              ('DEMO_TEMP_WARNING', 'ERROR')]
    # true is not 1 °C: without a number the agent's own tier stands (never dropped as "below caution").
    assert save(s, demo_temp(s, 5, True))['t'] == 'run.recorded'
    assert temp_events(s)[-1] == ('DEMO_TEMP_CAUTION', 'WARN') and len(temp_events(s)) == 4


def sim_reports(temperatures):
    """What the demo agent (mujoco_bridge.demo_incidents) sends for a temperature trace."""
    from types import SimpleNamespace
    from unittest.mock import Mock
    from foothold_agent.mujoco_bridge.demo_incidents import DemoIncidents
    clock = [0]
    issue = DemoIncidents(now=lambda: clock[0], temperature=True, person=False)
    runs = SimpleNamespace(current={'status': 'MOVING', 'run_id': 'route'}, _event=Mock())
    binding = SimpleNamespace(run_id='route')
    for clock[0], value in enumerate(temperatures):
        issue.velocity(runs, binding, (0.4, 0., 0.), lambda: {
            'robot_info': {'temperature': {'joints': [value] + [30] * 11}}})
    return [(c.args[0], c.args[1], c.kwargs['severity']) for c in runs._event.call_args_list]


def replay(s, reports, seq=2):
    for code, data, severity in reports:
        msg = C.AgentEvent(t='event', code=code, severity=severity, robot_at=None,
            data={**data, 'run_id': s['started']['run_id']},
            agent_instance_id=s['instance'], report_seq=seq, monotonic_s=float(seq))
        assert save(s, msg)['t'] == 'run.recorded'
        seq += 1
    return seq


RISING = [45 + i * 0.7 for i in range(40)]  # 45 ... 72.3 °C


@pytest.mark.parametrize('policy, expected', [
    ({}, [('DEMO_TEMP_CAUTION', 50), ('DEMO_TEMP_WARNING', 60)]),
    ({'joint_temp_caution_c': 55, 'joint_temp_warning_c': 65}, [('DEMO_TEMP_CAUTION', 55), ('DEMO_TEMP_WARNING', 65)]),
    ({'joint_temp_caution_c': 52, 'joint_temp_warning_c': 57}, [('DEMO_TEMP_CAUTION', 52), ('DEMO_TEMP_WARNING', 57)])])
def test_rising_sim_temperature_gives_one_caution_and_one_warning_at_the_stored_tiers(scenario, policy, expected):
    s = scenario
    demo_robot(s)
    if policy:
        assert s['client'].patch(P, headers=auth(s['client']), json=policy).status_code == 200
    replay(s, sim_reports(RISING))
    with s['factory']() as db:
        got = [(e.code, e.data['temperature_c']) for e in db.scalars(select(Event).where(
            Event.code.in_(('DEMO_TEMP_CAUTION', 'DEMO_TEMP_WARNING'))).order_by(Event.at))]
    assert [(code, int(t)) for code, t in got] == expected


def test_cooling_below_48_rearms_the_sim_alert(scenario):
    s = scenario
    demo_robot(s)
    replay(s, sim_reports([45, 51, 53, 47, 51]))
    assert [code for code, _ in temp_events(s)] == ['DEMO_TEMP_CAUTION', 'DEMO_TEMP_CAUTION']
