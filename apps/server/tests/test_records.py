"""u07 records skeleton: mark-now stores a real event; clip/joint-log answer 501 (05 §8.1)."""
from datetime import datetime, timedelta

import pytest

from apps.contracts import models as C
from .test_maps import P, auth
from .test_realtime import agent, receive, rt, screen, send, reply, state


def path(seeded, robot='mine', tail='mark-now'):
    return f"{P}/robots/{seeded['robots'][robot]}/records/{tail}"


def test_observed_fall_preserves_last_upright_speed_and_inbox_recipients(client, seeded, rt):
    rid = seeded['robots']['mine']
    headers = auth(client, 'one')

    def sample(fallen, roll, speed):
        return {**state(), 'speed': speed, 'robot_info': {
            'source': 'GO2_DDS', 'attitude': {'roll': roll, 'pitch': 0.},
            'error_code': None, 'fallen': fallen, 'fallen_source': 'imu_tilt_estimate',
        }}

    with agent(client, seeded) as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']
        ag.send_json(sample(False, 0., .4))
        receive(ws, 'state', predicate=lambda x: x.get('speed') == .4)
        ag.send_json(sample(True, 1.5, 0.))
        observed = receive(ws, 'event', predicate=lambda x: x['code'] == 'ROBOT_FALL_OBSERVED')
        ag.send_json(sample(True, 2., 0.))
        ag.send_json(sample(False, 0., 0.))
        receive(ws, 'event', predicate=lambda x: x['code'] == 'ROBOT_FALL_RECOVERED')
    facts = observed['data']['fall']
    assert facts['prior_speed_mps'] == .4
    assert facts['peak_tilt_deg'] == pytest.approx(85.944, abs=.001)
    assert sorted(facts['notification_recipients']) == ['admin', 'one']
    saved = client.get(f'{P}/events/{observed["id"]}', headers=headers)
    assert saved.json()['data']['fall']['peak_tilt_deg'] == pytest.approx(114.592, abs=.001)


def test_mark_now_stores_event_and_reports_clip_not_built(client, seeded):
    headers = auth(client, 'one')
    response = client.post(path(seeded), headers=headers, json={'note': '계단 앞 흔들림'})
    assert response.status_code == 201, response.text
    body = C.RecordMarkResult.model_validate(response.json())
    event, clip = body.event, body.clip
    assert (event.code, event.category, event.severity) == ('RECORD_MARKED', 'ACCOUNT', 'WARN')
    assert event.robot_id == seeded['robots']['mine'] and event.user_id == seeded['users']['one']
    assert event.data['note'] == '계단 앞 흔들림' and event.data['clip'] is True
    assert '기록' in event.message
    assert clip.status == 'NOT_BUILT' and clip.reason == 'CLIP_PIPELINE_NOT_BUILT'
    assert clip.url is None and clip.clip_id is None and clip.event_id == event.id
    assert (clip.start_at, clip.end_at) == (event.at - timedelta(seconds=10), event.at + timedelta(seconds=5))
    # Real row in the existing events table, visible through the ordinary records API.
    stored = client.get(f'{P}/events/{event.id}', headers=headers)
    assert stored.status_code == 200 and stored.json() == response.json()['event']


def test_mark_now_info_has_no_clip_and_policy_is_checked(client, seeded):
    headers = auth(client, 'one')
    info = client.post(path(seeded), headers=headers, json={'severity': 'INFO'})
    assert info.status_code == 201, info.text
    assert info.json()['clip'] is None and info.json()['event']['data']['clip'] is False
    danger = client.post(path(seeded), headers=headers, json={'severity': 'ERROR'})
    assert danger.status_code == 201 and danger.json()['clip']['status'] == 'NOT_BUILT'
    quiet = client.post(path(seeded), headers=headers, json={'severity': 'WARN', 'clip': False})
    assert quiet.status_code == 201 and quiet.json()['clip'] is None
    for bad in ({'severity': 'ERROR', 'clip': False}, {'severity': 'INFO', 'clip': True}, {'note': 'x' * 201}):
        refused = client.post(path(seeded), headers=headers, json=bad)  # server-wide body rule: 400 VALIDATION
        assert refused.status_code == 400 and refused.json()['error']['code'] == 'VALIDATION', (bad, refused.text)


def test_mark_now_uses_robot_read_permission(client, seeded):
    assert client.post(path(seeded, 'theirs'), headers=auth(client, 'one'), json={}).status_code == 404
    assert client.post(path(seeded, 'foreign'), headers=auth(client, 'admin'), json={}).status_code == 404
    assert client.post(path(seeded), json={}).status_code == 401
    admin = client.post(path(seeded), headers=auth(client, 'admin'), json={})
    assert admin.status_code == 201, admin.text


@pytest.mark.parametrize('tail, code', [
    ('clips', 'CLIP_PIPELINE_NOT_BUILT'),
    ('clips/00000000-0000-4000-8000-000000000001', 'CLIP_PIPELINE_NOT_BUILT'),
    ('events/1/joint-log', 'JOINT_LOG_NOT_BUILT'),
])
def test_not_built_answers_501_with_reason_after_permission(client, seeded, tail, code):
    own = client.get(path(seeded, tail=tail), headers=auth(client, 'one'))
    assert own.status_code == 501, own.text
    error = C.ApiError.model_validate(own.json()).error
    assert error.code == code and error.message and '\n' not in error.message
    assert client.get(path(seeded, 'theirs', tail), headers=auth(client, 'one')).status_code == 404


from .test_events import records  # noqa: E402,F401  (진행 중 실행 한 건을 만드는 fixture)


def test_observed_fall_is_tied_to_the_running_run(client, seeded, rt, records):
    """실기 24 · H28: 넘어짐 때 로봇이 돌던 실행이 있으면 사건 run_id 로 묶음, 없으면 비움."""
    from sqlalchemy import create_engine, text
    engine = create_engine(seeded['urls']['migrate'])
    with engine.begin() as conn:
        conn.execute(text("UPDATE runs SET status='RUNNING', ended_at=NULL WHERE id=:id"), {'id': records['run']})
    engine.dispose()
    headers = auth(client, 'one')

    def sample(fallen, roll):
        return {**state(), 'speed': .3, 'robot_info': {'source': 'GO2_DDS', 'attitude': {'roll': roll, 'pitch': 0.},
                'error_code': None, 'fallen': fallen, 'fallen_source': 'imu_tilt_estimate'}}

    with agent(client, seeded) as ag, screen(client, headers) as ws:
        assert reply(ws, send(ws, 'sub', robots=[str(seeded['robots']['mine'])], streams=['state']))['ok']
        ag.send_json(sample(False, 0.))
        receive(ws, 'state', predicate=lambda x: x.get('speed') == .3)
        ag.send_json(sample(True, 1.5))
        observed = receive(ws, 'event', predicate=lambda x: x['code'] == 'ROBOT_FALL_OBSERVED')
    assert observed['run_id'] == str(records['run'])
    assert client.get(f'{P}/events/{observed["id"]}', headers=headers).json()['run_id'] == str(records['run'])
