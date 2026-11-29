"""조종권 결재 목록 (팀장 11/29 18:04 A4): 남의 로봇 조종권 요청은 총괄이 수락 · 거절하고, 총괄 결재 탭은
이 목록을 읽는다. 대기는 실시간 고리의 지금 요청 (route ADMIN), 결정은 lease_log 의 ACCEPT · DECLINE 줄.
lease_log 한 줄: ACCEPT · DECLINE 은 user_id = 결재한 총괄, other_user_id = 요청자. REQUEST 는 user_id = 요청자.
"""
import asyncio
from datetime import timedelta
from typing import Annotated
from uuid import UUID

from fastapi import Query
from sqlalchemy import select

from apps.contracts import models as C
from .models import LeaseLog, Robot, User, now

RESULTS = {'ACCEPT': 'ACCEPTED', 'DECLINE': 'DECLINED'}


def pending_requests(rt):
    """실시간 고리 안에서 부른다: 총괄 답을 기다리는 요청의 사본."""
    clock, out = rt.arbiter.clock(), []
    for rid, record in rt.arbiter.robots.items():
        req = record.request
        if req is None or req.route != 'ADMIN' or clock >= req.deadline:
            continue
        out.append((rid, req.id, req.actor.user, req.deadline - clock, req.duration))
    return out


def build(db, user, pending, limit):
    stamp = now()
    rows = db.scalars(select(LeaseLog).where(LeaseLog.org_id == user.org_id, LeaseLog.op.in_(tuple(RESULTS)))
                      .order_by(LeaseLog.at.desc(), LeaseLog.id.desc()).limit(limit)).all()
    robot_ids = {UUID(p[0]) for p in pending} | {row.robot_id for row in rows}
    robots = {r.id: r for r in db.scalars(select(Robot).where(Robot.org_id == user.org_id, Robot.id.in_(robot_ids)))}
    people_ids = {UUID(p[2]) for p in pending} | {r.owner_user_id for r in robots.values() if r.owner_user_id}
    people_ids |= {x for row in rows for x in (row.user_id, row.other_user_id) if x}
    people = {u.id: u for u in db.scalars(select(User).where(User.org_id == user.org_id, User.id.in_(people_ids)))}

    def person(identifier):
        found = people.get(identifier)
        return C.Person(id=found.id, display_name=found.display_name) if found else None

    def item(robot, **fields):
        return C.LeaseApprovalItem(robot=C.LeaseApprovalRobot(id=robot.id, name=robot.name),
                                   owner=person(robot.owner_user_id), **fields)

    waiting = []
    for rid, request_id, requester, remaining, duration in pending:
        robot, who = robots.get(UUID(rid)), person(UUID(requester))
        if robot is None or who is None:  # 다른 조직 · 지워진 로봇은 보이지 않는다
            continue
        asked = db.scalar(select(LeaseLog.at).where(LeaseLog.org_id == user.org_id, LeaseLog.robot_id == robot.id,
            LeaseLog.op == 'REQUEST', LeaseLog.user_id == who.id).order_by(LeaseLog.at.desc()).limit(1))
        waiting.append(item(robot, status='PENDING', request_id=request_id, requester=who, decider=None,
                            at=asked, expires_at=stamp + timedelta(seconds=remaining), duration=duration))
    decided = []
    for row in rows:
        robot, who = robots.get(row.robot_id), person(row.other_user_id)
        if robot is None or who is None:
            continue
        decided.append(item(robot, status=RESULTS[row.op], request_id=None, requester=who,
                            decider=person(row.user_id), at=row.at, expires_at=None,
                            duration=row.duration))
    return C.LeaseApprovalList(pending=waiting, decided=decided)


def install(app, DB, Identity, fail, authorize):
    @app.get('/api/v1/lease-approvals', response_model=C.LeaseApprovalList)
    async def lease_approvals(auth: Identity, db: DB, limit: Annotated[int, Query(ge=1, le=100)] = 50):
        user = auth[0]
        authorize(user, 'A')  # 총괄만
        pending = pending_requests(app.state.realtime)
        return await asyncio.to_thread(build, db, user, pending, limit)
