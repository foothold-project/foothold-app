"""SENSOR_LOG lidar/rgb files: agent REST receipt, step-result binding, user download (private PostgreSQL)."""
import base64
import hashlib
import json
import struct
import time
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.models import Event, RunStep, now
from .test_maps import P, auth, maps
from .test_missions import make_mission
from .test_photos import JPEG, photos_record, waypoint
from .test_runs import event, save, scenario, stored, update

CAPS = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
    C.ExecutionCapability(key=key, state='SUPPORTED', reason=None)
    for key in ('sensor_log.lidar', 'sensor_log.rgb', 'wait')])


@pytest.fixture
def log_run(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    mission = make_mission(client, headers, {'name': '라이다 기록', 'steps': [
        {'action': 'SENSOR_LOG', 'params': {'device': 'lidar', 'seconds': 3}},
        {'action': 'SENSOR_LOG', 'params': {'device': 'rgb', 'seconds': 2}}]})
    for point in s['body']['waypoints']:
        point.update(mission_id=mission['id'])
    created = client.post(P + '/scenarios', headers=headers, json=s['body'])
    assert created.status_code == 201, created.text
    s['started'].update(scenario_id=created.json()['id'], run_contract='scenario/2', execution_capability_revision=7)
    assert photos_record(s, event(s), CAPS)['t'] == 'run.recorded'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    time.sleep(1.2)  # recordings below start 1 s ago and end before now, after run start
    return s, headers


def lidar_body(start, frames=2):
    points = struct.pack('<6f', 1., 0., 0., 0., 2., 0.)
    return json.dumps(dict(format='foothold-sensor-log/1', device='lidar', frames=[
        dict(elapsed_s=i * .5, captured_at=(start + timedelta(seconds=i * .5)).isoformat(), frame='lidar_link',
             encoding='xyz_f32le', count=2, points=base64.b64encode(points).decode()) for i in range(frames)])).encode()


def rgb_body(start):
    return json.dumps(dict(format='foothold-sensor-log/1', device='rgb', frames=[
        dict(elapsed_s=0., captured_at=start.isoformat(), mime='image/jpeg', jpeg=base64.b64encode(JPEG).decode())])).encode()


def meta(s, payload, *, device='lidar', step_idx=0, frames=2, start=None, **changes):
    return C.SensorLogUploadMetadata(org_id=s['seeded']['org'], robot_id=s['seeded']['robots']['mine'],
        run_id=UUID(s['started']['run_id']), waypoint_idx=0, step_idx=step_idx, device=device,
        started_at=start, mime='application/json', frame_count=frames, byte_length=len(payload),
        sha256=hashlib.sha256(payload).hexdigest(),
        idempotency_key=f"log-{s['started']['run_id']}-{step_idx}").model_copy(update=changes)


def upload(s, metadata, payload, **headers):
    return s['client'].post(P + '/agent/sensor-logs', content=payload, headers={
        'authorization': 'Bearer fake-test-' + str(s['seeded']['robots']['mine']),
        'content-type': 'application/json', 'x-sensor-log-metadata': metadata.model_dump_json(), **headers})


def results(lidar_id, rgb_id):
    return dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='SENSOR_LOG', source='lidar', status='SUCCEEDED', failure_code=None,
             failure_reason=None, photo=None, sensor_log_id=lidar_id),
        dict(step_idx=1, action='SENSOR_LOG', source='rgb', status='SUCCEEDED', failure_code=None,
             failure_reason=None, photo=None, sensor_log_id=rgb_id)])


def test_lidar_and_rgb_logs_are_stored_bound_and_downloadable(log_run):
    s, headers = log_run
    start = now() - timedelta(seconds=1)
    lidar = lidar_body(start)
    first = upload(s, meta(s, lidar, start=start), lidar)
    assert first.status_code == 200, first.text
    receipt = C.SensorLogUploadReceipt.model_validate(first.json())
    assert upload(s, meta(s, lidar, start=start), lidar).json() == first.json()  # same key replays
    other = lidar_body(start, frames=1)
    assert upload(s, meta(s, other, start=start, frames=1), other).status_code == 409
    rgb = rgb_body(start)
    second = upload(s, meta(s, rgb, device='rgb', step_idx=1, frames=1, start=start), rgb)
    assert second.status_code == 200, second.text
    root = Path(s['client'].app.state.realtime.settings.files_root)
    rows = [e for e in stored(s, Event) if e.code == 'SENSOR_LOG_STORED']
    assert len(rows) == 2 and {e.data['device'] for e in rows} == {'lidar', 'rgb'}
    lidar_row = next(e for e in rows if e.data['device'] == 'lidar')
    assert (root / lidar_row.data['path']).read_bytes() == lidar and lidar_row.message.endswith('라이다 기록 파일을 저장했습니다.')
    assert lidar_row.robot_at == start and 'mission_id' in lidar_row.data  # robot time = recording start

    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    good = results(str(receipt.log_id), second.json()['log_id'])
    swapped = results(second.json()['log_id'], str(receipt.log_id))
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 4, results=swapped))['code'] == 'RUN_REPORT_PLAN'
    unknown = results(str(uuid4()), second.json()['log_id'])
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=unknown))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 6, results=good))['t'] == 'run.recorded'
    step = next(x for x in stored(s, RunStep) if x.idx == 0)
    assert step.status == 'DONE' and step.results['steps'][0]['sensor_log_id'] == str(receipt.log_id)

    path = P + '/sensor-logs/' + str(receipt.log_id)
    assert s['client'].get(path).status_code == 401
    for user, expected in [('two', 404), ('one', 200), ('admin', 200)]:
        response = s['client'].get(path, headers=auth(s['client'], user))
        assert response.status_code == expected, response.text
        if expected == 200:
            assert response.content == lidar and response.headers['cache-control'] == 'private, no-store'


def test_success_without_receipt_or_wrong_step_is_refused(log_run):
    s, _ = log_run
    start = now() - timedelta(seconds=1)
    rgb = rgb_body(start)
    # A lidar step cannot take an rgb file, and an rgb file cannot claim the lidar step.
    assert upload(s, meta(s, rgb, device='rgb', frames=1, start=start), rgb).status_code == 422
    lidar = lidar_body(start)
    assert upload(s, meta(s, lidar, start=start, sha256='0' * 64), lidar).status_code == 422
    late = lidar_body(start, frames=8)  # 3.5 s > fixed 3 s
    assert upload(s, meta(s, late, start=start, frames=8), late).status_code == 422
    assert upload(s, meta(s, lidar, start=start), lidar, **{'content-type': 'image/jpeg'}).status_code == 415
    with pytest.raises(ValueError):
        C.RunStepResult(step_idx=0, action='SENSOR_LOG', source='lidar', status='SUCCEEDED',
                        failure_code=None, failure_reason=None, photo=None)
    assert [e for e in stored(s, Event) if e.code == 'SENSOR_LOG_STORED'] == []


def test_upload_requires_arrived_current_waypoint(log_run):
    s, _ = log_run
    start = now() - timedelta(seconds=1)
    lidar = lidar_body(start)
    save(s, update(s, seq=3, status='CANCELED'))
    assert upload(s, meta(s, lidar, start=start), lidar).status_code == 409
