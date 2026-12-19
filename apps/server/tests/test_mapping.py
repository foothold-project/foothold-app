"""Synthetic room uploads with fake connected peers; no DDS/robot/simulator."""
import asyncio
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.contracts import models as C
from apps.server.fh_server.models import MappingSession, MapVersion, Robot, Floor, Building, Site
from apps.server.fh_server.realtime import Peer
from apps.server.fh_server.security import digest
from .test_maps import maps, auth, tree, P  # noqa: F401
from .test_voxel_maps import room, pcd


@pytest.fixture
def setup(maps, seeded):
    http, admin, root = maps
    floor = tree(http, admin)[2]
    engine = create_engine(seeded['urls']['migrate'])
    with Session(engine) as db:
        robots = db.scalars(select(Robot)).all()
        for r in robots:
            r.agent_token_hash = digest('mapping-token' if r.id == seeded['robots']['mine'] else str(r.id))
        db.commit()
    rid = str(seeded['robots']['mine'])
    rt = http.app.state.realtime
    peer = Peer(socket=None, last_rx=rt.clock())
    rt.agents[rid] = peer
    yield http, auth(http, 'one'), floor, rid, rt, peer, engine
    rt.agents.pop(rid, None)
    engine.dispose()


def start(s):
    http, headers, floor, rid, rt, peer, _ = s
    peer.last_rx = rt.clock()
    return http.post(P+f'/robots/{rid}/slam/start', headers=headers, json={'floor_id': floor, 'source': 'legacy'})


def action(s, op, sid):
    http, headers, _, rid, rt, peer, _ = s
    peer.last_rx = rt.clock()
    return http.post(P+f'/robots/{rid}/slam/{op}', headers=headers, json={'session_id': sid})


def upload(s, sid, data=None, token='mapping-token'):
    http, _, _, rid, rt, peer, _ = s
    peer.last_rx = rt.clock()
    return http.post(P+f'/agent/robots/{rid}/slam/{sid}/point-cloud',
        headers={'authorization': 'Bearer '+token}, content=data if data is not None else pcd(room(), True))


def test_scope_and_only_rest_authorized_mapping_frames(setup, seeded):
    from apps.server.fh_server.models import User
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    # 팀장 11/30: 총괄 · 다른 운영자도 시작할 수 있다 (test_admin_or_other_operator_...). 잠긴 계정은 여전히 거부.
    two = auth(http, 'two')
    with Session(engine) as db:
        db.get(User, seeded['users']['two']).locked = True
        db.commit()
    assert http.post(P+f'/robots/{rid}/slam/start', headers=two, json={'floor_id': floor}).status_code in (401, 403)
    with Session(engine) as db:
        db.get(User, seeded['users']['two']).locked = False
        db.commit()
    with Session(engine) as db:
        r = db.get(Robot, rid)
        r.simulation = True
        db.commit()
    assert start(s).status_code == 422
    with Session(engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()
    peer.closing = True
    assert start(s).status_code == 409
    peer.closing = False
    assert rt.blocked_agent_control(peer, {'t': 'slam', 'op': 'start'})
    response = start(s)
    assert response.status_code == 202, response.text
    body = next(body for body in list(peer.queue._queue) if body.get('t') == 'slam')
    assert body == {'t': 'slam', 'op': 'start', 'session_id': response.json()['session_id'], 'floor_id': floor}
    assert not rt.blocked_agent_control(peer, body)
    assert rt.blocked_agent_control(peer, {**body, 'floor_id': str(uuid4())})
    rt.mapping.consume(rid, body)
    assert rt.blocked_agent_control(peer, body)
    assert start(s).json()['error']['code'] == 'MAPPING_ACTIVE'
    sid = response.json()['session_id']
    assert action(s, 'save', str(uuid4())).status_code == 409
    assert action(s, 'cancel', sid).status_code == 200
    assert action(s, 'cancel', sid).status_code == 200
    assert action(s, 'save', sid).status_code == 409
    assert upload(s, sid).status_code == 409


def test_real_human_floor_only(setup):
    s = setup
    _, _, floor, _, _, _, engine = s
    with Session(engine) as db:
        f = db.get(Floor, floor)
        site = db.get(Site, db.get(Building, f.building_id).site_id)
        site.purpose = 'SIM'
        db.commit()
    assert start(s).json()['error']['code'] == 'MAPPING_REAL_ONLY'


def test_save_publishes_exact_twin_and_retry_is_idempotent(setup):
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    first = start(s)
    sid = first.json()['session_id']
    assert upload(s, sid).status_code == 409  # cannot bypass operator save
    assert action(s, 'save', sid).status_code == 202
    queue_size = peer.queue.qsize()
    assert action(s, 'save', sid).status_code == 202
    assert peer.queue.qsize() == queue_size
    saved = upload(s, sid)
    assert saved.status_code == 201, saved.text
    result = saved.json()
    assert result['map']['source'] == 'SLAM' and result['map']['provenance'] == 'HUMAN'
    assert result['map']['status'] == 'APPROVED' and result['voxels']['terrain_id']
    assert upload(s, sid).json() == result
    polled = http.get(P+f'/robots/{rid}/slam', headers=headers)
    assert polled.json()['status'] == 'SAVED' and polled.json()['map_version_id'] == result['map']['id']
    assert polled.json()['point_count'] == result['voxels']['point_count']
    assert polled.headers['cache-control'] == 'private, no-store'
    assert action(s, 'cancel', sid).status_code == 409
    second = start(s).json()['session_id']
    assert action(s, 'save', second).status_code == 202
    other = upload(s, second)
    assert other.status_code == 201, other.text
    assert other.json()['map']['number'] == 2
    # Earlier immutable source/twin remains readable after replacing the approved pointer.
    with Session(engine) as db:
        old = db.get(MapVersion, result['map']['id'])
        assert old.source == 'SLAM' and old.floor_id == db.get(Floor, floor).id
        assert db.get(MappingSession, sid).result == result


def test_reports_failure_retry_cancel_and_token_recheck(setup):
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    sid = start(s).json()['session_id']
    report = C.AgentMappingUpdate(session_id=sid, floor_id=floor, status='RUNNING', point_count=50,
        preview=C.MappingPreview(resolution=.1, cells=[(0,0)], path=[], robot=(0,0,0))).model_dump(mode='json')
    endpoint = P+f'/agent/robots/{rid}/slam/{sid}/progress'
    rt.mapping.report(rid, C.AgentMappingUpdate.model_validate(report))
    assert http.post(endpoint, headers={'authorization': 'Bearer mapping-token'}, json=report).status_code == 202
    assert http.get(P+f'/robots/{rid}/slam', headers=headers).json()['point_count'] == 50
    assert action(s, 'save', sid).status_code == 202
    # delayed RUNNING may not undo SAVING
    rt.mapping.report(rid, C.AgentMappingUpdate.model_validate(report))
    assert http.get(P+f'/robots/{rid}/slam', headers=headers).json()['status'] == 'SAVING'
    bad = upload(s, sid, b'bad')
    assert bad.status_code == 422, bad.text
    assert http.get(P+f'/robots/{rid}/slam', headers=headers).json()['status'] == 'FAILED'
    assert action(s, 'save', sid).status_code == 202
    assert upload(s, sid, token='bad').status_code == 403
    assert upload(s, sid).status_code == 201
    rt.mapping.report(rid, C.AgentMappingUpdate.model_validate({**report, 'status': 'FAILED'}))
    assert http.get(P+f'/robots/{rid}/slam', headers=headers).json()['status'] == 'SAVED'


def test_disconnect_preview_bound_and_cancel_invalidates_pending(setup):
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    sid = start(s).json()['session_id']
    command = peer.queue.get_nowait()
    peer.closing = True
    result = http.get(P+f'/robots/{rid}/slam', headers=headers).json()
    assert result['status'] == 'FAILED' and result['error_code'] == 'LINK_LOST'
    assert action(s, 'save', sid).status_code == 409
    assert action(s, 'cancel', sid).status_code == 200
    assert not rt.mapping.command_allowed(rid, command)
    endpoint = P+f'/agent/robots/{rid}/slam/{sid}/progress'
    assert http.post(endpoint, headers={'authorization': 'Bearer mapping-token'}, content=b'x'*65537).status_code == 413


def test_upload_rechecks_owner_and_stale_base_and_size(setup, seeded, monkeypatch):
    from apps.server.fh_server import mapping as module
    from apps.server.fh_server.models import User
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    sid = start(s).json()['session_id']
    action(s, 'save', sid)
    url = P+f'/agent/robots/{rid}/slam/{sid}/point-cloud'
    assert http.post(url, headers={'authorization':'Bearer mapping-token',
        'content-length':str(module.MAX_BYTES+1)}, content=b'x').status_code == 413
    convert = module.convert
    def reassign(*args, **kwargs):
        result = convert(*args, **kwargs)
        with Session(engine) as db:
            # 로봇 담당 바꿈은 더 이상 거부 까닭이 아니다 (팀장 11/30). 시작한 사람이 잠기면 거부.
            db.get(User, seeded['users']['one']).locked = True
            db.commit()
        return result
    monkeypatch.setattr(module, 'convert', reassign)
    response = upload(s, sid)
    assert response.status_code == 403 and response.json()['error']['code']=='FORBIDDEN'
    with Session(engine) as db:
        row = db.get(MappingSession, sid)
        assert row.status=='FAILED' and row.result is None
        assert not db.scalars(select(MapVersion).where(MapVersion.floor_id==floor)).all()


def test_cancellation_during_conversion_prevents_publish(setup, monkeypatch):
    from apps.server.fh_server import mapping as module
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    sid = start(s).json()['session_id']; action(s, 'save', sid)
    convert = module.convert
    def cancel_before_commit(*args, **kwargs):
        result = convert(*args, **kwargs)
        with Session(engine) as db:
            row = db.get(MappingSession, sid)
            row.status = 'CANCELLED'
            db.commit()
        return result
    monkeypatch.setattr(module, 'convert', cancel_before_commit)
    assert upload(s, sid).status_code==409
    with Session(engine) as db:
        assert db.get(MappingSession, sid).status=='CANCELLED'
        assert not db.scalars(select(MapVersion).where(MapVersion.floor_id==floor)).all()


def test_immediate_save_keeps_queued_start_and_cancel_revokes_both(setup):
    s=setup
    _, _, _, rid, rt, peer, _=s
    sid=start(s).json()['session_id']
    start_frame=next(x for x in list(peer.queue._queue) if x.get('t')=='slam')
    action(s,'save',sid)
    save_frame=next(x for x in list(peer.queue._queue) if x.get('op')=='save')
    assert rt.mapping.command_allowed(rid,start_frame)
    assert rt.mapping.command_allowed(rid,save_frame)
    action(s,'cancel',sid)
    assert not rt.mapping.command_allowed(rid,start_frame)
    assert not rt.mapping.command_allowed(rid,save_frame)


def test_authorized_frame_is_actually_sent_once(setup):
    s=setup
    http, _, _, rid, rt, peer, _=s
    sid=start(s).json()['session_id']
    frame=next(x for x in list(peer.queue._queue) if x.get('t')=='slam')
    sent=[]
    class Socket:
        async def send_json(self, body): sent.append(body)
    peer.socket=Socket()
    assert http.portal.call(rt.send_body,peer,frame)
    assert sent==[frame] and not rt.mapping.command_allowed(rid,frame)
    assert not http.portal.call(rt.send_body,peer,frame)
    assert sent==[frame]


def test_active_mapping_blocks_archive_and_cancelled_session_does_not_block_purge(setup):
    s=setup
    http, headers, floor, rid, rt, peer, engine=s
    sid=start(s).json()['session_id']
    admin=auth(http,'admin')
    archived=http.delete(P+f'/floors/{floor}',headers=admin)
    assert archived.status_code==409 and archived.json()['error']['code']=='RESOURCE_IN_USE'
    assert action(s,'cancel',sid).status_code==200
    assert http.delete(P+f'/floors/{floor}',headers=admin).status_code==204
    deleted=http.delete(P+f'/trash/floor/{floor}',headers=admin)
    assert deleted.status_code==204, deleted.text
    with Session(engine) as db:
        assert db.get(MappingSession,sid) is None


# ---------- 팀장 11/30 13:22 · 누구든 스캔 (총괄 · 운영자, 로봇 담당과 무관) ----------

def _starter(engine, sid):
    with Session(engine) as db:
        row = db.get(MappingSession, sid)
        return str(row.owner_id), str(row.robot_id)


def test_admin_or_other_operator_can_start_save_and_starter_is_recorded(setup, seeded):
    s = setup
    http, _, floor, rid, rt, peer, engine = s
    peer.last_rx = rt.clock()
    started = http.post(P+f'/robots/{rid}/slam/start', headers=auth(http, 'admin'),
                        json={'floor_id': floor, 'source': 'legacy'})
    assert started.status_code == 202, started.text
    sid = started.json()['session_id']
    assert _starter(engine, sid) == (str(seeded['users']['admin']), rid)
    # 다른 운영자 (로봇 담당 아님) 가 총괄이 시작한 스캔을 저장할 수 있다.
    saved = http.post(P+f'/robots/{rid}/slam/save', headers=auth(http, 'two'), json={'session_id': sid})
    assert saved.status_code == 202, saved.text
    assert http.get(P+f'/robots/{rid}/slam', headers=auth(http, 'two')).json()['status'] == 'SAVING'
    published = upload(s, sid)
    assert published.status_code == 201, published.text
    # 기록된 시작한 사람은 저장한 사람으로 바뀌지 않는다.
    assert _starter(engine, sid) == (str(seeded['users']['admin']), rid)
    peer.last_rx = rt.clock()
    second = http.post(P+f'/robots/{rid}/slam/start', headers=auth(http, 'two'),
                       json={'floor_id': floor, 'source': 'legacy'})
    assert second.status_code == 202, second.text
    assert _starter(engine, second.json()['session_id']) == (str(seeded['users']['two']), rid)


def test_robot_reassigned_mid_scan_does_not_reject_upload(setup, monkeypatch):
    from apps.server.fh_server import mapping as module
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    sid = start(s).json()['session_id']
    action(s, 'save', sid)
    convert = module.convert
    def reassign(*args, **kwargs):
        result = convert(*args, **kwargs)
        with Session(engine) as db:
            db.get(Robot, rid).owner_user_id = None
            db.commit()
        return result
    monkeypatch.setattr(module, 'convert', reassign)
    response = upload(s, sid)
    assert response.status_code == 201, response.text


def test_scan_refusals_remain_for_any_user(setup, seeded):
    from apps.server.fh_server.models import Run
    s = setup
    http, _, floor, rid, rt, peer, engine = s
    two = auth(http, 'two')
    def go():
        peer.last_rx = rt.clock()
        return http.post(P+f'/robots/{rid}/slam/start', headers=two, json={'floor_id': floor, 'source': 'legacy'})
    # 연결 끊김
    peer.closing = True
    refused = go()
    assert refused.status_code == 409 and refused.json()['error']['code'] == 'ROBOT_OFFLINE'
    peer.closing = False
    # 시뮬 로봇
    with Session(engine) as db:
        db.get(Robot, rid).simulation = True
        db.commit()
    assert go().json()['error']['code'] == 'MAPPING_REAL_ONLY'
    with Session(engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()
    # 임무가 도는 중 (DB 의 끝나지 않은 run)
    run_id = uuid4()
    with Session(engine) as db:
        db.add(Run(id=run_id, org_id=seeded['org'], robot_id=UUID(rid), simulation=True,
                   started_by=seeded['users']['one'], device_id=uuid4(), surface='WEB', screen_id=uuid4(),
                   agent_instance_id=uuid4(), status='RUNNING', plan={}))
        db.commit()
    busy = go()
    assert busy.status_code == 409 and busy.json()['error']['code'] == 'RUN_ACTIVE', busy.text
    with Session(engine) as db:
        db.get(Run, run_id).status = 'COMPLETED'
        db.commit()
    # 임무가 도는 중 (로봇이 방금 알린 reported_run)
    peer.state['reported_run'] = {'status': 'PAUSED'}
    busy = go()
    assert busy.status_code == 409 and busy.json()['error']['code'] == 'RUN_ACTIVE', busy.text
    peer.state['reported_run'] = {'status': 'COMPLETED'}
    first = go()
    assert first.status_code == 202, first.text
    # 다른 스캔이 도는 중 (다른 사람이 시작했어도)
    again = http.post(P+f'/robots/{rid}/slam/start', headers=auth(http, 'admin'), json={'floor_id': floor, 'source': 'legacy'})
    assert again.status_code == 409 and again.json()['error']['code'] == 'MAPPING_ACTIVE'


def test_org_boundary_and_inactive_users_still_refused(setup, seeded):
    from apps.server.fh_server.mapping import owner_scope
    from apps.server.fh_server.models import User
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    foreign_robot = str(seeded['robots']['foreign'])
    assert http.post(P+f'/robots/{foreign_robot}/slam/start', headers=auth(http, 'admin'),
                     json={'floor_id': floor}).status_code == 404
    class Refused(Exception):
        pass
    def fail(status, code, message):
        raise Refused(status, code)
    with Session(engine) as db:
        foreign = db.get(User, seeded['users']['foreign'])
        with pytest.raises(Refused) as caught:
            owner_scope(db, seeded['org'], rid, foreign, fail)
        assert caught.value.args == (403, 'FORBIDDEN')
        locked = db.get(User, seeded['users']['locked'])
        with pytest.raises(Refused) as caught:
            owner_scope(db, seeded['org'], rid, locked, fail)
        assert caught.value.args == (403, 'FORBIDDEN')
        from apps.server.fh_server.models import now
        two = db.get(User, seeded['users']['two'])
        two.archived_at = now()
        with pytest.raises(Refused) as caught:
            owner_scope(db, seeded['org'], rid, two, fail)
        assert caught.value.args == (403, 'FORBIDDEN')
        admin = db.get(User, seeded['users']['admin'])
        robot, _ = owner_scope(db, seeded['org'], rid, admin, fail)
        assert str(robot.id) == rid


def test_link_lost_between_commit_and_dispatch_does_not_strand_row(setup, monkeypatch):
    """reviewer R1: the write thread commits, then the agent drops before dispatch."""
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    original = rt.mapping.dispatch

    def drop_then_dispatch(row, op, **kw):
        peer.closing = True
        return original(row, op, **kw)

    with monkeypatch.context() as patch:
        patch.setattr(rt.mapping, 'dispatch', drop_then_dispatch)
        lost = start(s)
    assert lost.status_code == 409 and lost.json()['error']['code'] == 'ROBOT_OFFLINE', lost.text
    peer.closing = False
    again = start(s)
    assert again.status_code == 202, again.text
    sid = again.json()['session_id']
    with monkeypatch.context() as patch:
        patch.setattr(rt.mapping, 'dispatch', drop_then_dispatch)
        lost = action(s, 'save', sid)
    assert lost.status_code == 409 and lost.json()['error']['code'] == 'ROBOT_OFFLINE', lost.text
    peer.closing = False
    with Session(engine) as db:
        assert db.get(MappingSession, UUID(sid)).status == 'RUNNING'
    queued = peer.queue.qsize()
    assert action(s, 'save', sid).status_code == 202
    assert peer.queue.qsize() == queued + 1


def test_cancel_between_commit_and_failed_dispatch_is_not_undone(setup, monkeypatch):
    """reviewer N1: a cancel committed before the undo must survive it (save and start)."""
    s = setup
    http, headers, floor, rid, rt, peer, engine = s
    original = rt.mapping.dispatch

    def cancel_then_drop(row, op, **kw):
        peer.closing = True
        with Session(engine) as other:
            other.get(MappingSession, row.id).status = 'CANCELLED'
            other.commit()
        return original(row, op, **kw)

    for op in ('start', 'save'):
        peer.closing = False
        if op == 'start':
            with monkeypatch.context() as patch:
                patch.setattr(rt.mapping, 'dispatch', cancel_then_drop)
                lost = start(s)
            with Session(engine) as db:
                sid = str(db.scalars(select(MappingSession.id).order_by(MappingSession.created_at.desc())).first())
        else:
            begun = start(s)
            assert begun.status_code == 202, begun.text
            sid = begun.json()['session_id']
            with monkeypatch.context() as patch:
                patch.setattr(rt.mapping, 'dispatch', cancel_then_drop)
                lost = action(s, 'save', sid)
        assert lost.status_code == 409 and lost.json()['error']['code'] == 'ROBOT_OFFLINE', lost.text
        with Session(engine) as db:
            assert db.get(MappingSession, UUID(sid)).status == 'CANCELLED', op
    peer.closing = False
