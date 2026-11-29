from types import SimpleNamespace
from unittest.mock import Mock

from foothold_agent.mujoco_bridge.demo_incidents import DemoIncidents


def test_scripted_person_zeroes_only_the_active_demo_route_then_releases():
    time = 0
    issue = DemoIncidents(now=lambda: time, temperature=False, person=True)
    runs = SimpleNamespace(current={'status': 'MOVING', 'run_id': 'route'}, _event=Mock())
    binding = SimpleNamespace(run_id='route')
    move = (0.4, 0., 0.)
    assert issue.velocity(runs, binding, move, dict) == move
    time = 8
    assert issue.velocity(runs, binding, move, dict) == (0., 0., 0.)
    assert issue.velocity(runs, binding, None, dict) == (0., 0., 0.)
    time = 23
    assert issue.velocity(runs, binding, move, dict) == (0., 0., 0.)
    time = 24
    assert issue.velocity(runs, binding, move, dict) == move
    runs._event.assert_called_once_with('DEMO_PERSON_STOP',
        {'run_id': 'route', 'source': 'SIMULATION', 'hold_seconds': 16}, severity='error')


def drive(temperatures):
    issue = DemoIncidents(now=lambda: time, temperature=True, person=False)
    runs = SimpleNamespace(current={'status': 'MOVING', 'run_id': 'route'}, _event=Mock())
    binding = SimpleNamespace(run_id='route')
    for time, temperature in enumerate(temperatures):
        issue.velocity(runs, binding, (0.4, 0., 0.), lambda: {
            'robot_info': {'temperature': {'joints': [temperature] + [30] * 11}},
        })
    return [(call.args[0], call.args[1]['temperature_c'], call.args[1]['rise'], call.kwargs['severity'])
            for call in runs._event.call_args_list]


def test_demo_temperature_reports_each_new_whole_degree_from_50_once():
    # The server re-tiers by the org policy (u9_5), so every degree from 50 up must reach it once.
    assert drive((49, 50, 49.5, 50.7, 51.2, 51.9, 53.4, 60, 59, 60.5, 61)) == [
        ('DEMO_TEMP_CAUTION', 50, 1, 'warn'), ('DEMO_TEMP_CAUTION', 51.2, 1, 'warn'),
        ('DEMO_TEMP_CAUTION', 53.4, 1, 'warn'), ('DEMO_TEMP_WARNING', 60, 1, 'error'),
        ('DEMO_TEMP_WARNING', 61, 1, 'error')]


def test_demo_temperature_rearms_only_after_cooling_below_48_and_stops_at_110():
    calls = drive((52, 48.5, 52, 47.9, 50, 109.5, 110, 115, 120))
    assert calls == [
        ('DEMO_TEMP_CAUTION', 52, 1, 'warn'), ('DEMO_TEMP_CAUTION', 50, 2, 'warn'),
        ('DEMO_TEMP_WARNING', 109.5, 2, 'error'), ('DEMO_TEMP_WARNING', 110, 2, 'error')]
    # Bounded: at most one report per whole degree per rise (50 ... 110).
    assert len(drive([50 + i / 4 for i in range(400)])) == 61
