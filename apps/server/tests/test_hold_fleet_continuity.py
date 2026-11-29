import importlib.util
import json
from pathlib import Path
import sys
from types import SimpleNamespace

import pytest


HOLDER = Path(__file__).resolve().parents[1] / 'tools' / 'hold_fleet.py'


@pytest.fixture
def holder(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    (tmp_path / 'runs').mkdir()
    (tmp_path / 'runs/fleet8.json').write_text(json.dumps([
        {'name': 'K-02', 'robot_id': 'robot', 'owner': 'OWNER'},
    ]))
    (tmp_path / 'runs/hold_missions.json').write_text(json.dumps({
        'K-02': dict(name='inspection', scenario_id='scenario', scenario_version=1,
                     assignment_id='assignment'),
    }))
    monkeypatch.setattr(sys, 'argv', [str(HOLDER)])
    monkeypatch.setitem(sys.modules, 'api', SimpleNamespace(
        Api=object, BASE='http://localhost', accounts=dict))
    spec = importlib.util.spec_from_file_location('isolated_hold_fleet', HOLDER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    yield module
    module.log.close()


def measure_restart(module, monkeypatch, response, duration=31, *, failed_plan=False, user_stop=False):
    clock = SimpleNamespace(now=100.)
    auth = SimpleNamespace(token='test', due=lambda: False, call=lambda *_: {'id': 'owner'})
    monkeypatch.setattr(module, 'Auth', lambda _: auth)
    monkeypatch.setattr(module, 'time', SimpleNamespace(
        monotonic=lambda: clock.now, sleep=lambda _: None, strftime=lambda _: '23:11:20'))
    monkeypatch.setattr(module, 'os', SimpleNamespace(
        path=SimpleNamespace(exists=lambda _: clock.now >= 100. + duration)))

    def state(status, run_id='previous', fail_code=None, **extra):
        return dict(t='state', robot='robot', connection='ONLINE', latched=user_stop, stop_gen=1,
                    location=dict(floor_id='floor', map_version_id='map'),
                    run=dict(status=status, run_id=run_id, fail_code=fail_code), **extra)

    class Socket:
        def __init__(self):
            self.frames = [
                dict(t='lease', robot='robot', holder=dict(holder_type='USER', user={'id': 'owner'}),
                     lease_id='lease'),
                state('COMPLETED', latch_reason='USER_STOP' if user_stop else None),
            ]
            self.starts = []

        def __enter__(self):
            return self

        def __exit__(self, *_):
            pass

        def recv(self, *, timeout):
            clock.now += min(timeout, .05)
            if self.frames:
                return json.dumps(self.frames.pop(0))
            raise TimeoutError

        def send(self, payload):
            frame = json.loads(payload)
            if frame['t'] != 'run.start':
                return
            self.starts.append((clock.now, frame))
            if len(self.starts) == 1:
                self.frames.append(dict(t='reply', id=frame['id'], ok=response is None,
                                        error=dict(code=response)))
            if failed_plan:
                self.frames.append(state('FAILED', frame['run_id'], 'PLAN_UNAVAILABLE'))
            elif len(self.starts) > 1:
                self.frames.append(state('MOVING', frame['run_id']))

    socket = Socket()
    monkeypatch.setattr(module, 'connect', lambda *_, **__: socket)
    module.hold('K-02')
    return socket.starts


@pytest.mark.parametrize('code', ['POLICY_STALE', 'ROBOT_AUTH_PENDING', 'RUN_MOVING', 'SERVER_BUSY'])
def test_transient_start_rejection_retries_within_one_second(holder, monkeypatch, code):
    first, second = measure_restart(holder, monkeypatch, code)
    assert second[0] - first[0] < 1.0
    assert second[1]['run_id'] != first[1]['run_id']


def test_permanent_start_rejection_keeps_existing_cooldown(holder, monkeypatch):
    first, second = measure_restart(holder, monkeypatch, 'RUN_ASSIGNMENT_INVALID')
    assert second[0] - first[0] >= 30


def test_delivered_start_waits_for_robot_feedback(holder, monkeypatch):
    assert len(measure_restart(holder, monkeypatch, None, duration=2)) == 1


def test_plan_preparation_failure_gets_one_quick_retry(holder, monkeypatch):
    first, second = measure_restart(holder, monkeypatch, None, duration=2, failed_plan=True)
    assert second[0] - first[0] < 1.0


def test_human_stop_never_enters_start_retry(holder, monkeypatch):
    assert not measure_restart(holder, monkeypatch, 'POLICY_STALE', duration=2, user_stop=True)
