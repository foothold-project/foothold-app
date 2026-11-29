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


def test_demo_temperature_reports_upward_crossings_without_repeating_at_threshold():
    issue = DemoIncidents(now=lambda: time, temperature=True, person=False)
    runs = SimpleNamespace(current={'status': 'MOVING', 'run_id': 'route'}, _event=Mock())
    binding = SimpleNamespace(run_id='route')
    for time, temperature in enumerate((49, 50, 49, 51, 60, 59, 61)):
        issue.velocity(runs, binding, (0.4, 0., 0.), lambda: {
            'robot_info': {'temperature': {'joints': [temperature] + [30] * 11}},
        })
    assert [(call.args[0], call.args[1]['temperature_c'], call.kwargs['severity'])
            for call in runs._event.call_args_list] == [
        ('DEMO_TEMP_CAUTION', 50, 'warn'), ('DEMO_TEMP_WARNING', 60, 'error')]
