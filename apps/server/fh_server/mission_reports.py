"""예행 · 실제 임무 보고서 저장 · 찾기 (팀장 12/02 16:38 취지 · 19:16 승인 시안).

모의 실행이 끝나면 웹이 예행 보고서를, 실제 임무가 끝나면 같은 양식의 실제 보고서를 올린다.
조직 사용자는 모두 읽고 쓴다(일정 읽기와 같음). 같은 id 를 다시 보내면 409 로 막는다(덮어쓰지 않음).
"""
from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import Query
from sqlalchemy import select

from apps.contracts import models as C
from .models import MissionReport


def record(row):
    return C.MissionReportRecord(id=row.id, kind=row.kind, day=row.day, floor_id=row.floor_id, run_id=row.run_id,
                                 made_by=row.made_by, made_at=row.made_at, body=row.body)


def install(app, DB, Identity, fail):
    @app.post('/api/v1/mission-reports', response_model=C.MissionReportRecord, status_code=201)
    def create(body: C.MissionReportWrite, auth: Identity, db: DB):
        user = auth[0]
        if db.get(MissionReport, (user.org_id, body.id)) is not None:
            fail(409, 'MISSION_REPORT_EXISTS', '같은 보고서가 이미 저장되어 있습니다.')
        row = MissionReport(org_id=user.org_id, id=body.id, kind=body.kind, day=body.day, floor_id=body.floor_id,
                            run_id=body.run_id, made_by=user.id, body=body.body)
        db.add(row)
        db.flush()
        return record(row)

    @app.get('/api/v1/mission-reports', response_model=C.MissionReportList)
    def listing(auth: Identity, db: DB, day: date | None = None, floor_id: UUID | None = None, run_id: UUID | None = None,
                kind: C.MissionReportKind | None = None, limit: Annotated[int, Query(ge=1, le=100)] = 50):
        query = select(MissionReport).where(MissionReport.org_id == auth[0].org_id)
        if day is not None:
            query = query.where(MissionReport.day == day)
        if floor_id is not None:
            query = query.where(MissionReport.floor_id == floor_id)
        if run_id is not None:
            query = query.where(MissionReport.run_id == run_id)
        if kind is not None:
            query = query.where(MissionReport.kind == kind)
        rows = db.scalars(query.order_by(MissionReport.made_at.desc(), MissionReport.id).limit(limit))
        return C.MissionReportList(items=[record(row) for row in rows])
