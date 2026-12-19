"""하루 실제 보고서 (팀장 12/08 02:41 「만든다」 · 예행 보고서 창과 같은 양식).

GET /api/v1/runs/day-report?floor_id=&from=&to= (읽기 전용): 한 층 · 한 운영일에 시작한 실행을 모아
실행마다 걸린 시간 · 끝 배터리 · 걸은 거리 · 상태 · 실패 까닭을, 하루로 겹침 · 충전소 입구 몰림을 돌려준다.
겹침 · 입구 몰림은 저장된 자취 (runs.path_actual · 약 1 Hz) 로 웹 예행 (apps/web/src/screens/dayrehearse.ts) 과 같은 규칙으로 잰다.
권한은 실행 기록 (GET /runs/{id}/history) 과 같다: 총괄은 조직 전체, 그 밖은 내 로봇 · 내가 시작한 실행만.
"""
from bisect import bisect_right
from datetime import datetime, timedelta, timezone
import math
from typing import Annotated
from uuid import UUID

from fastapi import Query
from sqlalchemy import any_, or_, select

from apps.contracts import models as C
from .models import Floor, Robot, Run, ScenarioVersion
from .run_checks import end_soc, samples, walk_len

# dayrehearse.ts 와 같은 값: 겹침 거리 · 같은 두 로봇 다시 세지 않는 초 · 표본 간격 · 입구 거리 · 입구 초
NEAR_M, SAME_PAIR_S, STEP_S = 2.0, 300, 6
DOCK_M, DOCK_S = 6.0, 60
MOVE_MPS = .1     # 두 표본 사이 이보다 빠르면 움직이는 중
GAP_S = 30.       # 표본 사이가 이보다 벌어지면 그 사이 자리는 모름 (지어내지 않음)
MAX_SPAN = timedelta(hours=48)
MAX_RUNS = 3000
KIND = {'FOLLOW': '따라붙음', 'HEAD_ON': '마주침', 'CROSS': '엇갈림'}


def at_time(track, times, t):
    """자취의 t 초 자리 · 걷는 쪽 · 움직임 · 지도 판. 자취 밖이거나 표본 사이가 벌어졌으면 None"""
    if not times or not times[0] <= t <= times[-1] or len(track) < 2:
        return None
    k = min(bisect_right(times, t), len(track) - 1)
    a, b = track[k - 1], track[k]
    dt = b[0] - a[0]
    if dt > GAP_S or a[3] != b[3]:
        return None
    f = (t - a[0]) / dt if dt > 0 else 0.
    seg = math.dist(a[1:3], b[1:3])
    moving = dt > 0 and seg / dt > MOVE_MPS
    direction = ((b[1] - a[1]) / seg, (b[2] - a[2]) / seg) if seg > 0 else (0., 0.)
    return (a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f), direction, moving, a[3]


def overlaps(tracks):
    """tracks: [(robot_id, track)] · 겹친 순간 [(t, a, b, kind, x, y, gap)]"""
    live = [(robot, track, [p[0] for p in track]) for robot, track in tracks if len(track) >= 2]
    if not live:
        return []
    t, end = min(x[2][0] for x in live), max(x[2][-1] for x in live)
    out, last = [], {}
    while t <= end:
        on = []
        for robot, track, times in live:
            if times[0] <= t <= times[-1]:
                p = at_time(track, times, t)
                if p is not None:
                    on.append((robot, p))
        for i in range(len(on)):
            for j in range(i + 1, len(on)):
                (ra, a), (rb, b) = on[i], on[j]
                if ra == rb or a[3] != b[3] or not (a[2] or b[2]):
                    continue
                gap = math.dist(a[0], b[0])
                if gap > NEAR_M:
                    continue
                key = tuple(sorted((str(ra), str(rb))))
                if key in last and t - last[key] < SAME_PAIR_S:
                    continue
                last[key] = t
                dot = a[1][0] * b[1][0] + a[1][1] * b[1][1]
                kind = 'FOLLOW' if dot > .7 else 'HEAD_ON' if dot < -.7 else 'CROSS'
                out.append((t, ra, rb, kind, (a[0][0] + b[0][0]) / 2, (a[0][1] + b[0][1]) / 2, round(gap, 1)))
        t += STEP_S
    return out


def dock_crowds(ends):
    """ends: [(t, robot, x, y, map_version)] 실행 첫 · 끝 자리 · 한 자리 · 1 분 안 무리 = 한 번 (dayrehearse 와 같은 셈)"""
    ends = sorted(ends, key=lambda e: e[0])
    out, used = [], set()
    for i, a in enumerate(ends):
        if i in used:
            continue
        b, near = None, []
        for j in range(i + 1, len(ends)):
            c = ends[j]
            if c[0] - a[0] > DOCK_S:
                break
            if c[4] != a[4] or math.dist(a[2:4], c[2:4]) > DOCK_M:
                continue
            near.append(j)
            if b is None and c[1] != a[1]:
                b = c
        if b is not None:
            used.update(near)
            out.append((b[0], a[1], b[1], a[2], a[3]))
    return out


def check(hits):
    return C.RunDayCheck(count=len(hits), items=hits[:C.RUN_DAY_ITEMS])


def install(app, DB, Identity, fail):
    @app.get('/api/v1/runs/day-report', response_model=C.RunDayReport)
    def day_report(auth: Identity, db: DB, floor_id: UUID, start: Annotated[datetime, Query(alias='from')],
                   end: Annotated[datetime, Query(alias='to')]):
        user = auth[0]
        if start.tzinfo is None or end.tzinfo is None:
            fail(400, 'VALIDATION', '시각에 시간대가 있어야 합니다.')
        if not start < end or end - start > MAX_SPAN:
            fail(400, 'VALIDATION', '기간은 0 보다 길고 48 시간 안이어야 합니다.')
        if db.scalar(select(Floor.id).where(Floor.org_id == user.org_id, Floor.id == floor_id)) is None:
            fail(404, 'NOT_FOUND', '층을 찾을 수 없습니다.')
        query = (select(Run, Robot.name, ScenarioVersion.scenario_id, ScenarioVersion.name)
                 .join(Robot, (Robot.org_id == Run.org_id) & (Robot.id == Run.robot_id))
                 .outerjoin(ScenarioVersion, (ScenarioVersion.org_id == Run.org_id) & (ScenarioVersion.id == Run.scenario_version_id))
                 .where(Run.org_id == user.org_id, Run.started_at >= start, Run.started_at < end,
                        or_(Run.floor_id == floor_id, floor_id == any_(ScenarioVersion.floor_ids))))
        if user.role != 'ORG_ADMIN':
            query = query.where(or_(Robot.owner_user_id == user.id, Run.started_by == user.id))
        rows = db.execute(query.order_by(Run.started_at, Run.id).limit(MAX_RUNS)).all()
        names = {row[0].robot_id: row[1] for row in rows}
        items, tracks, ends = [], [], []
        for run, robot_name, scenario_id, scenario_name in rows:
            mine = samples(run.path_actual)
            walk = walk_len(mine)
            soc = end_soc(run.path_actual, run.ended_at) if run.ended_at is not None else None
            items.append(C.RunDayItem(id=run.id, robot_id=run.robot_id, robot_name=robot_name, scenario_id=scenario_id,
                scenario_name=scenario_name or '삭제된 시나리오: ' + (run.scenario_name_snapshot or ''), status=run.status,
                simulation=bool(run.simulation), started_at=run.started_at, ended_at=run.ended_at,
                end_battery_pct=round(soc, 1) if soc is not None else None, walk_m=round(walk, 1) if walk is not None else None,
                fail_code=run.fail_code, path_samples=len(mine)))
            if len(mine) >= 2:
                tracks.append((run.robot_id, mine))
                ends += [(mine[0][0], run.robot_id, mine[0][1], mine[0][2], mine[0][3]),
                         (mine[-1][0], run.robot_id, mine[-1][1], mine[-1][2], mine[-1][3])]
        when = lambda t: datetime.fromtimestamp(t, timezone.utc)
        overlap = dock = None
        if tracks:
            overlap = check([C.RunDayHit(at=when(t), robots=[names[a], names[b]], text=f'{names[a]} · {names[b]} {KIND[k]} · 간격 {g:g} m', x=x, y=y)
                             for t, a, b, k, x, y, g in overlaps(tracks)])
            dock = check([C.RunDayHit(at=when(t), robots=[names[a], names[b]], text=f'{names[a]} · {names[b]} 1 분 안 같은 입구', x=x, y=y)
                          for t, a, b, x, y in dock_crowds(ends)])
        return C.RunDayReport(floor_id=floor_id, from_at=start, to_at=end, runs=items, trail_runs=len(tracks),
                              near_m=NEAR_M, dock_m=DOCK_M, dock_s=DOCK_S, overlap=overlap, dock=dock)
