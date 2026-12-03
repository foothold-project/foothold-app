"""해외 플랜트 두 가지 (mai 12/03 15:03, 30 일 예행 4 차).

(1) scenarios: 배관 층 L-A · L-C 를 승인 시나리오 표에 맞춘다.

승인 표 (SCENARIO-MISSIONS-1202.md 「배관층 접근 구간 점검」) 는 st-01a 위 쉼판 (323.75, -62.82) 에서 시작하고 계단 오르내림 ·
걷기 전환이 없다. DB 의 L-A · L-C (mission-v3) 는 그 앞에 계단 아래 두 지점 (301.5 충전 · 312.6 계단 발) 과 GAIT_SWITCH
(start · ame2) 를 더한 판이다. 이 도구는 두 시나리오에 새 판을 하나씩 더한다:

- 계단 아래 두 지점 (301.5 · 312.6) 과 승인 표 끝 (st-01b 위 쉼판 592.25) 동쪽 지점 (L-A 의 ln-35 · rk-02 · rk-03, 덱 끝
  1129.5 포함) 을 뺀다 (mai 15:43). 빼서 같은 자리가 잇달아 남으면 하나로 합친다. 시작 쉼판은 이동 전용 임무 (steps=[]) 로, 돌아온 쉼판은 원래 끝 (301.5) 의
  배터리 기록 임무로 바꾼다. 그 밖의 지점 · 임무 · finish 는 그대로다. 남은 GAIT_SWITCH 가 있으면 멈춘다.
- 저장은 서버 저장 경로와 같다 (missions.preview 로 지점 · 임무 판 확인, 판 번호 +1, SCENARIO_VERSION_CREATED).
- back: 이 도구가 더한 판 (notes 표식) 이 최신이고 어떤 배정 · 일정 · 실행도 그 판을 쓰지 않을 때만 지우고 앞 판으로 돌린다.
- AME-2 목표 거리 공통 값 (world.command) 은 건드리지 않는다.

(2) floor: 해외 플랜트 1층 공정 구역 층 (a7266fb5) floor_z 0.0 · 배관 층 (655fbabb) 7.0 (덱 윗면, plant_pipe_layer.json
  links az · 물리 월드 판 높이 7 m). 둘 다 HUMAN · sim_floor_id 없음. 비어 있으면 시뮬 카메라
  (simcam-scene.ts floorZ) 가 모형 맨 아래를 바닥으로 잡는데, 이 모형은 강재 말뚝 (fk_steel) 이 땅 (fk_ground y=0) 아래 0.5 m
  까지 내려가 카메라가 땅 밑 (-0.14 m) 에 선다 (사진 8 장 빈 장면). 물리 월드 바닥도 0.0 (map.json floor_z). floor_z 는 이
  층에서 보기 모형 바닥 (maps.model_floor_z · X-Model-Floor-Z) 으로만 쓰인다. 배관 층은 같은 까닭으로 카메라가 땅 높이에서
  배관대를 올려다봤다. back 은 값이 이 도구의 값일 때만 비운다.

(3) world: 30 일 예행 물리 월드 자산 $FH_SIM_MAPS_DIR/ui1-patrol-overseas-pipes/map.json 의 floor_z 0.0 → 7.0. 맞춘 L-A · L-C 는
  쉼판 (7 m) 에서 시작하므로 로봇이 덱 위에 생겨야 한다 (0.0 이면 쉼판 밑 땅 높이에 생겨 시작 24 초에 넘어짐). floor_z 칸만 바꾼다.

  FH_DATABASE_URL=<소유자> python -m apps.server.tools.overseas_1203 --org <id> scenarios|floor|world [apply|back|show]
"""
import argparse
import json
import os
from pathlib import Path
from uuid import UUID

from sqlalchemy import create_engine, delete, func, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server.api import event
from apps.server.fh_server.missions import preview
from apps.server.fh_server.models import (AgentPlanMap, Assignment, Event, Floor, Mission, MissionVersion, Run,
                                          Scenario, ScenarioVersion,
                                          ScheduleSlot, User)

PREFIXES = ('L-A ', 'L-C ')
STAIR = {(301.5, -62.82), (312.6, -62.82)}   # st-01a 아래 충전 · 계단 st-01a 발
LANDING = (323.75, -62.82)                   # st-01a 위 쉼판 (승인 표의 시작점)
MOVE_ONLY = 'v3 지나가기 (할 일 없음)'
EAST = 592.25                                # st-01b 위 쉼판 (승인 표의 동쪽 끝)
MARK = '승인 표 맞춤 12/03 (323.75 쉼판부터 · 592.25 까지 · 계단 · AME-2 전환 없음)'


class Stop(SystemExit):
    pass


def steps_of(db, org_id, point):
    v = db.scalar(select(MissionVersion).where(MissionVersion.org_id == org_id,
        MissionVersion.mission_id == UUID(point['mission_id']), MissionVersion.number == point['mission_version']))
    if v is None:
        raise Stop(f'임무 판이 없습니다: {point["mission_id"]} v{point["mission_version"]}')
    return v.steps


def aligned(points, steps, move_only):
    """새 지점 목록. points: 지금 판 waypoints, steps(point) -> 임무 단계, move_only: steps=[] 인 임무 (id, 판)."""
    def at(p, xy):
        return abs(p['x'] - xy[0]) < 1e-6 and abs(p['y'] - xy[1]) < 1e-6
    if not points or not any(at(points[0], s) for s in STAIR) or not any(at(points[-1], s) for s in STAIR):
        raise Stop('계단 아래에서 시작 · 끝나는 판이 아닙니다; 멈춤')
    last = points[-1]
    if [s['action'] for s in steps(last)] != ['SENSOR_LOG']:
        raise Stop('끝 지점이 배터리 기록이 아닙니다; 멈춤')
    kept = []
    for p in points:
        if any(at(p, s) for s in STAIR) or p['x'] > EAST + 1e-6:
            continue
        if kept and at(kept[-1], (p['x'], p['y'])):
            if steps(p) or steps(kept[-1]):
                raise Stop('합칠 같은 자리 두 지점에 할 일이 있습니다; 멈춤')
            continue
        kept.append(dict(p))
    if len(kept) < 2 or not at(kept[0], LANDING) or not at(kept[-1], LANDING):
        raise Stop('계단을 뺀 판이 쉼판에서 시작 · 끝나지 않습니다; 멈춤')
    kept[0].update(mission_id=str(move_only[0]), mission_version=move_only[1], name='쉼판 st-01a')
    kept[-1].update(mission_id=last['mission_id'], mission_version=last['mission_version'], name='쉼판 st-01a')
    kept[-1].pop('wait_s', None)
    for i, p in enumerate(kept[1:-1], 1):
        if any(s['action'] == 'GAIT_SWITCH' for s in steps(p)):
            raise Stop(f'가운데 지점 {i} 에 걷기 전환이 남습니다; 멈춤')
    return kept


def move_only(db, org_id):
    """mission-v3 의 이동 전용 임무 (L-A 가 쓰는 「v3 지나가기 (할 일 없음)」, steps=[]) 의 (id, 최신 판)."""
    rows = db.execute(select(Mission.id, MissionVersion.number, MissionVersion.steps).join(MissionVersion,
        (MissionVersion.mission_id == Mission.id) & (MissionVersion.number == Mission.latest_version)).where(
        Mission.org_id == org_id, Mission.name == MOVE_ONLY, Mission.archived_at.is_(None),
        Mission.sim_history.is_(False))).all()
    if len(rows) != 1 or rows[0].steps:
        raise Stop(f'이동 전용 임무 "{MOVE_ONLY}" (steps=[]) 가 하나가 아닙니다; 멈춤')
    return rows[0].id, rows[0].number


def scenarios(db, org_id):
    rows = []
    for prefix in PREFIXES:
        found = db.scalars(select(Scenario).where(Scenario.org_id == org_id, Scenario.archived_at.is_(None),
            Scenario.sim_history.is_(False), Scenario.name.startswith(prefix)).with_for_update()).all()
        if len(found) != 1:
            raise Stop(f'"{prefix.strip()}" 시나리오가 하나가 아닙니다 ({len(found)}); 멈춤')
        rows.append(found[0])
    return rows


def latest(db, row):
    return db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == row.id,
                                                   ScenarioVersion.number == row.latest_version))


def apply(factory, org_id, admin_id):
    out = []
    with factory.begin() as db:
        user = db.get(User, admin_id)
        for row in scenarios(db, org_id):
            v = latest(db, row)
            if MARK in (v.notes or ''):
                out.append(dict(name=row.name, number=v.number, result='이미 맞춤'))
                continue
            points = aligned(v.waypoints, lambda p: steps_of(db, org_id, p), move_only(db, org_id))
            body = C.ScenarioWrite(name=row.name, waypoints=points, finish=v.finish,
                                   notes=f'{v.notes} · {MARK}' if v.notes else MARK)

            def fail(status, code, message, details=None):
                raise Stop(f'{row.name}: 저장 검사 실패 {status} {code} {message} {json.dumps(details, ensure_ascii=False)}')
            checked = preview(db, user, body, fail)
            if not checked.reachable:
                fail(422, 'PRECHECK_FAILED', '갈 수 없는 지점', checked.model_dump(mode='json'))
            row.version, row.latest_version = row.version + 1, row.latest_version + 1
            db.add(ScenarioVersion(org_id=org_id, scenario_id=row.id, name=row.name, number=row.latest_version,
                created_by=admin_id, waypoints=[p.model_dump(mode='json') for p in body.waypoints],
                finish=body.finish.model_dump(mode='json'), notes=body.notes, floor_ids=checked.floor_ids,
                map_version_ids=checked.map_version_ids, required_devices=checked.required_devices,
                est_distance_m=checked.est_distance_m))
            event(db, org_id, 'SCENARIO_VERSION_CREATED', admin_id,
                  {'id': str(row.id), 'name': row.name, 'number': row.latest_version})
            out.append(dict(name=row.name, number=row.latest_version, points=len(points), was=len(v.waypoints),
                            est_distance_m=round(checked.est_distance_m, 2)))
    return out


def back(factory, org_id):
    out = []
    with factory.begin() as db:
        for row in scenarios(db, org_id):
            v = latest(db, row)
            if MARK not in (v.notes or '') or v.number < 2:
                out.append(dict(name=row.name, number=v.number, result='이 도구의 판이 아님 · 그대로'))
                continue
            used = sum(db.scalar(select(func.count()).select_from(m).where(m.scenario_version_id == v.id))
                       for m in (Assignment, Run, AgentPlanMap)) + db.scalar(select(func.count()).select_from(
                ScheduleSlot).where(ScheduleSlot.scenario_id == row.id, ScheduleSlot.scenario_version == v.number))
            if used:
                raise Stop(f'{row.name} v{v.number} 을 배정 · 일정 · 실행 {used} 건이 씁니다; 멈춤')
            db.execute(delete(Event).where(Event.org_id == org_id, Event.code == 'SCENARIO_VERSION_CREATED',
                Event.data['id'].astext == str(row.id), Event.data['number'].astext == str(v.number)))
            db.delete(v)
            db.flush()
            row.version, row.latest_version = row.version - 1, row.latest_version - 1
            out.append(dict(name=row.name, removed=v.number, number=row.latest_version))
    return out


def show(factory, org_id):
    with factory() as db:
        return [dict(name=row.name, number=row.latest_version,
                     points=[(p['x'], p['y'], p.get('name')) for p in latest(db, row).waypoints])
                for row in scenarios(db, org_id)]


FLOORS = {UUID('a7266fb5-df7c-4c58-9a83-30fab3ce2b3a'): 0.0,   # 해외 플랜트 · 1층 공정 구역
          UUID('655fbabb-df18-4673-8b95-19bf77405b49'): 7.0}   # 해외 플랜트 · 배관 층 (덱 윗면)


def floor_z(factory, org_id, admin_id, *, back=False, floors=FLOORS):
    """층마다 결과: 바꾼 값 · 'cleared' · None (이미 그 값). 하나라도 예상 밖이면 아무것도 바꾸지 않고 멈춘다."""
    out = {}
    with factory.begin() as db:
        for floor_id, value in floors.items():
            floor = db.get(Floor, floor_id, with_for_update=True)
            if floor is None or floor.org_id != org_id or floor.archived_at is not None:
                raise Stop(f'층 {floor_id} 이 없습니다; 멈춤')
            if floor.sim_floor_id is not None or floor.provenance == 'SIMULATION':
                raise Stop(f'{floor.name}: 시뮬 연결 층입니다 (floor_z 는 시뮬 목록 값); 멈춤')
            want, have = (None, value) if back else (value, None)
            if floor.floor_z == want:
                out[floor.name] = None
                continue
            if floor.floor_z != have:
                raise Stop(f'{floor.name}: floor_z 가 예상 ({have}) 과 다릅니다 ({floor.floor_z}); 멈춤')
            floor.floor_z = want
            event(db, org_id, 'FLOOR_UPDATED', admin_id,
                  {'id': str(floor.id), 'name': floor.name, 'fields': ['floor_z'], 'floor_z': want})
            out[floor.name] = want if want is not None else 'cleared'
    return out


WORLD = 'ui1-patrol-overseas-pipes'
WORLD_Z = (0.0, 7.0)


def world_z(maps_dir, *, back=False):
    """물리 월드 map.json 의 floor_z 칸만 바꾼다 (다른 칸 · 그림 그대로). 이미 그 값이면 None."""
    path = Path(maps_dir) / WORLD / 'map.json'
    data = json.loads(path.read_text())
    have, want = WORLD_Z[::-1] if back else WORLD_Z
    if data.get('floor_z') == want:
        return None
    if data.get('floor_z') != have:
        raise Stop(f'{path}: floor_z 가 예상 ({have}) 과 다릅니다 ({data.get("floor_z")}); 멈춤')
    data['floor_z'] = want
    tmp = path.with_suffix('.json.tmp')
    tmp.write_text(json.dumps(data))
    os.replace(tmp, path)
    return want


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--org', type=UUID, required=True)
    p.add_argument('what', choices=('scenarios', 'floor', 'world'))
    p.add_argument('mode', nargs='?', choices=('apply', 'back', 'show'), default='show')
    a = p.parse_args(argv)
    if a.what == 'world':
        maps_dir = os.environ['FH_SIM_MAPS_DIR']
        result = (json.loads((Path(maps_dir) / WORLD / 'map.json').read_text()).get('floor_z') if a.mode == 'show'
                  else world_z(maps_dir, back=a.mode == 'back'))
        print(json.dumps({a.what: result}, ensure_ascii=False))
        return
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    try:
        with factory() as db:
            admin_id = db.scalar(select(User.id).where(User.org_id == a.org, User.role == 'ORG_ADMIN',
                User.username == 'admin', User.archived_at.is_(None)))
        if a.what == 'floor':
            if a.mode == 'show':
                with factory() as db:
                    result = {db.get(Floor, f).name: db.get(Floor, f).floor_z for f in FLOORS}
            else:
                result = floor_z(factory, a.org, admin_id, back=a.mode == 'back')
        else:
            result = (apply(factory, a.org, admin_id) if a.mode == 'apply' else back(factory, a.org) if a.mode == 'back'
                      else show(factory, a.org))
        print(json.dumps({a.what: result}, ensure_ascii=False))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
