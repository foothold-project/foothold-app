"""SENSOR_LOG lidar/rgb: record frames inside the fixed seconds, upload one file, succeed only on the receipt."""
from concurrent.futures import Future
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import base64
import hashlib
import json
import struct
from types import SimpleNamespace
from uuid import uuid4

import pytest

from foothold_agent.executor.photos import SensorLogClient, validate_log_receipt
from foothold_agent.executor.steps import ExecutionSupport, StepRunner
from test_phone import Clock

JPEG = b'\xff\xd8\xff\xc0\x00\x08\x08\x00\xf0\x01\xa8\x01\xff\xd9'


class Logs:
    def __init__(self):
        self.calls, self.jobs = [], []

    def upload(self, metadata, payload):
        self.calls.append((deepcopy(metadata), payload))
        self.jobs.append(Future())
        return self.jobs[-1]

    def receipt(self, **override):
        return {**self.calls[-1][0], 'log_id': str(uuid4()),
                'stored_at': (datetime.now(timezone.utc) + timedelta(seconds=1)).isoformat(), **override}


class Ring:
    """ScanSource.sample stand-in: a new header seq every call it is told to advance."""
    def __init__(self, clock):
        self.clock, self.seq, self.points = clock, 0, struct.pack('<6f', 1., 0., 0., 0., 2., 0.)

    def advance(self):
        self.seq += 1
        self.item = (self.clock(), dict(seq=self.seq, captured_at=datetime.now(timezone.utc).isoformat()), self.points)

    def __call__(self):
        return getattr(self, 'item', None)


def runner(support, clock, device, seconds):
    return StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=3, now=clock,
                      steps=[dict(action='SENSOR_LOG', params=dict(device=device, seconds=seconds))])


def test_lidar_log_is_advertised_recorded_uploaded_and_receipt_bound():
    clock, logs = Clock(), Logs()
    ring = Ring(clock)
    support = ExecutionSupport(now=clock, lidar_sample=ring, log_uploader=logs)
    keys = {a['key'] for a in support.hello()['actions'] if a['state'] == 'SUPPORTED'}
    assert 'sensor_log.lidar' in keys and 'sensor_log.rgb' not in keys  # no RGB source here
    run = runner(support, clock, 'lidar', 2)
    run.tick()
    for _ in range(8):  # 0.25 s ticks; ring advances every 0.5 s like the 2 Hz L1 ring
        clock.t += .25
        if clock.t % .5 == 0:
            ring.advance()
        run.tick()
    assert len(logs.calls) == 1 and not run.done
    meta, body = logs.calls[0]
    doc = json.loads(body)
    assert meta['device'] == 'lidar' and meta['frame_count'] == len(doc['frames']) == 3  # 0.5 · 1.0 · 1.5 s; 2.0 s is the deadline
    assert meta['sha256'] == hashlib.sha256(body).hexdigest() and meta['byte_length'] == len(body)
    assert doc['format'] == 'foothold-sensor-log/1' and all(f['elapsed_s'] <= 2 for f in doc['frames'])
    assert base64.b64decode(doc['frames'][0]['points']) == ring.points and doc['frames'][0]['count'] == 2
    receipt = logs.receipt()
    logs.jobs[0].set_result(receipt)
    clock.t += .1
    run.tick()
    assert run.done and run.results[0] == dict(step_idx=0, action='SENSOR_LOG', source='lidar', status='SUCCEEDED',
        failure_code=None, failure_reason=None, photo=None, sensor_log_id=receipt['log_id'])


def test_lidar_without_frames_fails_and_bad_receipt_is_never_success():
    clock, logs = Clock(), Logs()
    ring = Ring(clock)
    support = ExecutionSupport(now=clock, lidar_sample=ring, log_uploader=logs)
    support.hello()
    run = runner(support, clock, 'lidar', 1)
    run.tick()
    clock.t += 1.1
    run.tick()
    assert run.done and run.results[0]['failure_code'] == 'DEVICE_UNAVAILABLE' and not logs.calls
    run = runner(support, clock, 'lidar', 1)
    run.tick()
    clock.t += .5
    ring.advance()
    run.tick()
    clock.t += .6
    run.tick()
    logs.jobs[0].set_result(logs.receipt(sha256='0' * 64))
    clock.t += .1
    run.tick()
    assert run.done and run.results[0]['status'] == 'FAILED' and run.results[0]['failure_code'] == 'UPLOAD_FAILED'


def test_rgb_log_uses_sim_camera_stills_at_one_per_second():
    clock, logs = Clock(), Logs()
    requests = []
    def request():
        future = Future()
        future.set_result((JPEG, datetime.now(timezone.utc).isoformat()))
        requests.append(clock.t)
        return future
    support = ExecutionSupport(now=clock, log_uploader=logs, sim_camera=SimpleNamespace(available=True, request=request))
    assert any(a['key'] == 'sensor_log.rgb' and a['state'] == 'SUPPORTED' for a in support.hello()['actions'])
    run = runner(support, clock, 'rgb', 3)
    for _ in range(16):
        run.tick()
        clock.t += .25
    run.tick()
    meta, body = logs.calls[0]
    frames = json.loads(body)['frames']
    assert requests == [0., 1., 2.] and meta['frame_count'] == 3
    assert base64.b64decode(frames[0]['jpeg']) == JPEG and frames[0]['mime'] == 'image/jpeg'


def test_interrupted_recording_restarts_from_zero():
    clock, logs = Clock(), Logs()
    ring = Ring(clock)
    support = ExecutionSupport(now=clock, lidar_sample=ring, log_uploader=logs)
    support.hello()
    run = runner(support, clock, 'lidar', 1)
    run.tick()
    clock.t += .5
    ring.advance()
    run.tick()
    run.interrupt()
    clock.t += 5
    run.resume()
    run.tick()  # fresh window: the earlier frame is dropped
    clock.t += .5
    ring.advance()
    run.tick()
    clock.t += .6
    run.tick()
    assert json.loads(logs.calls[0][1])['frames'][0]['elapsed_s'] == .5 and logs.calls[0][0]['frame_count'] == 1


def test_receipt_validation_and_client_endpoint():
    meta = dict(org_id='o', robot_id='r', run_id='x', waypoint_idx=0, step_idx=0, device='lidar',
                started_at='2026-12-02T04:00:00+00:00', mime='application/json', frame_count=1, byte_length=2,
                sha256='a' * 64, idempotency_key='k')
    good = {**meta, 'started_at': '2026-12-02T04:00:00Z', 'log_id': str(uuid4()), 'stored_at': '2026-12-02T04:00:01Z'}
    assert validate_log_receipt(good, meta)['log_id'] == good['log_id']
    for bad in ({**good, 'device': 'rgb'}, {**good, 'stored_at': '2026-12-02T03:59:59Z'}, {**good, 'log_id': 'nope'},
                {k: v for k, v in good.items() if k != 'log_id'}):
        with pytest.raises(ValueError):
            validate_log_receipt(bad, meta)
    assert (SensorLogClient.PATH, SensorLogClient.MIME) == ('/api/v1/agent/sensor-logs', 'application/json')


def test_without_log_uploader_nothing_new_is_advertised():
    """The hardware path (ros_bridge) passes neither hook: its advertised keys stay exactly as before."""
    clock = Clock()
    support = ExecutionSupport(now=clock, lidar_sample=Ring(clock))
    assert [a['key'] for a in support.hello()['actions']] == ['wait', 'photo.rgb']


def test_plan_steps_accept_file_logs_only_for_devices_the_executor_records():
    from foothold_agent.executor.scenario import validate_steps
    point = lambda device: dict(mission_steps=[dict(action='SENSOR_LOG', params=dict(device=device, seconds=10))],
                                required_capabilities=['sensor_log.' + device])
    steps, required = validate_steps(point('lidar'), file_logs=('lidar', 'rgb'))
    assert steps[0]['params'] == dict(device='lidar', seconds=10) and required == ['sensor_log.lidar']
    assert validate_steps(point('rgb'), file_logs=('rgb',))[1] == ['sensor_log.rgb']
    for device, logs in (('lidar', ('rgb',)), ('depth', ('lidar', 'rgb')), ('lidar', ())):
        with pytest.raises(ValueError, match='EXECUTION_UNAVAILABLE'):
            validate_steps(point(device), file_logs=logs)
