"""Built-in SLAM contract/state/pair persistence with synthetic data, no robot."""
import copy
import json
from pathlib import Path
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest
from sqlalchemy.orm import Session

from apps.contracts import models as C
from apps.server.fh_server.models import Approval, Floor, MappingSession, Robot, Upload, MapVersion
from apps.server.fh_server.realtime import Peer
from apps.server.fh_server import mapping_storage
from .test_maps import P, auth, maps  # noqa: F401
from .test_mapping import setup, action  # noqa: F401


def start(s):
    http, headers, floor, rid, rt, peer, _ = s
    peer.last_rx = rt.clock()
    response = http.post(P + f'/robots/{rid}/slam/start', headers=headers,
                         json={'floor_id': floor, 'name': '시험 방', 'source': 'point_lio'})
    assert response.status_code == 202, response.text
    return response.json()


def bundle(sid):
    # A supported floor plus a column: source XYZ remains in native USLAM axes.
    cells = [(x, y, 0) for x in range(-40, 40) for y in range(-40, 40)]
    cells += [(30, 30, z) for z in range(1, 12)]
    return dict(session_id=sid, source='point_lio', revision=1, frame_id='world_map', resolution=.05,
        voxels=cells, grid=dict(revision=1, resolution=.05, frame_id='world_map',
            origin=[-2, -2, 0], floor_z=0, width=80, height=80, cells=[1] * 6400), slam_save='UNKNOWN')


def post_bundle(s, body):
    http, _, _, rid, rt, peer, _ = s
    peer.last_rx = rt.clock()
    return http.post(P + f'/agent/robots/{rid}/slam/{body["session_id"]}/bundle',
        headers={'authorization': 'Bearer mapping-token'}, json=body)


def report(s, initial, **changes):
    http, _, floor, rid, _, _, _ = s
    body = dict(t='slam.update', session_id=initial['session_id'], floor_id=floor,
        status='RUNNING', phase='STARTED', revision=1, update_seq=1, command_id=initial['command_id'])
    body.update(changes)
    return http.post(P + f'/agent/robots/{rid}/slam/{initial["session_id"]}/progress',
                     headers={'authorization': 'Bearer mapping-token'}, json=body)


def current(s):
    http, headers, _, rid, _, _, _ = s
    return http.get(P + f'/robots/{rid}/slam', headers=headers).json()


def confirmed_bundle(s, save, monkeypatch):
    monkeypatch.setenv('FH_MAPPING_GLIM_ODOM_TOPIC', '/configured/final_pose')
    pose = dict(provider='glim', source='/configured/final_pose', frame_id='world_map',
        stamp=dict(sec=123, nanosec=456), x=0, y=0, z=0, yaw=0)
    reset = dict(revision=2, seq=1, reset=True, frame_id='world_map', added=[[0, 0, 0]])
    assert report(s, save, source='glim', revision=2, update_seq=1, status='FINALIZING',
        phase='SLAM_SAVED', voxels=reset, odom=pose).status_code == 202
    body = bundle(save['session_id'])
    body.update(source='glim', revision=2, slam_save='SLAM_SAVED', odom=pose)
    body['grid']['revision'] = 2
    return body


def test_start_ack_sequence_revision_and_motion_independence(setup):
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    initial = start(s)
    assert initial['status'] == 'STARTING' and initial['phase'] == 'START_REQUESTED'
    assert initial['times']['server_received_at'] and initial['times']['start_requested_at']
    assert not rt.field_approved(rid)  # no movement approval or lease
    assert http.post(P + f'/robots/{rid}/slam/start', headers=headers, json={'floor_id': floor}).status_code == 409
    command = next(x for x in peer.queue._queue if x.get('t') == 'slam')
    assert command['source'] == 'point_lio' and command['command_id'] == initial['command_id']
    assert not rt.blocked_agent_control(peer, command)
    assert rt.blocked_agent_control(peer, {**command, 'source': 'legacy'})
    assert rt.blocked_agent_control(peer, {**command, 'command_id': str(uuid4())})
    assert report(s, initial, command_id=str(uuid4())).status_code == 202
    assert current(s)['status'] == 'STARTING'
    delta = dict(revision=1, seq=1, reset=True, frame_id='world_map', added=[[-1, 2, 3]], removed=[])
    assert report(s, initial, voxels=delta).status_code == 202
    assert current(s)['status'] == 'RUNNING'
    assert current(s)['voxels']['added'] == [[-1, 2, 3]]
    assert current(s)['times']['first_data_at']
    assert current(s)['times']['start_ack_at']
    report(s, initial, status='FAILED', phase='FAILED', voxels=delta)  # duplicate seq ignored
    assert current(s)['status'] == 'RUNNING'
    report(s, initial, update_seq=2, revision=2, voxels={**delta, 'seq': 2, 'revision': 2, 'reset': False})
    assert current(s)['revision'] == 1
    report(s, initial, update_seq=2, revision=2, voxels={**delta, 'seq': 2, 'revision': 2})
    assert current(s)['revision'] == 2
    report(s, initial, update_seq=3, revision=2, odom=dict(frame_id='other', source='/aft_mapped_to_init',
        stamp=dict(sec=123, nanosec=456), x=0, y=0, z=0, yaw=0))
    assert current(s)['update_seq'] == 2
    # Reconnection invalidates all queued commands; start is not replayed.
    rt.agents[rid] = Peer(socket=None, last_rx=rt.clock())
    assert not rt.mapping.command_allowed(rid, command)
    assert rt.agents[rid].queue.empty()


@pytest.fixture
def agent_mapper(tmp_path,monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2]/'agent'))
    from foothold_agent.mapping.onboard import OnboardRuntime
    from foothold_agent.link.client import Settings
    mapper=OnboardRuntime(NS(connected=True,link_lost=False,reconnect_required=False),NS(),
        Settings('wss://example.invalid/api/v1/agent/ws','fake'),str(uuid4()),
        {'FH_MAPPING_POINT_LIO_FRAME':'world_map','FH_MAPPING_CACHE_DIR':str(tmp_path)},
        request=lambda *args:{'accepted':True})
    # Drive progress through the actual HTTP endpoint explicitly; no fake HTTP
    # acknowledgement may clear reset/tiles before the server receives them.
    yield mapper
    mapper.close();mapper.io.shutdown(wait=True)


def test_agent_pose_z_drift_second_report_is_persisted(setup,agent_mapper):
    pytest.importorskip('numpy',reason='agent SLAM extra required for pose/cloud integration')
    from apps.agent.tests.test_slam_mapping import cloud, pose, FRONTEND, CLOUD
    s=setup
    initial=start(s)
    mapper=agent_mapper
    try:
        mapper.command(next(x for x in s[5].queue._queue if x.get('t')=='slam'))
        mapper.step()
        mapper.services.status='STARTED'
        reports=[]
        for stamp,z in ((1,.3),(2,.301)):
            sample=pose(stamp=stamp,frame='world_map');sample.pose.pose.position.z=z
            mapper.receive(FRONTEND,sample)
            mapper.receive(CLOUD,cloud([[stamp,0,.3]],stamp=stamp,frame='world_map'))
            mapper.step()
            body,_,_=mapper.report_body()
            reports.append(body)
            assert body['grid']['floor_z']==0 and body['tiles']
            assert all(tile['floor_z']==0 for tile in body['tiles'])
            response=report(s,initial,**{k:v for k,v in body.items() if k!='t'})
            assert response.status_code==202,response.text
            saved=current(s)
            assert saved['update_seq']==body['update_seq']
            assert saved['odom']['z']==z
            mapper.reset=False
        assert mapper.core.last_pose[2]==.301
        assert reports[1]['update_seq']>reports[0]['update_seq']
        assert [40,0,6] in current(s)['voxels']['added']
        http,headers,_,rid,_,_,_=s
        tiles=http.get(P+f'/robots/{rid}/slam/{initial["session_id"]}/tiles?revision=1',headers=headers).json()['tiles']
        assert tiles and all(t['floor_z']==0 for t in tiles)
        assert any(t['tile_seq']>=2 for t in tiles)
    finally:
        mapper.close();mapper.io.shutdown(wait=True)


@pytest.mark.parametrize('save_first',[False,True])
def test_cancel_dispatch_has_fresh_id_and_agent_becomes_cancelled(setup,agent_mapper,save_first):
    s=setup;initial=start(s)
    mapper=agent_mapper
    def deliver(op):
        frame=next(x for x in reversed(s[5].queue._queue) if x.get('t')=='slam' and x['op']==op)
        mapper.command(frame);mapper.step()
        return frame
    try:
        started=deliver('start')
        ids={started['command_id']}
        if save_first:
            saved=action(s,'save',initial['session_id']).json()
            ids.add(deliver('save')['command_id'])
            assert saved['command_id']!=started['command_id']
        response=action(s,'cancel',initial['session_id'])
        assert response.status_code==200,response.text
        cancelled=deliver('cancel')
        assert cancelled['command_id'] not in ids
        assert response.json()['command_id']==cancelled['command_id']
        assert current(s)['status']=='CANCELLED'
        assert mapper.core.status=='CANCELLED' and mapper.phase=='UNKNOWN'
    finally:
        mapper.close();mapper.io.shutdown(wait=True)


def test_pair_roundtrip_retries_hash_and_cancel(setup):
    s = setup
    http, headers, _, rid, rt, peer, engine = s
    initial = start(s)
    sid = initial['session_id']
    body = bundle(sid)
    assert post_bundle(s, body).status_code == 409
    save = action(s, 'save', sid).json()
    assert save['phase'] == 'SAVE_REQUESTED' and save['command_id'] != initial['command_id']
    report(s, initial, update_seq=2)  # old start ack cannot resurrect SAVING
    assert current(s)['status'] == 'SAVING'
    response = post_bundle(s, body)
    assert response.status_code == 201, response.text
    saved = response.json()
    assert saved['status'] == 'RECEIVED_ONLY' and saved['slam_save'] == 'UNKNOWN'
    assert saved['terrain_status'] == 'SKIPPED_UNCONFIRMED_SAVE' and saved['terrain_id'] is None
    assert saved['times']['saved_at'] and saved['times']['save_requested_at']
    # Reopening by a historical map version discovers its pair without local browser state.
    version_response = http.get(P + f'/map-versions/{saved["map_version_id"]}', headers=headers)
    assert version_response.status_code == 200, version_response.text
    assert version_response.json()['slam_bundle']['session_id'] == sid
    assert version_response.json()['slam_bundle']['robot_id'] == rid
    assert post_bundle(s, body).json() == saved
    changed = copy.deepcopy(body)
    changed['grid']['cells'][0] = 2
    assert post_bundle(s, changed).status_code == 409
    prefix = P + f'/robots/{rid}/slam/{sid}/bundle'
    manifest = http.get(prefix, headers=headers).json()
    assert manifest['bundle']['name'] == '시험 방'
    assert manifest['bundle']['resolution'] == .05
    assert manifest['terrain_id'] is None and 'terrain' not in manifest
    assert http.get(prefix + '/grid', headers=headers).content == bytes(body['grid']['cells'])
    assert len(http.get(prefix + '/voxels', headers=headers).content) == len(set(body['voxels'])) * 12
    assert http.get(prefix, headers=auth(http, 'two')).status_code == 200  # 팀장 11/30: 조직 안 운영자 누구나
    with Session(engine) as db:
        version = db.get(MapVersion, saved['map_version_id'])
        assert version.resolution == .05 and version.origin_x == -2
        assert version.status == 'PENDING'
        assert db.get(Floor, s[2]).approved_version_id is None
        image = db.get(Upload, version.upload_id)
        assert image.metadata_json['slam_bundle']['frame_id'] == 'world_map'
        from apps.server.fh_server.voxel_links import same_annotation_raster
        assert not same_annotation_raster(version, version, image)  # execution/inheritance still requires approval
    # Late stop acknowledgement does not replace either saved artifact.
    report(s, save, status='FINALIZING', phase='SLAM_SAVED', update_seq=10)
    late = current(s)
    assert late['status'] == 'RECEIVED_ONLY' and late['slam_save'] == 'SLAM_SAVED'
    assert late['terrain_status'] == 'SKIPPED_UNCONFIRMED_SAVE' and late['terrain_id'] is None
    assert late['map_version_id'] == saved['map_version_id'] and late['times']['save_ack_at']
    assert post_bundle(s, body).json()['map_version_id'] == saved['map_version_id']
    next_session = start(s)['session_id']
    action(s, 'save', next_session)
    action(s, 'cancel', next_session)
    assert post_bundle(s, bundle(next_session)).status_code == 409


def test_one_artifact_failure_pins_pair_and_optional_terrain_failure(setup, monkeypatch):
    s = setup
    sid = start(s)['session_id']
    save = action(s, 'save', sid).json()
    body = confirmed_bundle(s, save, monkeypatch)
    original = Path.open
    def broken(path, *args, **kwargs):
        if path.name == 'slam-grid.bin' and args and args[0] == 'xb':
            raise OSError('synthetic storage failure')
        return original(path, *args, **kwargs)
    with monkeypatch.context() as patch:
        patch.setattr(Path, 'open', broken)
        assert post_bundle(s, body).status_code == 503
    assert current(s)['status'] == 'FAILED'
    altered = copy.deepcopy(body)
    altered['grid']['cells'][0] = 2
    assert post_bundle(s, altered).status_code == 409
    with Session(s[-1]) as db:
        assert db.get(MappingSession, sid).result['map_version_id'] is None
    def no_terrain(*args, **kwargs):
        raise OSError('synthetic terrain failure')
    with monkeypatch.context() as patch:
        patch.setattr(mapping_storage, 'convert', no_terrain)
        response = post_bundle(s, body)
    assert response.status_code == 201, response.text
    assert response.json()['status'] == 'SAVED' and response.json()['terrain_status'] == 'FAILED'
    # Exact retry can recover terrain independently, never replacing the saved map.
    retried = post_bundle(s, body)
    assert retried.json()['map_version_id'] == response.json()['map_version_id']
    assert retried.json()['terrain_status'] == 'READY'
    http, headers, floor, rid, _, _, _ = s
    result = http.get(P + f'/robots/{rid}/slam/{sid}/bundle', headers=headers).json()
    assert result['bundle']['completeness'] == 'SLAM_CONFIRMED'
    assert result['terrain']['source_translation']
    with Session(s[-1]) as db:
        version = db.get(MapVersion, response.json()['map_version_id'])
        assert version.status == 'APPROVED' and str(db.get(Floor, floor).approved_version_id) == str(version.id)


def test_cancel_and_token_rotation_during_bundle_processing(setup, monkeypatch):
    s = setup
    sid = start(s)['session_id']
    action(s, 'save', sid)
    original = mapping_storage.encode
    def cancel(bundle):
        encoded = original(bundle)
        with Session(s[-1]) as db:
            db.get(MappingSession, sid).status = 'CANCELLED'
            db.commit()
        return encoded
    monkeypatch.setattr(mapping_storage, 'encode', cancel)
    assert post_bundle(s, bundle(sid)).status_code == 409
    assert current(s)['status'] == 'CANCELLED'


def test_final_send_rechecks_owner(setup, seeded):
    from apps.server.fh_server.models import User
    s = setup
    start(s)
    http, _, _, rid, rt, peer, engine = s
    command = next(x for x in peer.queue._queue if x.get('t') == 'slam')
    sent = []
    class Socket:
        async def send_json(self, body):
            sent.append(body)
    peer.socket = Socket()
    with Session(engine) as db:
        db.get(User, seeded['users']['one']).locked = True  # 시작한 사람이 잠기면 마지막 보내기에서 막힘
        db.commit()
    assert not http.portal.call(rt.send_body, peer, command)
    assert not sent


def test_limits_and_legacy_compatibility(setup):
    s = setup
    initial = start(s)
    sid = initial['session_id']
    assert report(s, initial, voxels=dict(revision=1, seq=1, reset=True, frame_id='m',
        added=[[0, 0, 0]] * 2001)).status_code == 422
    http, _, _, rid, _, _, _ = s
    progress_url = P + f'/agent/robots/{rid}/slam/{sid}/progress'
    assert http.post(progress_url, headers={'authorization': 'Bearer mapping-token'}, content=b'x'*65537).status_code == 413
    action(s, 'save', sid)
    url = P + f'/agent/robots/{rid}/slam/{sid}/bundle'
    assert http.post(url, headers={'authorization': 'Bearer mapping-token',
        'content-length': str(C.MAPPING_BUNDLE_BYTES + 1)}, content=b'x').status_code == 413
    assert C.AgentMappingCommand(op='start', session_id=uuid4(), floor_id=uuid4()).model_dump(mode='json').keys() == {'t','op','session_id','floor_id'}
    assert C.AgentMappingUpdate(session_id=uuid4(), floor_id=uuid4(), status='RUNNING').phase is None
    body = bundle(sid)
    body['grid']['revision'] = 2
    assert post_bundle(s, body).status_code == 422
    # Geometry contracts are provider-neutral; the selected source adapter
    # still rejects odometry from another source for this live session.
    report(s, action(s, 'save', sid).json(), update_seq=1, status='SAVING', phase='SAVE_REQUESTED',
        odom=dict(source='/utlidar/robot_odom', frame_id='map', stamp=dict(sec=123, nanosec=456), x=0,y=0,z=0,yaw=0))
    assert current(s)['odom'] is None


def test_tiles_persist_paginate_catchup_and_reset(setup):
    s = setup
    initial = start(s)
    http, headers, _, rid, rt, peer, engine = s
    sid = initial['session_id']
    def tile(x, seq=1, value=1, revision=1):
        return dict(revision=revision, tile_seq=seq, x=x, y=-1, frame_id='world_map',
                    floor_z=0, cells=[value] * 4096)
    assert report(s, initial, tiles=[tile(i) for i in range(4)]).status_code == 202
    assert report(s, initial, update_seq=2, tiles=[tile(4), tile(5)]).status_code == 202
    url = P + f'/robots/{rid}/slam/{sid}/tiles'
    first = http.get(url, headers=headers, params={'revision': 1}).json()
    assert len(first['tiles']) == 4 and first['update_seq'] == 2
    assert first['next_cursor']
    second = http.get(url, headers=headers, params={'revision': 1, 'cursor': first['next_cursor']}).json()
    assert [t['x'] for t in second['tiles']] == [4, 5] and second['next_cursor'] is None
    # Newly inserted coordinate before the prior cursor is caught by since.
    report(s, initial, update_seq=3, tiles=[tile(-1), tile(0, 2, 2)])
    delta = http.get(url, headers=headers, params={'revision': 1, 'since': 2}).json()
    assert [t['x'] for t in delta['tiles']] == [-1, 0]
    assert delta['tiles'][1]['tile_seq'] == 2 and delta['tiles'][1]['cells'][0] == 2
    report(s, initial, update_seq=4, tiles=[tile(0, 1, 0)])
    assert http.get(url, headers=headers, params={'revision': 1, 'since': 2}).json()['tiles'][1]['cells'][0] == 2
    report(s, initial, update_seq=5, tiles=[{**tile(0, 3), 'frame_id': 'wrong'}])
    assert current(s)['update_seq'] == 4
    # Durable recovery uses a fresh Mapping object, no in-memory tile cache.
    from apps.server.fh_server.mapping import Mapping
    replacement = Mapping(rt, rt.mapping.fail)
    message = C.AgentMappingUpdate(session_id=sid, floor_id=initial['floor_id'], status='RUNNING',
        phase='STARTED', command_id=initial['command_id'], revision=2, update_seq=5, tiles=[tile(7, revision=2)])
    replacement.report(rid, message)
    assert http.get(url, headers=headers, params={'revision': 1}).status_code == 409
    fresh = http.get(url, headers=headers, params={'revision': 2}).json()
    assert [t['x'] for t in fresh['tiles']] == [7]
    assert http.get(url, headers=auth(http, 'two'), params={'revision': 2}).status_code == 200  # 팀장 11/30
    assert not rt.field_approved(rid)


def test_bundle_rechecks_rotated_token_and_changed_base(setup, monkeypatch):
    from apps.server.fh_server.models import Floor
    from apps.server.fh_server.security import digest
    s = setup
    initial = start(s)
    sid = initial['session_id']
    save = action(s, 'save', sid).json()
    body = confirmed_bundle(s, save, monkeypatch)
    original = mapping_storage.encode
    def rotate(bundle):
        result = original(bundle)
        with Session(s[-1]) as db:
            db.get(Robot, s[3]).agent_token_hash = digest('replacement-test-token')
            db.commit()
        return result
    with monkeypatch.context() as patch:
        patch.setattr(mapping_storage, 'encode', rotate)
        assert post_bundle(s, body).status_code == 403
    with Session(s[-1]) as db:
        db.get(Robot, s[3]).agent_token_hash = digest('mapping-token')
        db.commit()
    assert post_bundle(s, body).status_code == 201
    second = start(s)['session_id']
    action(s, 'save', second)
    with Session(s[-1]) as db:
        db.get(Floor, s[2]).approved_version_id = None
        db.commit()
    assert post_bundle(s, bundle(second)).status_code == 409


def test_cross_robot_and_organization_progress_rejected(setup, seeded):
    s = setup
    initial = start(s)
    http, headers, floor, rid, _, _, _ = s
    foreign = str(seeded['robots']['foreign'])
    assert http.post(P + f'/robots/{foreign}/slam/start', headers=headers,
        json={'floor_id': floor}).status_code == 404
    assert http.post(P + f'/agent/robots/{rid}/slam/{initial["session_id"]}/progress',
        headers={'authorization': 'Bearer ' + foreign}, json={}).status_code == 403


def test_unknown_save_can_preserve_pair_and_accept_late_ack(setup):
    s = setup
    initial = start(s)
    sid = initial['session_id']
    report(s, initial, status='UNKNOWN', phase='UNKNOWN', update_seq=1)
    assert post_bundle(s, bundle(sid)).status_code == 409
    save = action(s, 'save', sid).json()
    report(s, save, status='UNKNOWN', phase='UNKNOWN', update_seq=2)
    assert current(s)['status'] == 'UNKNOWN'
    report(s, save, status='RUNNING', phase='STARTED', update_seq=3)
    assert current(s)['status'] == 'UNKNOWN'
    response = post_bundle(s, bundle(sid))
    assert response.status_code == 201 and response.json()['slam_save'] == 'UNKNOWN'
    assert '받은 범위' in response.json()['reason']
    with Session(s[-1]) as db:
        assert db.get(MappingSession, sid).result['bundle']['completeness'] == 'RECEIVED_ONLY'
    report(s, save, status='FINALIZING', phase='SLAM_SAVED', update_seq=4)
    assert current(s)['status'] == 'RECEIVED_ONLY' and current(s)['slam_save'] == 'SLAM_SAVED'
    assert '받은 범위' in current(s)['reason']


@pytest.mark.parametrize('outcome', ['UNKNOWN', 'FAILED'])
def test_unconfirmed_pair_keeps_previous_approved_map_and_never_converts_terrain(setup, monkeypatch, outcome):
    from sqlalchemy import select
    from .test_mapping import start as legacy_start, upload as legacy_upload
    s = setup
    old_sid = legacy_start(s).json()['session_id']
    action(s, 'save', old_sid)
    old_map = legacy_upload(s, old_sid).json()['map']['id']
    initial = start(s)
    save = action(s, 'save', initial['session_id']).json()
    assert report(s, save, status=outcome, phase=outcome, update_seq=1).status_code == 202
    body = bundle(initial['session_id'])
    body['slam_save'] = outcome
    calls = []
    monkeypatch.setattr(mapping_storage, 'convert', lambda *args: calls.append(args))
    first = post_bundle(s, body)
    assert first.status_code == 201, first.text
    saved = first.json()
    assert saved['status'] == 'RECEIVED_ONLY' and saved['slam_save'] == outcome
    assert saved['terrain_status'] == 'SKIPPED_UNCONFIRMED_SAVE' and saved['terrain_id'] is None
    assert '받은 범위' in saved['reason']
    assert post_bundle(s, body).json() == saved
    with Session(s[-1]) as db:
        assert str(db.get(Floor, s[2]).approved_version_id) == old_map
        assert db.get(MapVersion, old_map).status == 'APPROVED'
        assert db.get(MapVersion, saved['map_version_id']).status == 'PENDING'
        approval = db.scalar(select(Approval).where(Approval.target_id == saved['map_version_id']))
        assert approval.status == 'PENDING'
    # Stored pairs remain terminal and immutable despite late reports/actions.
    assert action(s, 'save', initial['session_id']).json()['status'] == 'RECEIVED_ONLY'
    assert action(s, 'cancel', initial['session_id']).status_code == 409
    assert report(s, save, status='FINALIZING', phase='SLAM_SAVED', update_seq=2).status_code == 202
    assert current(s)['status'] == 'RECEIVED_ONLY'
    assert not calls
    assert start(s)['status'] == 'STARTING'  # received data does not hold the active-session index


def test_late_confirmed_bundle_retry_cannot_promote_received_geometry(setup, monkeypatch):
    s = setup
    initial = start(s)
    save = action(s, 'save', initial['session_id']).json()
    body = confirmed_bundle(s, save, monkeypatch)
    body['slam_save'] = 'UNKNOWN'
    calls = []
    monkeypatch.setattr(mapping_storage, 'convert', lambda *args: calls.append(args))
    first = post_bundle(s, body).json()
    body['slam_save'] = 'SLAM_SAVED'
    retry = post_bundle(s, body)
    assert retry.status_code == 201, retry.text
    assert retry.json()['status'] == 'RECEIVED_ONLY' and retry.json()['slam_save'] == 'SLAM_SAVED'
    assert retry.json()['terrain_status'] == 'SKIPPED_UNCONFIRMED_SAVE'
    assert retry.json()['map_version_id'] == first['map_version_id'] and not calls
    http, headers, _, rid, _, _, _ = s
    stored = http.get(P + f'/robots/{rid}/slam/{initial["session_id"]}/bundle', headers=headers).json()
    assert stored['bundle']['slam_save'] == 'UNKNOWN' and stored['bundle']['completeness'] == 'RECEIVED_ONLY'
    with Session(s[-1]) as db:
        assert db.get(Floor, s[2]).approved_version_id is None
        assert db.get(MapVersion, first['map_version_id']).status == 'PENDING'


@pytest.mark.parametrize('source', [None, 'legacy', 'point_lio'])
def test_start_source_compatibility_dispatches_only_explicit_pipeline(setup, source):
    from .test_mapping import upload as legacy_upload
    s = setup
    http, headers, floor, rid, _, peer, _ = s
    request = {'floor_id': floor}
    if source is not None:
        request['source'] = source
    response = http.post(P + f'/robots/{rid}/slam/start', headers=headers, json=request)
    assert response.status_code == 202, response.text
    initial = response.json()
    frame = next(x for x in peer.queue._queue if x.get('t') == 'slam')
    if source == 'point_lio':
        assert initial['status'] == 'STARTING' and frame['pipeline'] == 'point_lio+glim'
    else:
        assert initial['status'] == 'RUNNING' and initial['source'] == 'legacy'
        assert frame == dict(t='slam', op='start', session_id=initial['session_id'], floor_id=floor)
        action(s, 'save', initial['session_id'])
        assert all(set(x) == {'t', 'op', 'session_id', 'floor_id'} for x in peer.queue._queue if x.get('t') == 'slam')
        assert legacy_upload(s, initial['session_id']).status_code == 201


def test_only_mapping_websocket_frames_get_larger_budget(setup):
    from starlette.websockets import WebSocketDisconnect
    http, _, _, _, rt, _, _ = setup
    class Socket:
        def __init__(self, raw):
            self.raw, self.code = raw, None
        async def receive(self):
            return {'type': 'websocket.receive', 'text': self.raw}
        async def close(self, code):
            self.code = code
    for raw in ('x' * 4097, json.dumps('x' * 4097), json.dumps({'t': 'ping', 'pad': 'x'*4097})):
        socket = Socket(raw)
        with pytest.raises(WebSocketDisconnect):
            http.portal.call(lambda: rt.receive(socket, agent=True))
        assert socket.code == 1009
    socket = Socket(json.dumps({'t': 'slam.update', 'pad': 'x'*4097}))
    assert http.portal.call(lambda: rt.receive(socket, agent=True))['t'] == 'slam.update'


def test_pipeline_handoff_is_atomic_and_irreversible(setup, monkeypatch):
    s = setup
    initial = start(s)
    sid = initial['session_id']
    monkeypatch.setenv('FH_MAPPING_GLIM_ODOM_TOPIC', '/configured/final_pose')
    pose = dict(provider='glim', source='/configured/final_pose', frame_id='corrected_map',
                stamp=dict(sec=123, nanosec=456), x=0, y=0, z=0, yaw=0)
    reset = dict(revision=2, seq=1, reset=True, frame_id='corrected_map', added=[[0,0,0]])
    assert report(s, initial, source='glim', revision=2, update_seq=1, voxels=reset, odom=pose).status_code == 409
    assert current(s)['source'] == 'point_lio' and current(s)['revision'] == 1
    save = action(s, 'save', sid).json()
    assert save['pipeline'] == 'point_lio+glim' and save['final_source'] == 'glim'
    assert report(s, save, source='glim', status='FINALIZING', phase='SLAM_SAVED', update_seq=1).status_code == 409
    assert current(s)['source'] == 'point_lio' and current(s)['revision'] == 1
    assert report(s, save, source='glim', revision=2, status='FINALIZING', phase='SLAM_SAVED',
        update_seq=10, voxels=reset, odom=pose).status_code == 202
    final = current(s)
    assert final['source'] == 'glim' and final['revision'] == 2
    assert final['odom']['provider'] == 'glim' and final['odom']['stamp'] == pose['stamp']
    assert report(s, save, source='glim', revision=2, status='FINALIZING', phase='SLAM_SAVED',
        update_seq=11, odom={**pose, 'provider': 'point_lio', 'source': '/aft_mapped_to_init'}).status_code == 409
    assert report(s, save, source='point_lio', revision=3, status='UNKNOWN', phase='UNKNOWN', update_seq=11).status_code == 409
    body = bundle(sid)
    body.update(source='glim', revision=2, frame_id='corrected_map', odom=pose, slam_save='SLAM_SAVED')
    body['grid'].update(revision=2, frame_id='corrected_map')
    response = post_bundle(s, body)
    assert response.status_code == 201, response.text
    assert response.json()['source'] == 'glim' and response.json()['slam_save'] == 'SLAM_SAVED'


def test_source_defaults_config_and_disabled_service_control(setup, monkeypatch):
    from apps.contracts.mapping_sources import ADAPTERS, mapping_adapter
    assert set(ADAPTERS) == {'point_lio', 'glim'}
    assert not mapping_adapter('point_lio').service_control_enabled
    assert mapping_adapter('glim').cloud_source is None and mapping_adapter('glim').odom_source is None
    monkeypatch.setenv('FH_MAPPING_POINT_LIO_ODOM_TOPIC', '/configured/live_pose')
    assert mapping_adapter('point_lio').accepts_odom('/configured/live_pose')
    assert not mapping_adapter('point_lio').accepts_odom('/aft_mapped_to_init')
    http, headers, floor, rid, _, _, _ = setup
    assert http.post(P+f'/robots/{rid}/slam/start', headers=headers,
        json={'floor_id': floor, 'source': 'unitree_uslam'}).status_code == 400
    assert http.post(P+f'/robots/{rid}/slam/start', headers=headers,
        json={'floor_id': floor, 'source': 'glim'}).status_code == 400


def test_current_assignee_cancel_uses_requesting_actor(setup, seeded):
    s = setup
    initial = start(s)
    http, _, _, rid, rt, peer, engine = s
    with Session(engine) as db:
        db.get(Robot, rid).owner_user_id = seeded['users']['two']
        db.commit()
    response = http.post(P+f'/robots/{rid}/slam/cancel', headers=auth(http, 'two'),
                         json={'session_id': initial['session_id']})
    assert response.status_code == 200
    cancel = next(x for x in peer.queue._queue if x.get('op') == 'cancel')
    sent = []
    class Socket:
        async def send_json(self, body):
            sent.append(body)
    peer.socket = Socket()
    assert http.portal.call(rt.send_body, peer, cancel)
    assert sent == [cancel]
    assert post_bundle(s, bundle(initial['session_id'])).status_code == 409  # 취소한 세션
