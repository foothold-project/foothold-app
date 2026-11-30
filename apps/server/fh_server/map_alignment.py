"""지도 위치 맞추기 (재위치 추정 1 단계). 웹 계약: apps/server/RELOC-WEB-NOTE.md.

운영자 (담당 · 총괄) 가 실기 로봇이 지금 서 있는 자리 · 방향을 그 층의 승인 지도 판 위에 찍으면 robots.map_alignment 에
남기고 붙어 있는 실기 에이전트에 t='map.align' (anchor=true) 를 보낸다. 다시 붙을 때는 anchor=false 로 다시 보낸다
(에이전트는 자기가 짝지은 alignment_id 만 유지). 에이전트 pose 의 floor_id · map_version_id 는 이 맞추기와 같을 때만
location 에 남긴다 (floor_context 가 없는 실기 경로).

다른 모듈과 겹침을 줄이려고 경로 · 읽기 · 보내기 · pose 검사를 여기 모았다. realtime.py 는 붙을 때 replay 와
accept_state 의 check_pose 두 줄만 부른다.
"""
import asyncio
from uuid import UUID, uuid4

from sqlalchemy import select

from apps.contracts import models as C
from .models import Floor, MapVersion, now

REAL_ONLY = 'MAP_ALIGNMENT_REAL_ONLY'
NOT_APPROVED = 'MAP_VERSION_NOT_APPROVED'


def approved(db, org_id, floor_id, version_id):
    """그 층의 지금 승인 판이면 참."""
    floor = db.scalar(select(Floor).where(Floor.org_id == org_id, Floor.id == floor_id, Floor.archived_at.is_(None)))
    if floor is None or floor.approved_version_id is None or str(floor.approved_version_id) != str(version_id):
        return False
    version = db.scalar(select(MapVersion.status).where(MapVersion.org_id == org_id, MapVersion.id == version_id,
                                                        MapVersion.floor_id == floor_id))
    return version == 'APPROVED'


def valid(db, org_id, stored):
    """저장값이 아직 쓸 수 있으면 MapAlignment, 아니면 None (형식이 틀리거나 판이 바뀜)."""
    if not stored:
        return None
    try:
        value = C.MapAlignment.model_validate(stored)
    except ValueError:
        return None
    return value if approved(db, org_id, value.floor_id, value.map_version_id) else None


def current(factory, org_id, rid):
    """붙을 때 읽기 (realtime.read 로 스레드에서)."""
    from .models import Robot
    with factory() as db:
        stored = db.scalar(select(Robot.map_alignment).where(Robot.org_id == org_id, Robot.id == UUID(str(rid))))
        value = valid(db, org_id, stored)
        return value.model_dump(mode='json') if value is not None else None


def frame(value, anchor):
    pose = None if value is None else C.AgentMapAlignmentPose(**{k: value[k] for k in (
        'alignment_id', 'floor_id', 'map_version_id', 'x', 'y', 'yaw')})
    return C.AgentMapAlignment(anchor=anchor and pose is not None, alignment=pose).model_dump(mode='json')


def cache(rt):
    return rt.__dict__.setdefault('map_alignments', {})


def changed(rt, rid, value):
    """PUT · DELETE commit 뒤 (이벤트 루프). 붙어 있는 실기 에이전트에 바로 보낸다."""
    cache(rt)[rid] = (rt.clock(), value)
    peer = rt.agents.get(rid)
    if peer is not None and not peer.simulation:
        rt.put(peer, frame(value, anchor=True))


def replay(rt, peer, rid, value, read_at):
    """붙을 때 (peer 를 올린 직후, await 없이). 읽는 사이 PUT 이 지나갔으면 그 값을 쓴다."""
    changed_at, latest = cache(rt).get(rid, (float('-inf'), None))
    if changed_at >= read_at:
        value = latest
    cache(rt)[rid] = (changed_at if changed_at >= read_at else read_at, value)
    rt.put(peer, frame(value, anchor=False))


def check_pose(rt, rid, pose):
    """floor_context 없는 pose (실기 Point-LIO 경로): floor_id · map_version_id 를 주장하면 저장된 맞추기와 같아야 한다."""
    if pose.get('floor_id') is None and pose.get('map_version_id') is None:
        return
    _, value = cache(rt).get(rid, (None, None))
    if value is None or (pose.get('floor_id'), pose.get('map_version_id')) != (value['floor_id'], value['map_version_id']):
        pose.update(floor_id=None, map_version_id=None, x=None, y=None, yaw=None, confidence=None)


def install(app, DB, Identity, fail, authorize, find_robot, robot_event):
    rt = app.state.realtime
    cache(rt)
    path = '/api/v1/robots/{robot_id}/map-alignment'

    @app.get(path, response_model=C.MapAlignment | None)
    def read(robot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        row = find_robot(db, user, robot_id)
        authorize(user, 'ROBOT_SUMMARY', row)
        value = valid(db, user.org_id, row.map_alignment)
        db.rollback()  # find_robot locks the row; a read holds nothing
        return value

    @app.put(path, response_model=C.MapAlignment)
    async def put(robot_id: UUID, body: C.MapAlignmentSet, auth: Identity, db: DB):
        user = auth[0]

        def write():
            row = find_robot(db, user, robot_id)
            authorize(user, 'ROBOT_WRITE', row)
            if row.simulation:
                fail(409, REAL_ONLY, '지도 위치 맞추기는 실기 로봇에만 씁니다. 시뮬 로봇은 시뮬이 위치를 줍니다.')
            if not approved(db, user.org_id, body.floor_id, body.map_version_id):
                fail(409, NOT_APPROVED, '그 층의 지금 승인 지도 판에서만 위치를 맞출 수 있습니다.')
            value = C.MapAlignment(**body.model_dump(), alignment_id=uuid4(), set_by=user.id, set_at=now())
            row.map_alignment = value.model_dump(mode='json')
            robot_event(db, user, row, 'ROBOT_UPDATED', {'name': row.name, 'map_alignment': row.map_alignment})
            db.commit()
            return value

        value = await asyncio.to_thread(write)
        changed(rt, str(robot_id), value.model_dump(mode='json'))
        return value

    @app.delete(path, status_code=204)
    async def delete(robot_id: UUID, auth: Identity, db: DB):
        from fastapi import Response
        user = auth[0]

        def write():
            row = find_robot(db, user, robot_id)
            authorize(user, 'ROBOT_WRITE', row)
            if row.map_alignment is not None:
                row.map_alignment = None
                robot_event(db, user, row, 'ROBOT_UPDATED', {'name': row.name, 'map_alignment': None})
            db.commit()

        await asyncio.to_thread(write)
        changed(rt, str(robot_id), None)
        return Response(status_code=204)
