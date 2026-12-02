"""A waypoint may have several sampled actions under the agent WS frame limit."""
import json

from test_scenario_execution import ack, arrive, configure
from test_scenario_run import r


def test_sensor_samples_use_separate_bounded_reports(r):
    configure(r, [])
    arrive(r)
    ack(r)
    steps = []
    for index in range(2):
        samples = [{'elapsed_s': float(i), 'soc': 71.234567 + i / 32} for i in range(60)]
        steps.append(dict(step_idx=index, action='SENSOR_LOG', source='battery', status='SUCCEEDED',
                          failure_code=None, failure_reason=None, photo=None, sensor_log=samples))
    r.runs.performer.results = steps
    r.runs._record_execution()
    reports = list(r.runs.journal.entries.values())
    logs = [report for report in reports if report.get('code') == 'RUN_SENSOR_LOG_RECORDED']
    assert len(logs) == 2
    assert all(len(json.dumps(report, ensure_ascii=False).encode()) <= 4096 for report in reports)
    recorded = next(report for report in reports if report.get('code') == 'RUN_WAYPOINT_RECORDED')['data']
    for expected, logged, reported in zip(steps, logs, recorded['results']['steps'], strict=True):
        assert logged['data']['samples'] == expected['sensor_log']
        assert reported['sensor_log_id'] == logged['data']['log_id']
        assert 'sensor_log' not in reported
