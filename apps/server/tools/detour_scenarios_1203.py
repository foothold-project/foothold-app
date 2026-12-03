"""승인 표의 혼잡 우회 두 가지를 DB 시나리오로 (mai 12/03 16:20, 30 일 예행 4 차).

SCENARIO-MISSIONS-1202.md 「혼잡 시간의 순찰 사건」 의 우회 행을 그 사건 때만 쓰는 시나리오로 저장한다. 측정 도구
(s30_field_history.DETOURS) 는 그 사건 판에서만 이 시나리오를 DB 대로 걷는다 (DB 밖 경로를 걷지 않음). 이름은
「R-A/우회 …」 · 「H-A/우회 …」 라 정규 순찰 (scenario_for 의 'R-A ' · 'H-A ') 과 섞이지 않는다.

- 지붕 18:35 저녁 교대 직전 · 경로 막힘 → 우회: 서쪽 길 (4.7, -59) 대기 → 북쪽 길 (4.7, -4.7) → (75, -4.7) RGB 사진 →
  (145.3, -4.7) 도착 기록까지. 막힌 동쪽 교차부 (145.3, -59) 와 그 뒤 (R-A 의 가운데 동서 길 지점으로 출발점 복귀) 는 다음 조.
- 공정동 11:55 점심 · 경로 막힘 → 우회: 서쪽 벽과 동서 통로 2 교차 (4.75, -117) 대기 → (4.75, -58) → (120, -58) →
  (120, -117) 우회 도착 · RGB 사진 → 원래 교차부 (60, -117) 관찰 (통행 회복 뒤) → 출발점 복귀.
- 지점 임무는 같은 자리의 정규 시나리오 (R-A · H-A) 임무, 표의 RGB 사진 자리는 「v3 사진」, 끝은 정규 시나리오 끝 (배터리 기록),
  그 밖은 이동 전용. 층 · 지도 판 · finish 는 정규 시나리오 것. 저장은 missions.preview 검사 · SCENARIO_CREATED.
- back: 이 도구가 만든 시나리오를 배정 · 일정 · 실행 · 계획 지도가 쓰지 않을 때만 판 · 행 · 이벤트를 지운다.

  FH_DATABASE_URL=<소유자> python -m apps.server.tools.detour_scenarios_1203 --org <id> [apply|back|show]
"""
import argparse
import json
import math
import os
from uuid import UUID

from sqlalchemy import create_engine, delete, func, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server.api import event
from apps.server.fh_server.missions import preview
from apps.server.fh_server.models import (AgentPlanMap, Assignment, Event, Mission, MissionVersion, Run, Scenario,
                                          ScenarioVersion, ScheduleSlot, User)

PHOTO = 'v3 사진 · bf5c37'
MOVE = 'v3 지나가기 (할 일 없음)'
# name, base prefix, notes, [(x, y, label, mission: 'base' | 'photo' | 'move' | 'end')]
DETOURS = (
    ('R-A/우회 저녁 교대 직전 · 북쪽 길 (18:35 경로 막힘)', 'R-A ',
     '승인 표 혼잡 사건 · 지붕 18:35 저녁 교대 직전 · 동쪽 교차부 막힘 → 북쪽 길 우회 · 이 사건 판에서만 씀',
     [(12., -101., '계단실 문 앞', 'base'), (4.7, -101., None, 'base'), (4.7, -59., '서쪽 길 · 대기점', 'move'),
      (4.7, -4.7, '북서 교차', 'move'), (75., -4.7, '북쪽 길과 가운데 남북 길 교차', 'photo'),
      (145.3, -4.7, '북동 교차 · 도착 기록', 'move'), (145.3, -59., '막힌 동쪽 교차부 (다음 조)', 'move'),
      (112., -59., '높은 배관대 밑', 'base'), (37., -59., '태양광 판 북쪽', 'base'), (4.7, -59., None, 'move'),
      (4.7, -101., None, 'move'), (12., -101., '계단실 문 앞', 'end')]),
    ('H-A/우회 점심 · 동서 통로 1 (11:55 경로 막힘)', 'H-A ',
     '승인 표 혼잡 사건 · 공정동 11:55 점심 · (60, -117) 막힘 → 동서 통로 1 우회 · 이 사건 판에서만 씀',
     [(4.75, -86., '화물 승강기 앞', 'base'), (4.75, -117., '서쪽 벽과 동서 통로 2 교차 · 대기점', 'move'),
      (4.75, -58., '동서 통로 1과 서쪽 벽 교차', 'move'), (120., -58., '동서 통로 1과 남북 통로 2 교차', 'move'),
      (120., -117., '동서 통로 2와 남북 통로 2 교차 · 우회 도착', 'photo'),
      (60., -117., '동서 통로 2와 남북 통로 1 교차 · 통행 회복 뒤 관찰', 'photo'),
      (4.75, -117., None, 'move'), (4.75, -86., '화물 승강기 앞', 'end')]),
)


class Stop(SystemExit):
    pass


def mission_ref(db, org_id, name):
    rows = db.execute(select(Mission.id, Mission.latest_version).where(Mission.org_id == org_id, Mission.name == name,
        Mission.archived_at.is_(None), Mission.sim_history.is_(False))).all()
    if len(rows) != 1:
        raise Stop(f'임무 "{name}" 이 하나가 아닙니다; 멈춤')
    return str(rows[0][0]), rows[0][1]


def base_scenario(db, org_id, prefix):
    rows = db.scalars(select(Scenario).where(Scenario.org_id == org_id, Scenario.archived_at.is_(None),
        Scenario.sim_history.is_(False), Scenario.name.startswith(prefix))).all()
    if len(rows) != 1:
        raise Stop(f'"{prefix.strip()}" 시나리오가 하나가 아닙니다; 멈춤')
    return rows[0], latest(db, rows[0])


def latest(db, row):
    return db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == row.id,
                                                   ScenarioVersion.number == row.latest_version))


def waypoints(points, base, refs):
    """points: [(x, y, label, kind)], base: 정규 시나리오 waypoints, refs: {'photo'|'move': (id, 판)}."""
    out = []
    for i, (x, y, label, kind) in enumerate(points):
        nxt = points[i + 1] if i + 1 < len(points) else None
        yaw = math.atan2(nxt[1] - y, nxt[0] - x) if nxt else base[-1]['yaw']
        if kind == 'base':
            same = [w for w in base if abs(w['x'] - x) < 1e-6 and abs(w['y'] - y) < 1e-6]
            if not same:
                raise Stop(f'정규 시나리오에 ({x}, {y}) 지점이 없습니다; 멈춤')
            mid, mver = same[0]['mission_id'], same[0]['mission_version']
        elif kind == 'end':
            if abs(base[-1]['x'] - x) > 1e-6 or abs(base[-1]['y'] - y) > 1e-6:
                raise Stop('끝 지점이 정규 시나리오 끝과 다릅니다; 멈춤')
            mid, mver = base[-1]['mission_id'], base[-1]['mission_version']
        else:
            mid, mver = refs[kind]
        out.append(dict(floor_id=base[0]['floor_id'], map_version_id=base[0]['map_version_id'], x=x, y=y,
                        yaw=round(yaw, 4), name=label, mission_id=mid, mission_version=mver, waypoint_ref=None))
    return out


def apply(factory, org_id, admin_id):
    out = []
    with factory.begin() as db:
        user = db.get(User, admin_id)
        refs = dict(photo=mission_ref(db, org_id, PHOTO), move=mission_ref(db, org_id, MOVE))
        for name, prefix, notes, points in DETOURS:
            if db.scalar(select(Scenario).where(Scenario.org_id == org_id, Scenario.name == name,
                                                Scenario.archived_at.is_(None))):
                out.append(dict(name=name, result='이미 있음'))
                continue
            base, version = base_scenario(db, org_id, prefix)
            body = C.ScenarioWrite(name=name, waypoints=waypoints(points, version.waypoints, refs),
                                   finish=version.finish, notes=notes)

            def fail(status, code, message, details=None):
                raise Stop(f'{name}: 저장 검사 실패 {status} {code} {message} {json.dumps(details, ensure_ascii=False)}')
            checked = preview(db, user, body, fail)
            if not checked.reachable:
                fail(422, 'PRECHECK_FAILED', '갈 수 없는 지점', checked.model_dump(mode='json'))
            row = Scenario(org_id=org_id, name=name, created_by=admin_id, version=1, latest_version=1)
            db.add(row)
            db.flush()
            db.add(ScenarioVersion(org_id=org_id, scenario_id=row.id, name=name, number=1, created_by=admin_id,
                waypoints=[p.model_dump(mode='json') for p in body.waypoints], finish=body.finish.model_dump(mode='json'),
                notes=notes, floor_ids=checked.floor_ids, map_version_ids=checked.map_version_ids,
                required_devices=checked.required_devices, est_distance_m=checked.est_distance_m))
            event(db, org_id, 'SCENARIO_CREATED', admin_id, {'id': str(row.id), 'name': name, 'number': 1})
            out.append(dict(name=name, id=str(row.id), points=len(points), est_distance_m=round(checked.est_distance_m, 1)))
    return out


def back(factory, org_id):
    out = []
    with factory.begin() as db:
        for name, *_ in DETOURS:
            row = db.scalar(select(Scenario).where(Scenario.org_id == org_id, Scenario.name == name).with_for_update())
            if row is None:
                out.append(dict(name=name, result='없음'))
                continue
            versions = db.scalars(select(ScenarioVersion).where(ScenarioVersion.scenario_id == row.id)).all()
            ids = [v.id for v in versions]
            used = sum(db.scalar(select(func.count()).select_from(m).where(m.scenario_version_id.in_(ids)))
                       for m in (Assignment, Run, AgentPlanMap)) + db.scalar(select(func.count()).select_from(
                ScheduleSlot).where(ScheduleSlot.scenario_id == row.id))
            if used:
                raise Stop(f'{name} 을 배정 · 일정 · 실행 {used} 건이 씁니다; 멈춤')
            db.execute(delete(Event).where(Event.org_id == org_id, Event.code.in_(
                ('SCENARIO_CREATED', 'SCENARIO_VERSION_CREATED')), Event.data['id'].astext == str(row.id)))
            for v in versions:
                db.delete(v)
            db.flush()
            db.delete(row)
            out.append(dict(name=name, removed=str(row.id)))
    return out


def show(factory, org_id):
    with factory() as db:
        out = []
        for name, *_ in DETOURS:
            row = db.scalar(select(Scenario).where(Scenario.org_id == org_id, Scenario.name == name,
                                                   Scenario.archived_at.is_(None)))
            out.append(dict(name=name, points=None if row is None else [
                (w['x'], w['y'], w.get('name')) for w in latest(db, row).waypoints]))
        return out


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--org', type=UUID, required=True)
    p.add_argument('mode', nargs='?', choices=('apply', 'back', 'show'), default='show')
    a = p.parse_args(argv)
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    try:
        with factory() as db:
            admin_id = db.scalar(select(User.id).where(User.org_id == a.org, User.role == 'ORG_ADMIN',
                User.username == 'admin', User.archived_at.is_(None)))
        result = (apply(factory, a.org, admin_id) if a.mode == 'apply' else back(factory, a.org) if a.mode == 'back'
                  else show(factory, a.org))
        print(json.dumps(result, ensure_ascii=False))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
