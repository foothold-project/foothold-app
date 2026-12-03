"""Observation uploads/receive-only viewers cannot bypass robot ACLs or command."""
import asyncio
import base64
from dataclasses import replace
from datetime import datetime,timezone
import struct
import time
from uuid import uuid4

import pytest
from starlette.websockets import WebSocketDisconnect

from .test_server_drive import trial as drive_trial
from .test_realtime import agent, app_token, receive, reply, screen, send


@pytest.fixture
def trial(drive_trial, monkeypatch):
    # Isolate media payload/ACL tests from the control socket's liveness timer.
    monkeypatch.setattr(drive_trial.app.state.realtime, 'field_approved', lambda rid: True)
    return drive_trial


# Synthetic 64x36 black JPEG; server tests need no image codec dependency.
JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAkAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD//Z'


def frame(rid,channel='rgb',seq=1):
    header=dict(version='media/1',robot=str(rid),epoch=123,episode_id=None,channel=channel,
        seq=seq,captured_at=datetime.now(timezone.utc).isoformat())
    if channel in ('rgb','depth'):
        header.update(t='media.video',source='go2_depth' if channel=='depth' else 'go2_front',frame='go2_front_camera',
            mime='image/jpeg',width=64,height=36,jpeg=JPEG)
        if channel=='depth': header.update(depth_min_m=.2, depth_max_m=5.)
    else:
        header.update(t='media.points',source='l1',frame='lidar_link',map_version_id=None,pose=None,
            count=1,truncated=False,encoding='xyz_f32le',byte_length=12)
    return header


def closed_after_accept(client, path, headers, code):
    # A pre-accept close is HTTP 403 in uvicorn, so a browser only sees 1006.
    # The relay must accept first: the TestClient then enters the context and
    # the close code arrives as the first (and only) frame, with no media.
    with client.websocket_connect(path, headers=headers) as viewer:
        with pytest.raises(WebSocketDisconnect) as closed:
            pytest.fail('closed viewer received %r' % (receive(viewer),))
    assert closed.value.code == code


def upload(client,rid,header,points=None,token=None):
    return client.post('/api/v1/agent/drive-media/'+header.get('channel','rgb'),headers={
        'authorization':'Bearer '+(token or 'fake-test-'+str(rid))},
        json={'header':header,'points':None if points is None else base64.b64encode(points).decode()})


def test_media_uplink_binary_and_numeric_rejection_reasons(trial, seeded):
    import json
    from datetime import timedelta

    rid = seeded['robots']['mine']
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    def send(socket, packet, payload=b''):
        header = json.dumps(packet).encode()
        raw = struct.pack('!II', len(header) + len(payload), len(header)) + header + payload
        for index in range(0, len(raw), 4096):
            socket.send_bytes(raw[index:index+4096])
        return socket.receive_text()

    with trial.websocket_connect('/api/v1/agent/media-ws', headers=headers) as socket:
        rgb = frame(rid, 'rgb')
        jpg = base64.b64decode(rgb.pop('jpeg'))
        stale = {**rgb, 'captured_at': (datetime.now(timezone.utc)-timedelta(seconds=3)).isoformat()}
        assert send(socket, stale, jpg) == '410'
        assert send(socket, rgb, jpg) == '202'
        time.sleep(.06)
        assert send(socket, rgb, jpg) == '409'
        depth = frame(rid, 'depth')
        assert send(socket, {k:v for k,v in depth.items() if k != 'jpeg'}, jpg) == '202'
        lidar = frame(rid, 'lidar')
        assert send(socket, lidar, struct.pack('<fff', 1, 2, 3)) == '202'
        assert send(socket, {**lidar, 'robot': str(uuid4()), 'seq': 2}, bytes(12)) == '403'
        relay = trial.app.state.realtime.drive_media
        latest = relay.latest[(str(rid), 'rgb')]
        assert latest[1]['jpeg'] == JPEG
        assert relay.media_results['stale'] == 1 and relay.media_results['replay'] == 1


def _ws_send(socket, packet, payload=b''):
    import json
    header = json.dumps(packet).encode()
    raw = struct.pack('!II', len(header) + len(payload), len(header)) + header + payload
    for index in range(0, len(raw), 4096):
        socket.send_bytes(raw[index:index+4096])
    started = time.monotonic()
    return socket.receive_text(), time.monotonic() - started


def test_media_uplink_ack_does_not_wait_for_identity_read(trial, seeded, monkeypatch):
    # 12/03 Go2 X: the 1 s identity read (150~800 ms under load) sat before the ack; the agent waits 0.45 s per
    # frame, so it reconnected about 7 times in 30 s. The read now runs beside the frames.
    from apps.server.fh_server import drive_media
    rid = seeded['robots']['mine']
    relay = trial.app.state.realtime.drive_media
    real = relay.agent_auth
    calls = []
    def slow(headers, channel):
        calls.append(time.monotonic())
        if len(calls) > 1:
            time.sleep(.7)   # a loaded DB: longer than the agent's 0.45 s ack wait
        return real(headers, channel)
    monkeypatch.setattr(relay, 'agent_auth', slow)
    monkeypatch.setattr(drive_media, 'UPLINK_RECHECK', .2)
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    with trial.websocket_connect('/api/v1/agent/media-ws', headers=headers) as socket:
        rgb = frame(rid, 'rgb')
        jpg = base64.b64decode(rgb.pop('jpeg'))
        waits = []
        for seq in range(1, 31):
            code, waited = _ws_send(socket, {**rgb, 'seq': seq, 'captured_at': datetime.now(timezone.utc).isoformat()}, jpg)
            assert code == '202'
            waits.append(waited)
            time.sleep(.04)
        assert max(waits) < .3, waits   # before: one frame per read waited the whole 0.7 s
        assert len(calls) >= 3   # identity re-read while frames flowed


def test_media_uplink_identity_change_still_closes_4403(trial, seeded, monkeypatch):
    from apps.server.fh_server import drive_media
    rid = seeded['robots']['mine']
    relay = trial.app.state.realtime.drive_media
    real = relay.agent_auth
    calls = []
    def changed(headers, channel):
        calls.append(1)
        if len(calls) > 1:
            raise ValueError('agent authentication rejected')
        return real(headers, channel)
    monkeypatch.setattr(relay, 'agent_auth', changed)
    monkeypatch.setattr(drive_media, 'UPLINK_RECHECK', .1)
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    with trial.websocket_connect('/api/v1/agent/media-ws', headers=headers) as socket:
        with pytest.raises(WebSocketDisconnect) as closed:
            socket.receive_text()
    assert closed.value.code == 4403


def test_media_uplink_returns_acceptance_stamp_only_when_asked(trial, seeded):
    # The agent times a channel's next frame from the stamp the period counts from (Codex r4: from the ack it
    # cannot, a 31/5 ms split of a steady 36 ms trip gave a 429). Agents that do not ask keep the bare code.
    import json

    rid = seeded['robots']['mine']
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    relay = trial.app.state.realtime.drive_media

    def send(socket, packet):
        packet = dict(packet)
        jpg = base64.b64decode(packet.pop('jpeg'))
        header = json.dumps(packet).encode()
        raw = struct.pack('!II', len(header) + len(jpg), len(header)) + header + jpg
        for index in range(0, len(raw), 4096):
            socket.send_bytes(raw[index:index+4096])
        return socket.receive_text()

    path = '/api/v1/agent/media-ws'
    with trial.websocket_connect(path, headers={**headers, 'X-FH-Media-Ack': 'accepted-at'}) as socket:
        before = time.monotonic()
        code, stamp, sent = send(socket, frame(rid, 'rgb', 1)).split(' ')
        assert code == '202' and before <= float(stamp) <= float(sent) <= time.monotonic()
        assert float(stamp) == pytest.approx(relay.publishers[str(rid), 'rgb'][2], abs=1e-6)
        assert send(socket, frame(rid, 'rgb', 2)) == '429'   # a rejection carries no stamp
    time.sleep(.06)
    with trial.websocket_connect(path, headers=headers) as socket:
        assert send(socket, frame(rid, 'rgb', 3)) == '202'


def test_media_uplink_spaces_lidar_on_capture_time_only_when_asked(trial, seeded):
    # 12/03 Go2 X: one lidar frame per ack halved 15.4 Hz to 7.7 Hz past a 65 ms trip. An agent that asks keeps
    # two lidar frames in flight; the second may arrive right behind the first, so this relay spaces lidar on the
    # frames' captured_at (65 ms apart) instead of their arrival. rgb keeps the arrival spacing, and an agent
    # that does not ask keeps the arrival spacing for lidar too (and gets no answer header).
    from datetime import timedelta
    from apps.server.fh_server.drive_media import SPACING_HEADER, SPACING_VALUE

    rid = seeded['robots']['mine']
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    path = '/api/v1/agent/media-ws'
    base = datetime.now(timezone.utc)

    def lidar(seq, offset):
        return {**frame(rid, 'lidar', seq), 'captured_at': (base + timedelta(seconds=offset)).isoformat()}

    payload = struct.pack('<fff', 1., 2., 3.)
    with trial.websocket_connect(path, headers={**headers, SPACING_HEADER: SPACING_VALUE}) as socket:
        assert (SPACING_HEADER.encode(), SPACING_VALUE.encode()) in (socket.extra_headers or [])
        assert _ws_send(socket, lidar(1, 0), payload)[0] == '202'
        assert _ws_send(socket, lidar(2, .065), payload)[0] == '202'    # back to back, a sensor period apart
        assert _ws_send(socket, lidar(3, .095), payload)[0] == '429'    # captured 30 ms after the last accepted
        assert _ws_send(socket, lidar(4, .13), payload)[0] == '202'
        assert _ws_send(socket, lidar(5, -.5), payload)[0] == '429'     # an earlier capture: arrival spacing
        for seq, code in ((1, '202'), (2, '429')):
            rgb = frame(rid, 'rgb', seq)
            assert _ws_send(socket, rgb, base64.b64decode(rgb.pop('jpeg')))[0] == code
    time.sleep(.06)
    base = datetime.now(timezone.utc)
    with trial.websocket_connect(path, headers=headers) as socket:
        assert not any(key == SPACING_HEADER.encode() for key, _ in (socket.extra_headers or []))
        assert _ws_send(socket, lidar(11, 0), payload)[0] == '202'
        assert _ws_send(socket, lidar(12, .065), payload)[0] == '429'


def test_media_uplink_limits_duplicate_senders_and_discards_partial_frames(trial, seeded):
    rid = seeded['robots']['mine']
    headers = {'Authorization': 'Bearer fake-test-' + str(rid)}
    path = '/api/v1/agent/media-ws'
    with trial.websocket_connect(path, headers=headers) as socket:
        with pytest.raises(WebSocketDisconnect) as duplicate:
            with trial.websocket_connect(path, headers=headers):
                pass
        assert duplicate.value.code == 4409
        socket.send_bytes(struct.pack('!II', 34, 24) + b'x')
        socket.send_bytes(b'x'*34)
        with pytest.raises(WebSocketDisconnect) as malformed:
            socket.receive_text()
        assert malformed.value.code == 1008
        assert trial.app.state.realtime.drive_media.media_results['framing'] == 1


@pytest.mark.parametrize('cloud_frame', ['lidar_link', 'odom'])
@pytest.mark.parametrize('edges', [False, True])
def test_full_twenty_thousand_point_frame_reaches_viewer(trial, seeded, cloud_frame, edges):
    rid = seeded['robots']['mine']
    header = frame(rid, 'lidar')
    header.update(count=20000, byte_length=240000, frame=cloud_frame,
                  pose=dict(x=0., y=0., z=0., yaw=0.) if cloud_frame == 'odom' else None)
    if edges:
        header['edge_u8'] = base64.b64encode(bytes([255])*20000).decode()
    payload = struct.pack('<fff', 1., 2., 3.)*20000
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/lidar', headers=app_token(trial)) as viewer:
        receive(viewer, 'media.status')
        assert upload(trial, rid, header, payload).status_code == 202
        got = receive(viewer, 'media.points')
        assert got['count'] == 20000 and got['byte_length'] == 240000
        assert got.get('edge_u8') == header.get('edge_u8')
        assert viewer.receive_bytes() == payload


@pytest.mark.parametrize('declared', [1, 20000, 20001])
def test_twenty_thousand_and_one_point_payload_returns_413(trial, seeded, declared):
    rid = seeded['robots']['mine']
    header = dict(frame(rid, 'lidar'), count=declared, byte_length=declared*12)
    assert upload(trial, rid, header, bytes(20001*12)).status_code == 413


@pytest.mark.parametrize('change', ['count', 'length', 'nan', 'range'])
def test_large_frame_still_requires_strict_xyz_layout(trial, seeded, change):
    rid = seeded['robots']['mine']
    header = dict(frame(rid, 'lidar'), count=20000, byte_length=240000)
    payload = bytes(240000)
    if change == 'count': header['count'] = 19999
    elif change == 'length': payload = payload[:-12]
    elif change == 'nan': payload = struct.pack('<f', float('nan')) + payload[4:]
    elif change == 'range': payload = struct.pack('<f', 10001.) + payload[4:]
    assert upload(trial, rid, header, payload).status_code == 400


def test_lidar_upload_bounds_entire_json_envelope(trial, seeded):
    from apps.server.fh_server.drive_media import MAX_POINT_UPLOAD
    rid = seeded['robots']['mine']
    result = trial.post('/api/v1/agent/drive-media/lidar', headers={
        'authorization': 'Bearer fake-test-'+str(rid), 'content-type': 'application/json'},
        content=b' '*(MAX_POINT_UPLOAD+1))
    assert result.status_code == 413


@pytest.mark.parametrize('edge', [None, 'AP8='])
def test_lidar_optional_edges_and_legacy_header_relay_unchanged(trial, seeded, edge):
    rid = seeded['robots']['mine']
    header = frame(rid, 'lidar')
    header.update(count=2, byte_length=24)
    if edge is not None:
        header['edge_u8'] = edge
    payload = struct.pack('<ffffff', 1., 2., 3., 4., 5., 6.)
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/lidar', headers=app_token(trial)) as viewer:
        receive(viewer, 'media.status')
        assert upload(trial, rid, header, payload).status_code == 202
        got = receive(viewer, 'media.points')
        assert got.get('edge_u8') == edge
        assert ('edge_u8' in got) == (edge is not None)
        assert got['count'] == 2 and got['byte_length'] == 24
        assert viewer.receive_bytes() == payload


@pytest.mark.parametrize('edge', [None, 'AAAA', '!!!', '/x=='])
def test_lidar_relay_rejects_invalid_edge_length_or_base64(trial, seeded, edge):
    rid = seeded['robots']['mine']
    header = dict(frame(rid, 'lidar'), edge_u8=edge)
    assert upload(trial, rid, header, struct.pack('<fff', 1., 2., 3.)).status_code == 400


# 결정 79a (11/29): 보기 매체는 구동 관문 (스위치 · 소유 · 일련 · 현장 승인) 과 떨어진다.
# 업로드 = 그 조직에 등록된 (보관 안 된) 로봇의 인증된 에이전트, 보기 = 그 로봇 ROBOT_READ 사용자.
# 구동 (조종권 · cmd · STOP 중계) 은 그대로 server_drive_allowed 가 막는다.
@pytest.mark.parametrize('enabled,listed', [(True, False), (False, True)])
def test_media_does_not_follow_server_drive_permission(drive_trial, seeded, monkeypatch, enabled, listed):
    client = drive_trial
    rt = client.app.state.realtime
    rid = seeded['robots']['mine']
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_enabled=enabled,
        server_drive_robots=frozenset({rid}) if listed else frozenset()))
    owner = app_token(client)
    path = f'/api/v1/robots/{rid}'

    def check_media(seq):
        with client.websocket_connect(path + '/drive-media/rgb', headers=owner) as viewer:
            receive(viewer, 'media.status')
            assert upload(client, rid, frame(rid, seq=seq)).status_code == 202
            assert receive(viewer, 'media.video')['robot'] == str(rid)

    assert client.get(path, headers=owner).json()['server_drive_allowed'] is False
    check_media(1)
    with agent(client, seeded, direct=not enabled) as ws:
        if enabled:
            receive(ws, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
            assert client.get(path, headers=owner).json()['server_drive_allowed'] is True
        else:
            assert client.get(path, headers=owner).json()['server_drive_allowed'] is False
            with screen(client, owner) as control:
                # 연결된 실기 에이전트가 있어도 구동 관문이 닫혀 있으면 조종권을 주지 않는다.
                refused = reply(control, send(control, 'lease.take', rid))
                assert not refused['ok'] and refused['error']['code'] in ('PHONE_DIRECT_REQUIRED', 'FIELD_APPROVAL_REQUIRED')
        time.sleep(.21)
        check_media(2)


@pytest.mark.parametrize('case', ['valid', 'missing-pose', 'map-version', 'map-frame'])
def test_odom_scan_relay_requires_pose_and_never_claims_map(trial, seeded, case):
    rid = seeded['robots']['mine']
    header = frame(rid, 'lidar')
    header.update(frame='odom', pose=dict(x=1., y=2., z=.3, yaw=.5))
    if case == 'missing-pose': header['pose'] = None
    if case == 'map-version': header['map_version_id'] = str(uuid4())
    if case == 'map-frame':
        header.update(frame='map', map_version_id=str(uuid4()))
    points = struct.pack('<fff', 3., 4., 5.)
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/lidar', headers=app_token(trial)) as viewer:
        receive(viewer, 'media.status')
        result = upload(trial, rid, header, points)
        assert result.status_code == (202 if case == 'valid' else 400)
        if case == 'valid':
            got = receive(viewer, 'media.points')
            assert got['frame'] == 'odom' and got['pose'] == header['pose']
            assert got['map_version_id'] is None and viewer.receive_bytes() == points
    assert str(rid) not in trial.app.state.realtime.arbiter.robots


def test_three_channels_relay_media_one_without_control_socket(trial,seeded):
    rid=seeded['robots']['mine']; headers=app_token(trial)
    for channel in ('rgb','lidar','depth'):
        path=f'/api/v1/robots/{rid}/drive-media/{channel}'
        with trial.websocket_connect(path,headers=headers) as viewer:
            assert receive(viewer,'media.status')['episode_id'] is None
            header=frame(rid,channel); points=struct.pack('<fff',1,2,3) if channel=='lidar' else None
            assert upload(trial,rid,header,points).status_code==202
            received=receive(viewer,header['t'])
            assert received['robot']==str(rid) and received['epoch']==123
            if channel=='depth':
                assert received['depth_min_m']==.2 and received['depth_max_m']==5.
            if channel=='lidar': assert viewer.receive_bytes()==points
            # No fresh upload => bounded stale status, not a fabricated last image.
            assert receive(viewer,'media.status')['state'] in ('NO_VIDEO','NO_POINTS')


@pytest.mark.parametrize('channel',['rgb','depth'])
@pytest.mark.parametrize('case',['other-owner','foreign-robot','bad-origin','no-login'])
def test_media_viewer_authentication_and_robot_scope(trial,seeded,case,channel):
    rid=seeded['robots']['mine']; headers=app_token(trial)
    path=f'/api/v1/robots/{rid}/drive-media/{channel}'
    if case=='other-owner': headers=app_token(trial,'two')
    elif case=='foreign-robot': path=f"/api/v1/robots/{seeded['robots']['foreign']}/drive-media/{channel}"
    elif case=='bad-origin': headers={'origin':'https://untrusted.invalid'}
    elif case=='no-login': headers={'origin':'http://testserver'}
    # Permanent denials are browser-visible: 4401 login, 4403 scope or origin.
    closed_after_accept(trial,path,headers,4401 if case=='no-login' else 4403)


@pytest.mark.parametrize('channel',['rgb','depth'])
def test_owner_views_robot_outside_drive_list(trial,seeded,channel):
    # 79a: 'theirs' is outside the drive list. Its owner still watches it (receive-only).
    rid=seeded['robots']['theirs']
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}',headers=app_token(trial,'two')) as viewer:
        assert receive(viewer,'media.status')['robot']==str(rid)


@pytest.mark.parametrize('bad',['binding','oversize','rate','points','command','token','raster','replay'])
def test_invalid_observation_rejected_without_touching_arbiter(trial,seeded,bad):
    rid=seeded['robots']['mine']; channel='lidar' if bad=='points' else 'rgb'
    header=frame(rid,channel); points=None; token=None
    if bad=='binding': header['robot']=str(uuid4())
    if bad=='command': header={'t':'cmd','axes':[.4,0,0]}
    if bad=='oversize': header['jpeg']='A'*100000
    if bad=='points': points=b'wrong'
    if bad=='token': token='fake-wrong-token'
    if bad=='raster': header['width']=65
    if bad in ('rate','replay'):
        assert upload(trial,rid,header).status_code==202
        if bad=='replay': time.sleep(.21)
    result=upload(trial,rid,header,points,token)
    assert result.status_code in (400,403,413,429), result.text
    assert str(rid) not in trial.app.state.realtime.arbiter.robots


def test_viewer_is_receive_only_and_queue_is_latest_one(trial,seeded):
    rid=seeded['robots']['mine']; path=f'/api/v1/robots/{rid}/drive-media/rgb'
    with trial.websocket_connect(path,headers=app_token(trial)) as viewer:
        receive(viewer,'media.status')
        viewer.send_json({'t':'cmd','axes':[.4,0,0]})
        with pytest.raises(WebSocketDisconnect) as closed: viewer.receive_json()
        assert closed.value.code==1008   # policy, not a permission denial
    relay=trial.app.state.realtime.drive_media
    async def bounded():
        key=str(rid),'rgb'; queue=asyncio.Queue(maxsize=1); relay.viewers[key]={queue}
        try:
            for seq in range(100): relay.publish(key,{'seq':seq})
            assert queue.qsize()==1 and (await queue.get())[1]['seq']==99
            class Slow:
                query_params = {}
                async def send_json(self,value): await asyncio.Event().wait()
            queue.put_nowait((time.monotonic(),{},None))
            with pytest.raises(asyncio.TimeoutError): await relay.frames(Slow(),key,queue)
        finally: relay.viewers.pop(key)
    trial.portal.call(bounded)


@pytest.mark.parametrize('channel',['rgb','depth'])
def test_viewer_closes_after_user_lock_and_upload_token_rotation(trial,seeded,channel):
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import User,Robot
    from apps.server.fh_server.security import digest
    rid=seeded['robots']['mine']
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}',headers=app_token(trial)) as viewer:
        receive(viewer,'media.status')
        with Session(trial.app.state.engine) as db:
            db.get(User,seeded['users']['one']).locked=True
            db.get(Robot,rid).agent_token_hash=digest('fake-rotated-token')
            db.commit()
        assert upload(trial,rid,frame(rid,channel)).status_code==403
        # Revocation is seen on the next ACL poll (0.5 s); a NO_VIDEO heartbeat that
        # was already due may go out first. Anything carrying media fails the test.
        def heartbeat_only(body):
            assert body['t']=='media.status' and body['state']=='NO_VIDEO', body
            return False
        with pytest.raises(WebSocketDisconnect) as closed: receive(viewer,predicate=heartbeat_only)
        assert closed.value.code==4401   # locked account: session no longer valid


def test_viewer_cancelled_while_children_unwind_stays_a_scope_cancellation():
    # Starlette's TestClient (and any anyio host) cancels the socket task with a
    # cancel scope right after websocket.disconnect. If that cancel lands while
    # run_tasks is still waiting for its cancelled children, the CancelledError
    # must remain the scope's own; asyncio.gather replaced it with an anonymous
    # one, the scope re-raised it and the session ended as cancelled (flaky
    # CancelledError at `with websocket_connect(...)` exit under load).
    import anyio
    from apps.server.fh_server.drive_media import Relay
    async def scenario():
        unwinding, release = asyncio.Event(), asyncio.Event()
        async def child():
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                unwinding.set()
                await release.wait()
                raise
        async def receive_only():
            raise ValueError('observation socket is receive-only')
        with anyio.CancelScope() as scope:
            async def cancel_during_cleanup():
                await unwinding.wait()
                scope.cancel()
                await asyncio.sleep(0)
                release.set()
            helper = asyncio.create_task(cancel_during_cleanup())
            with pytest.raises(ValueError):
                await Relay.run_tasks(None, [child(), receive_only()])
            await asyncio.sleep(5)
        await helper
        return scope.cancelled_caught
    assert asyncio.run(scenario()) is True


def test_child_failing_after_host_left_cleanup_is_still_retrieved():
    # The host task is cancelled while run_tasks waits for its cancelled children,
    # so it leaves before they finish. A child that then ends with an error must
    # still have that error read, or asyncio logs 'Task exception was never
    # retrieved' when the task is collected.
    import gc
    from apps.server.fh_server.drive_media import Relay
    reported = []
    async def scenario():
        asyncio.get_running_loop().set_exception_handler(lambda loop, context: reported.append(context))
        unwinding, release, finished = asyncio.Event(), asyncio.Event(), asyncio.Event()
        async def child():
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                unwinding.set()
                await release.wait()
                finished.set()
                raise RuntimeError('late child failure')
        async def receive_only():
            raise ValueError('observation socket is receive-only')
        host = asyncio.create_task(Relay.run_tasks(None, [child(), receive_only()]))
        await asyncio.wait_for(unwinding.wait(), 5)
        host.cancel()
        with pytest.raises(asyncio.CancelledError):
            await host
        release.set()
        # Deadline: if settle regresses to gather, the child is cancelled a second
        # time and never sets finished, so fail instead of hanging (Codex 12:46).
        await asyncio.wait_for(finished.wait(), 5)
        for _ in range(3):
            await asyncio.sleep(0)
        del host
        gc.collect()
        await asyncio.sleep(0)
    asyncio.run(scenario())
    gc.collect()
    assert not [c for c in reported if 'never retrieved' in str(c.get('message'))], reported


def test_duplicate_jpeg_frame_headers_are_rejected_before_browser_decode(trial,seeded):
    rid=seeded['robots']['mine']; header=frame(rid)
    raw=base64.b64decode(header['jpeg']); at=raw.index(b'\xff\xc0')
    length=int.from_bytes(raw[at+2:at+4],'big')
    raw=raw[:at]+raw[at:at+2+length]+raw[at:]
    header['jpeg']=base64.b64encode(raw).decode()
    assert upload(trial,rid,header).status_code==400


@pytest.mark.parametrize('bad',['source','missing-range','negative','reversed','rgb-range','payload','oversize','binding','replay','rate','raster'])
def test_depth_relay_rejects_false_or_invalid_depth(trial,seeded,bad):
    rid=seeded['robots']['mine']; header=frame(rid,'depth'); points=None
    if bad=='source': header['source']='go2_front'
    elif bad=='missing-range': del header['depth_min_m']
    elif bad=='negative': header['depth_min_m']=-1.
    elif bad=='reversed': header['depth_min_m']=6.
    elif bad=='rgb-range': header.update(channel='rgb',source='go2_front')
    elif bad=='payload': points=b'fake'
    elif bad=='oversize': header['jpeg']='A'*100000
    elif bad=='binding': header['robot']=str(uuid4())
    elif bad=='raster': header['width']=65
    elif bad in ('replay','rate'):
        assert upload(trial,rid,header).status_code==202
        if bad=='replay': time.sleep(.21)
    result=upload(trial,rid,header,points)
    assert result.status_code in (400,413,429),result.text
    assert str(rid) not in trial.app.state.realtime.arbiter.robots


def test_unknown_channels_rejected_for_both_agent_and_viewer(trial,seeded):
    rid=seeded['robots']['mine']
    header=frame(rid);header['channel']='unknown'
    assert upload(trial,rid,header).status_code==403
    # A channel that can never exist is a malformed request, not a lack of rights.
    closed_after_accept(trial,f'/api/v1/robots/{rid}/drive-media/unknown',app_token(trial),1008)


def test_viewer_over_capacity_is_told_to_try_again(trial,seeded):
    from contextlib import ExitStack
    rid=seeded['robots']['mine']; path=f'/api/v1/robots/{rid}/drive-media/rgb'; headers=app_token(trial)
    with ExitStack() as stack:
        for _ in range(4):
            receive(stack.enter_context(trial.websocket_connect(path,headers=headers)),'media.status')
        closed_after_accept(trial,path,headers,1013)
        # The per-robot limit is checked after Origin, login and ROBOT_READ, so
        # someone without rights cannot learn from 1013 that the channel is busy.
        closed_after_accept(trial,path,app_token(trial,'two'),4403)
        closed_after_accept(trial,path,{'origin':'http://testserver'},4401)
        closed_after_accept(trial,path,{'origin':'https://untrusted.invalid'},4403)
    # Capacity freed: the same authorized viewer is admitted again.
    with trial.websocket_connect(path,headers=headers) as viewer:
        receive(viewer,'media.status')


class RefusedPeer:
    """Peer as uvicorn's Sans-I/O socket behaves: close() returns once the close
    frame is queued; the disconnect only arrives when the peer answers it."""
    def __init__(self, headers=None, answer=True):
        self.headers = headers or {'origin': 'https://untrusted.invalid'}
        self.cookies, self.base_url = {}, 'http://testserver'
        self.accepted, self.closing, self.gone, self.answer = False, None, asyncio.Event(), answer
    async def accept(self): self.accepted = True
    async def close(self, code): self.closing = code
    async def receive(self):
        if not self.accepted: raise RuntimeError('not upgraded')
        if not self.answer: await asyncio.Event().wait()
        await self.gone.wait()
        return {'type': 'websocket.disconnect', 'code': 1000}


async def until(condition, timeout=1):
    async with asyncio.timeout(timeout):
        while not condition(): await asyncio.sleep(.01)


def test_denied_viewer_does_not_hold_upload_slot_and_silent_peer_is_bounded(trial):
    # A refused peer that never answers the close must not hold the upload
    # count (Codex P2), and its wait for the disconnect is bounded.
    relay = trial.app.state.realtime.drive_media
    async def run():
        before = relay.pending; peer = RefusedPeer(answer=False)
        task = asyncio.create_task(relay.viewer(peer, str(uuid4()), 'rgb'))
        await until(lambda: peer.closing is not None)
        assert peer.closing == 4403 and peer.accepted and not task.done()
        assert relay.pending == before and peer not in relay.sockets
        await until(task.done, 2)
        assert relay.refusing == 0
    trial.portal.call(run)


def test_refusal_upgrades_are_capped_until_the_peer_disconnects(trial, seeded):
    # The refusal slot is held until the peer's disconnect arrives, not until
    # close() returns (uvicorn returns at once). Past REFUSE_LIMIT a refusal is
    # a plain pre-accept close (HTTP 403). Uploads use their own count.
    from apps.server.fh_server.drive_media import REFUSE_LIMIT
    relay = trial.app.state.realtime.drive_media
    rid = seeded['robots']['mine']
    peers = [RefusedPeer() for _ in range(REFUSE_LIMIT)]; tasks = []
    async def start():
        tasks.extend(asyncio.create_task(relay.viewer(p, str(uuid4()), 'rgb')) for p in peers)
        await until(lambda: all(p.closing is not None for p in peers))
        await asyncio.sleep(.1)   # close() returned; the disconnect has not come
        assert all(p.accepted and p.closing == 4403 for p in peers)
        assert relay.refusing == REFUSE_LIMIT and not any(t.done() for t in tasks)
        extra = RefusedPeer(); await relay.viewer(extra, str(uuid4()), 'rgb')
        assert extra.closing == 4403 and extra.accepted is False
    trial.portal.call(start)
    assert upload(trial, rid, frame(rid)).status_code == 202
    async def finish():
        for p in peers: p.gone.set()
        await until(lambda: all(t.done() for t in tasks))
        assert relay.refusing == 0
        late = RefusedPeer(); late.gone.set()
        await relay.viewer(late, str(uuid4()), 'rgb')
        assert late.accepted and late.closing == 4403
    trial.portal.call(finish)


def test_reconnect_storm_on_full_channel_leaves_uploads_working(trial, seeded, monkeypatch):
    # Codex P2: authorized reconnects to a full channel each held an upload
    # slot through their ACL read and shared its executor, so uploads got 403.
    from contextlib import ExitStack
    relay = trial.app.state.realtime.drive_media
    rid = seeded['robots']['mine']; path = f'/api/v1/robots/{rid}/drive-media/rgb'
    with ExitStack() as stack:
        for _ in range(4):
            receive(stack.enter_context(trial.websocket_connect(path, headers=app_token(trial))), 'media.status')
        def slow(*args):
            time.sleep(.3)   # a slow ACL read occupies an executor worker
        monkeypatch.setattr(relay, 'viewer_auth', slow)
        peers = [RefusedPeer({'authorization': 'Bearer fake-test'}) for _ in range(24)]; tasks = []
        for p in peers: p.gone.set()
        async def storm():
            tasks.extend(asyncio.create_task(relay.viewer(p, str(rid), 'rgb')) for p in peers)
            await asyncio.sleep(.05)
            assert relay.pending == 0
        trial.portal.call(storm)
        for seq in (1, 2):
            assert upload(trial, rid, frame(rid, seq=seq)).status_code == 202
            time.sleep(.21)
        async def drain():
            await until(lambda: all(t.done() for t in tasks), 5)
        trial.portal.call(drain)
        assert {p.closing for p in peers} == {1013}


@pytest.mark.parametrize('error',['db','timeout'])
def test_transient_failure_before_accept_is_retryable_not_denied(trial,seeded,monkeypatch,error):
    from sqlalchemy.exc import OperationalError
    relay=trial.app.state.realtime.drive_media
    def broken(*args):
        raise OperationalError('select', {}, Exception('fake-test')) if error=='db' else TimeoutError()
    monkeypatch.setattr(relay,'viewer_auth',broken)
    rid=seeded['robots']['mine']
    closed_after_accept(trial,f'/api/v1/robots/{rid}/drive-media/rgb',app_token(trial),1013)


@pytest.mark.parametrize('case',['recheck-db','send-timeout','revoked'])
def test_after_accept_transient_is_1013_and_revocation_is_4403(trial,seeded,monkeypatch,case):
    from sqlalchemy.exc import OperationalError
    relay=trial.app.state.realtime.drive_media
    rid=seeded['robots']['mine']
    if case=='send-timeout':
        async def stalled(ws,key,queue):
            raise asyncio.TimeoutError()
        monkeypatch.setattr(relay,'frames',stalled)
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/rgb',headers=app_token(trial)) as viewer:
        if case=='recheck-db':
            receive(viewer,'media.status')
            def broken(*args):
                raise OperationalError('select', {}, Exception('fake-test'))
            monkeypatch.setattr(relay,'viewer_auth',broken)
        elif case=='revoked':
            receive(viewer,'media.status')
            set_robot(seeded,'mine',owner_user_id=None)   # physical robot loses its owner gate
        def heartbeat_only(body):
            assert body['t']=='media.status', body
            return False
        with pytest.raises(WebSocketDisconnect) as closed: receive(viewer,predicate=heartbeat_only)
    assert closed.value.code==(4403 if case=='revoked' else 1013)


def run_slam_reader(client, rid, channel, monkeypatch):
    """Fake DDS supplies one SDK-shaped sample; route the agent's HTTP bytes into ASGI."""
    from io import BytesIO
    from pathlib import Path
    from threading import Timer
    from types import SimpleNamespace as NS
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / 'agent'))
    from foothold_agent.go2_direct import uslam
    from foothold_agent.go2_direct.media import Publisher, Source

    header = NS(stamp=NS(sec=1, nanosec=0), frame_id='world')
    xyz = struct.pack('<fff', 1., 2., 3.)
    def subscribe(topic, callback, *, odometry=False):
        if topic == uslam.CLOUD:
            callback(NS(header=header, width=4001, height=1, point_step=12, row_step=4001*12,
                        data=xyz*4001, is_bigendian=False,
                        fields=[NS(name=n, offset=i*4, datatype=7, count=1) for i, n in enumerate('xyz')]))
        elif topic == uslam.LOCALIZATION:
            assert odometry
            callback(NS(header=header, child_frame_id='body', pose=NS(pose=NS(
                position=NS(x=1., y=-2., z=.5), orientation=NS(w=1., x=0., y=0., z=0.)))))
        return NS(Close=lambda: None)

    config = NS(robot=rid, approval=NS(robot_serial='fake'), link=NS(
        url='wss://testserver/api/v1/agent/ws', token='fake-test-'+rid))
    publisher = Publisher(config, {}, NS(cloud_bus=NS(subscribe=subscribe)),
                          source_factory=lambda *args: Source(*args, include_depth=False, authorize=lambda *_: None))
    posted = []
    def open_request(request, timeout):
        response = client.post(request.full_url, headers=dict(request.header_items()), content=request.data)
        publisher.source.close()
        assert response.status_code == 202, response.text
        posted.append(request.full_url)
        stream = BytesIO(response.content)
        stream.status = response.status_code
        return stream
    publisher.opener = NS(open=open_request)
    deadline = Timer(3, publisher.source.close)
    deadline.start()
    try:
        uslam.Reader(publisher.source, channel).run()
        assert posted == [publisher.url(channel)]
    finally:
        deadline.cancel()
        publisher.source.close()
        publisher.executor.shutdown()


@pytest.mark.parametrize('channel', ['slam', 'slam_pose'])
def test_slam_upload_to_viewer_and_screen_state(trial, seeded, monkeypatch, channel):
    from apps.server.fh_server import drive_media
    monkeypatch.setattr(drive_media, 'SLAM_TTL', .3)
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    header = dict(version='media/1', robot=rid, epoch=3, episode_id=None, channel=channel,
                  seq=1, captured_at=datetime.now(timezone.utc).isoformat(), frame='world')
    payload = None
    if channel == 'slam':
        header.update(t='media.slam_points', source='rt/uslam/frontend/cloud_world_ds',
                      count=4000, truncated=True, encoding='xyz_f32le', byte_length=48000)
        payload = struct.pack('<fff', 1., 2., 3.) * 4000
    else:
        header.update(t='media.slam_pose', source='rt/uslam/localization/odom', child_frame='body',
                      pose=dict(x=1., y=-2., z=.5, yaw=.25))
    with trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}', headers=app_token(trial)) as viewer:
        assert receive(viewer, 'media.status')['state'] == 'NO_SLAM'
        assert upload(trial, rid, header, payload, token='wrong-token').status_code == 403
        assert upload(trial, rid, header, b'invalid').status_code == 400
        run_slam_reader(trial, rid, channel, monkeypatch)
        received = receive(viewer, header['t'])
        assert received['source'] == header['source'] and received['frame'] == 'world'
        if payload is None:
            assert received['pose'] == dict(x=1., y=-2., z=.5, yaw=0.)
            assert rt.screen_state(rid)['slam_pose'] == received
            monkeypatch.setattr(rt, 'field_approved', lambda _: False)
            assert 'slam_pose' not in rt.screen_state(rid)
            monkeypatch.setattr(rt, 'field_approved', lambda _: True)
        else:
            assert received['count'] == 4000 and received['byte_length'] == 48000 and received['truncated']
            assert viewer.receive_bytes() == payload
        status = receive(viewer, 'media.status')
        assert status['state'] == 'NO_SLAM' and status['reason'] == 'SLAM 자료 없음'
        assert 'slam_pose' not in rt.screen_state(rid)
    assert rid not in rt.arbiter.robots


# S9: simulation robots have no phone listener, so sim video and lidar go
# through this relay. Physical gates (drive switch, owner, serial, field
# approval) do not apply to a sim; org, archive and ROBOT_READ still do.
def set_robot(seeded, key, **fields):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session as DBSession
    from apps.server.fh_server.models import Robot
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Robot, seeded['robots'][key])
        for name, value in fields.items():
            setattr(row, name, value)
        db.commit()
    engine.dispose()


def refused_viewer(client, rid, channel, headers):
    closed_after_accept(client, f'/api/v1/robots/{rid}/drive-media/{channel}', headers, 4403)


@pytest.fixture
def sim(drive_trial, seeded, monkeypatch):
    # Every physical gate closed: drive list empty, no serial, field not approved.
    for key in ('mine', 'theirs', 'foreign'):
        set_robot(seeded, key, simulation=True, serial=None, field_approval_expires_at=None)
    rt = drive_trial.app.state.realtime
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_robots=frozenset()))
    monkeypatch.setattr(rt, 'field_approved', lambda rid: False)
    return drive_trial


@pytest.mark.parametrize('viewer_name', ['one', 'admin'])
@pytest.mark.parametrize('channel', ['rgb', 'lidar'])
def test_sim_robot_media_relays_without_physical_gates(sim, seeded, channel, viewer_name):
    rid = seeded['robots']['mine']
    with sim.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}',
                               headers=app_token(sim, viewer_name)) as viewer:
        receive(viewer, 'media.status')
        points = struct.pack('<fff', 1., 2., 3.) if channel == 'lidar' else None
        assert upload(sim, rid, frame(rid, channel), points).status_code == 202
        got = receive(viewer, 'media.points' if channel == 'lidar' else 'media.video')
        assert got['robot'] == str(rid)
        if points:
            assert viewer.receive_bytes() == points


def test_sim_viewer_without_read_rights_refused(sim, seeded):
    # 'two' is an operator in the same org who does not own 'mine'.
    refused_viewer(sim, seeded['robots']['mine'], 'rgb', app_token(sim, 'two'))


@pytest.mark.parametrize('case', ['archived', 'other-org'])
def test_archived_or_other_org_sim_refused(sim, seeded, case):
    from apps.server.fh_server.models import now
    key = 'mine' if case == 'archived' else 'foreign'
    if case == 'archived':
        set_robot(seeded, 'mine', archived_at=now())
    rid = seeded['robots'][key]
    assert upload(sim, rid, frame(rid)).status_code == 403
    refused_viewer(sim, rid, 'rgb', app_token(sim, 'admin'))
    refused_viewer(sim, rid, 'rgb', app_token(sim))


@pytest.mark.parametrize('channel', ['rgb', 'depth', 'lidar'])
@pytest.mark.parametrize('gate', ['switch-off', 'drive-list', 'owner', 'serial', 'field'])
def test_physical_robot_media_relays_with_drive_gate_closed(drive_trial, seeded, monkeypatch, gate, channel):
    # 79a: 실기 Go2 X 는 구동 관문이 닫힌 채 카메라 · 깊이 · 라이다를 올리고 앱이 본다. 구동은 거절 그대로.
    rid = seeded['robots']['mine']
    rt = drive_trial.app.state.realtime
    monkeypatch.setattr(rt, 'field_approved', lambda r: gate != 'field')
    if gate == 'switch-off':
        monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_enabled=False))
    elif gate == 'drive-list':
        monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_robots=frozenset()))
    elif gate == 'owner':
        set_robot(seeded, 'mine', owner_user_id=None)
    elif gate == 'serial':
        set_robot(seeded, 'mine', serial='')
    admin = app_token(drive_trial, 'admin')
    assert drive_trial.get(f'/api/v1/robots/{rid}', headers=admin).json()['server_drive_allowed'] is False
    points = struct.pack('<fff', 1., 2., 3.) if channel == 'lidar' else None
    viewers = ['admin'] if gate == 'owner' else ['admin', 'one']
    for seq, name in enumerate(viewers, 1):
        if seq > 1:
            time.sleep(1.05)  # past the 1 s seed lifetime, so the next viewer starts from media.status
        with drive_trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}',
                                           headers=app_token(drive_trial, name)) as viewer:
            receive(viewer, 'media.status')
            assert upload(drive_trial, rid, frame(rid, channel, seq=seq), points).status_code == 202
            got = receive(viewer, 'media.points' if channel == 'lidar' else 'media.video')
            assert got['robot'] == str(rid) and got['channel'] == channel
            if points:
                assert viewer.receive_bytes() == points


def test_physical_media_still_requires_read_rights_and_registration(drive_trial, seeded, monkeypatch):
    from apps.server.fh_server.models import now
    rid = seeded['robots']['mine']
    rt = drive_trial.app.state.realtime
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_enabled=False))
    # 같은 조직이지만 담당이 아닌 운영자 · 모르는 에이전트 토큰 · 다른 조직 로봇 · 보관된 로봇.
    refused_viewer(drive_trial, rid, 'depth', app_token(drive_trial, 'two'))
    assert upload(drive_trial, rid, frame(rid, 'depth'), token='fake-test-unknown').status_code == 403
    foreign = seeded['robots']['foreign']
    assert upload(drive_trial, foreign, frame(foreign, 'depth')).status_code == 403
    refused_viewer(drive_trial, foreign, 'depth', app_token(drive_trial, 'admin'))
    set_robot(seeded, 'mine', archived_at=now())
    assert upload(drive_trial, rid, frame(rid, 'depth')).status_code == 403
    refused_viewer(drive_trial, rid, 'depth', app_token(drive_trial, 'admin'))


def test_physical_battery_and_lidar_device_reach_screen_api_with_drive_gate_closed(drive_trial, seeded, monkeypatch):
    # 79a: 배터리 · 라이다 상태는 에이전트 state 로 오고, 구동 관문이 닫혀도 화면용 API 에 실린다.
    from .test_realtime import state as agent_state
    rid = seeded['robots']['mine']
    rt = drive_trial.app.state.realtime
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_enabled=False))
    admin = app_token(drive_trial, 'admin')
    lidar = dict(key='go2-lidar', kind='LIDAR', label='라이다', state='OK')
    with agent(drive_trial, seeded, direct=True) as ws:
        report = agent_state(devices_changed=[lidar])
        report['battery'] = {'soc': 61, 'voltage': 27.9}
        ws.send_json(report)
        deadline = time.monotonic() + 3
        while True:
            body = drive_trial.get(f'/api/v1/robots/{rid}', headers=admin).json()
            if body.get('battery') or time.monotonic() > deadline:
                break
            time.sleep(.05)
        assert body['server_drive_allowed'] is False and body['simulation'] is False
        assert body['battery']['soc'] == 61
        assert rt.screen_state(str(rid))['battery']['soc'] == 61
        assert any(d['kind'] == 'LIDAR' and d['state'] == 'OK' for d in rt.screen_state(str(rid))['devices'])


def test_physical_robot_media_still_allowed_when_every_gate_open(drive_trial, seeded, monkeypatch):
    rid = seeded['robots']['mine']
    monkeypatch.setattr(drive_trial.app.state.realtime, 'field_approved', lambda r: True)
    with drive_trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/rgb',
                                       headers=app_token(drive_trial)) as viewer:
        receive(viewer, 'media.status')
        assert upload(drive_trial, rid, frame(rid)).status_code == 202
        assert receive(viewer, 'media.video')['robot'] == str(rid)


@pytest.mark.parametrize('channel', ['slam', 'slam_pose'])
def test_physical_slam_channels_keep_field_approval_gate(drive_trial, seeded, monkeypatch, channel):
    # Codex 6982406d P2: 79a 는 rgb · depth · lidar 보기만 구동 관문과 뗀다. 내부 채널 slam · slam_pose 는
    # 실기에 현장 승인 (server_drive_allowed) 을 그대로 요구한다. Relay.slam_pose() 가 화면에서 숨기는
    # 자료를 socket 이 따로 내보내지 않게, 승인이 풀리면 열린 socket 도 닫는다.
    rid = seeded['robots']['mine']
    rt = drive_trial.app.state.realtime
    approved = {'on': False}
    monkeypatch.setattr(rt, 'field_approved', lambda r: approved['on'])
    path = f'/api/v1/robots/{rid}/drive-media/{channel}'
    for name in ('one', 'admin'):
        refused_viewer(drive_trial, rid, channel, app_token(drive_trial, name))
    header = dict(t='media.status', version='media/1', robot=str(rid), epoch=1, episode_id=None,
                  channel=channel, state='NO_SLAM', reason='SLAM 자료 없음')
    assert upload(drive_trial, rid, header).status_code == 403
    # 같은 실기의 rgb 는 승인 없이도 열린다 (79a 그대로).
    with drive_trial.websocket_connect(f'/api/v1/robots/{rid}/drive-media/rgb', headers=app_token(drive_trial)) as viewer:
        receive(viewer, 'media.status')
    approved['on'] = True
    assert upload(drive_trial, rid, header).status_code == 202
    with drive_trial.websocket_connect(path, headers=app_token(drive_trial)) as viewer:
        assert receive(viewer, 'media.status')['channel'] == channel
        approved['on'] = False
        with pytest.raises(WebSocketDisconnect) as closed:
            receive(viewer, predicate=lambda body: False, timeout=3)
    assert closed.value.code == 4403


@pytest.mark.parametrize('channel', ['slam', 'slam_pose'])
def test_sim_slam_channels_open_without_physical_gates(sim, seeded, channel):
    # 시뮬은 현장 승인이 없다 (S9): slam · slam_pose 보기도 조직 · 보관 · ROBOT_READ 만 본다.
    rid = seeded['robots']['mine']
    with sim.websocket_connect(f'/api/v1/robots/{rid}/drive-media/{channel}', headers=app_token(sim)) as viewer:
        assert receive(viewer, 'media.status')['state'] == 'NO_SLAM'


def test_agent_auth_reuses_one_lookup_for_at_most_one_second(sim, seeded):
    # 11/29 8830: every sim upload was a DB read. The same token's lookup lasts AUTH_TTL (1 s) from its
    # read start; archiving the robot stops uploads once that bound passes. Rejections are never cached.
    from apps.server.fh_server.drive_media import AUTH_TTL
    from apps.server.fh_server.models import now
    relay = sim.app.state.realtime.drive_media
    rid = seeded['robots']['mine']
    relay.read_window()
    assert upload(sim, rid, frame(rid, 'lidar', seq=1), struct.pack('<fff', 1., 2., 3.)).status_code == 202
    time.sleep(.25)  # past the 0.2 s per-channel upload spacing
    assert upload(sim, rid, frame(rid, 'lidar', seq=2), struct.pack('<fff', 1., 2., 3.)).status_code == 202
    assert upload(sim, rid, frame(rid, 'rgb', seq=1)).status_code == 202
    assert relay.read_window() == 'media:agent_auth=1 agent_auth_cached=2 viewer_auth=0'
    set_robot(seeded, 'mine', archived_at=now())
    time.sleep(AUTH_TTL + .05)
    assert upload(sim, rid, frame(rid, 'rgb', seq=2)).status_code == 403
    assert upload(sim, rid, frame(rid, 'rgb', seq=3)).status_code == 403
    assert relay.read_window() == 'media:agent_auth=2 agent_auth_cached=0 viewer_auth=0'


@pytest.mark.parametrize('channel', ['slam', 'slam_pose'])
def test_slam_upload_never_uses_auth_cache_after_field_approval_revoked(drive_trial, seeded, monkeypatch, channel):
    # The 1 s upload auth reuse (AUTH_TTL) is for rgb · depth · lidar only. A SLAM upload reads again, so the
    # very next one after field approval is revoked is refused, well inside the 1 s a cached lookup would last.
    rid = seeded['robots']['mine']
    rt = drive_trial.app.state.realtime
    approved = {'on': True}
    monkeypatch.setattr(rt, 'field_approved', lambda r: approved['on'])
    header = dict(t='media.status', version='media/1', robot=str(rid), epoch=1, episode_id=None,
                  channel=channel, state='NO_SLAM', reason='SLAM 자료 없음')
    assert upload(drive_trial, rid, header).status_code == 202
    approved['on'] = False
    revoked = time.monotonic()
    time.sleep(.25)  # past the 0.2 s per-channel spacing (429), still inside AUTH_TTL
    assert upload(drive_trial, rid, header).status_code == 403
    assert time.monotonic() - revoked < 1.0


@pytest.mark.parametrize('channel,gap,ok', [('lidar', .1, True), ('depth', .1, True), ('rgb', .05, True),
                                            ('lidar', .01, False), ('depth', .01, False)])
def test_upload_spacing_allows_ten_hertz_lidar_and_depth(trial, seeded, channel, gap, ok):
    """팀장 11/30 13:01: 라이다 10 Hz · 깊이 10 장/초 · 카메라 15 장/초 이상. 서버 간격 상한이 그보다 낮으면 안 된다."""
    rid = seeded['robots']['mine']
    points = struct.pack('<3f', 1, 2, 3) if channel == 'lidar' else None
    assert upload(trial, rid, frame(rid, channel, 1), points).status_code == 202
    time.sleep(gap)
    second = upload(trial, rid, frame(rid, channel, 2), points)
    assert (second.status_code == 202) is ok, second.text
    if not ok:
        assert second.status_code == 429


def test_binary_uplink_periods_leave_room_for_targets():
    from apps.server.fh_server.drive_media import UPLINK_PERIOD
    assert 1/UPLINK_PERIOD['rgb'] >= 15 and 1/UPLINK_PERIOD['lidar'] >= 10 and 1/UPLINK_PERIOD['depth'] >= 10
    # 에이전트는 카메라를 0.05 s 마다 보내고 흔들림이 10~20 ms (11/30 13:18 media-ws 429 74~77/30 s). 그 장을 버리지 않는다
    assert UPLINK_PERIOD['rgb'] <= .03
    # 라이다 · 깊이: 에이전트는 0.085~0.1 s 마다 보낸다 (LIDAR_MIN_GAP .085). 11/30 16:2x 실기에서 .08 상한이
    # 흔들림으로 붙어 온 라이다의 약 12 % 를 429 로 버려 6.0 Hz 가 됐다. 흔들림 50 ms 까지 받는다
    assert UPLINK_PERIOD['lidar'] <= .05 and UPLINK_PERIOD['depth'] <= .05
