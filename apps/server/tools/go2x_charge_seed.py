"""Go2 X 충전 자리를 큰 공장 1 층 충전소 A 로 넣는 시드 도구 · 되돌리기 포함 (PUBLIC-GAP 12/07 23:19 A8).

분류 · 운영 DB 변경 도구 (mai 가 배포 때 돌림 · 공개 화면에서 클릭으로 바꾸지 않음)
작성 · 2026-12-07 fix/public-settings-check-srv-2327 작업자 (task_9142dda5f114)
근거 · PUBLIC-GAP.md A8 · 승인 시안 B2 m5 (실기 Go2 X 충전 자리 「큰 공장 1층 · 충전소 A 앞 · 방향 0°」)
요지 · Go2 X robots.charge_pose 를 큰 공장 1 층 승인 지도 판의 시나리오 지점 「충전소 A」 좌표로. 좌표는 짓지 않고 DB 에서 찾는다
상태 · 코드만 준비 · 운영 DB 에서 돌리지 않음 (단위 시험만)

하는 일 (기본은 dry-run, 바꿀 것만 출력 · --apply 때만 씀 · 쓰기 전 되돌리기 파일을 먼저 남김):
  1. 조직의 살아 있는 실기 로봇 「Go2 X」 하나를 찾는다 (없거나 이름이 겹치면 멈춤).
  2. 이름이 「큰 공장」 인 살아 있는 건물의 1 층 (floors.name 1층 · 1F · 또는 level 1) 하나와 그 승인 지도 판 (approved_version_id) 을 찾는다.
  3. 그 지도 판의 시나리오 지점 가운데 이름이 「충전소 A」 인 것의 좌표를 쓴다. 여러 시나리오에 같은 이름이 있으면 좌표가 모두 같을 때만
     (다르면 멈추고 목록만 출력). 방향은 0 (시안 「방향 0°」).
  4. charge_pose = {floor_id, map_version_id, x, y, yaw: 0, label: 「충전소 A」}. label 은 서버 PATCH 규칙 (robots.charge_label:
     같은 지도 판 「충전」 지점 가운데 15 m 안 가장 가까운 이름) 과 같은 값이 되도록 그 지점 이름을 그대로 쓴다.
  충전 자리가 이미 있으면 (어떤 값이든) 아무것도 쓰지 않는다. 쓰는 UPDATE 도 「지금 비어 있음」 을 조건으로 건다.
  되돌리기는 지금 값이 이 도구가 넣은 값 그대로일 때만 비운다 (사람이 뒤에 저장한 값은 그대로 둠).
  같은 이름 지점에 수가 아닌 좌표가 섞이면 멈춘다. 되돌리기 파일은 커밋 전에 쓴다 (쓰지 못하면 바꾼 것도 되돌려짐).

쓰기:
  python -m apps.server.tools.go2x_charge_seed                          # dry-run
  python -m apps.server.tools.go2x_charge_seed --apply --backup <파일.json>
  python -m apps.server.tools.go2x_charge_seed --revert <파일.json> [--apply]
접속은 FH_MIGRATE_DATABASE_URL (없으면 FH_DATABASE_URL). 접속 문자열은 출력하지 않는다.
"""
import argparse
import json
import math
import os
import sys

ORG = '00000000-0000-4000-8000-000000000001'
ROBOT, BUILDING, POINT = 'Go2 X', '큰 공장', '충전소 A'
FLOOR_NAMES = ('1층', '1F', '1')
ROBOT_SQL = 'select id, name, charge_pose from robots where org_id = %s and name = %s and archived_at is null and simulation is not true'
FLOORS_SQL = ('select f.id, f.name, f.level, f.approved_version_id from floors f join buildings b '
              'on b.org_id = f.org_id and b.id = f.building_id '
              'where f.org_id = %s and b.name = %s and b.archived_at is null and f.archived_at is null')
# 지점 좌표: robots.CHARGE_POINTS_SQL 과 같은 시나리오 지점 펼치기 (이름은 같음 비교)
POINTS_SQL = ("select w->'x' as x, w->'y' as y from scenario_versions sv cross join lateral jsonb_array_elements("
              "case when jsonb_typeof(sv.waypoints) = 'array' then sv.waypoints else '[]'::jsonb end) w "
              "where sv.org_id = %s and w->>'map_version_id' = %s and w->>'name' = %s")


def connect():
    import psycopg
    from psycopg.rows import dict_row
    url = os.environ.get('FH_MIGRATE_DATABASE_URL') or os.environ.get('FH_DATABASE_URL')
    if not url:
        sys.exit('FH_MIGRATE_DATABASE_URL 또는 FH_DATABASE_URL 이 필요합니다.')
    return psycopg.connect(url.replace('postgresql+psycopg://', 'postgresql://'), row_factory=dict_row)


def pick_floor(floors):
    """[{id, name, level, approved_version_id}] 가운데 1 층 하나 (이름 1층 · 1F · 1 이 먼저, 없으면 level 1). 하나가 아니면 (None, 까닭)."""
    named = [f for f in floors if (f['name'] or '').strip() in FLOOR_NAMES]
    hit = named or [f for f in floors if f['level'] == 1]
    if len(hit) != 1:
        return None, f'{BUILDING} 1 층이 하나가 아님 ({len(hit)} 개: {[f["name"] for f in hit]})'
    if hit[0]['approved_version_id'] is None:
        return None, f'{BUILDING} {hit[0]["name"]} 에 승인된 지도 판이 없음'
    return hit[0], None


def pick_point(points):
    """[{x, y}] (같은 이름 지점들) → 좌표 하나. 없거나 좌표가 서로 다르거나 유한 수가 아니면 (None, 까닭)."""
    ok = lambda p: all(type(p[k]) in (int, float) and math.isfinite(p[k]) for k in ('x', 'y'))
    if any(not ok(p) for p in points):   # 틀린 좌표가 섞이면 사람이 먼저 확인 (Codex VERIFY-PUBLIC-GAP A8 3)
        return None, f'지점 「{POINT}」 에 수가 아닌 좌표가 섞임 · 확인 뒤 다시'
    good = {(p['x'], p['y']) for p in points}
    if len(good) != 1:
        return None, f'지점 「{POINT}」 좌표가 하나가 아님 ({sorted(good)})'
    x, y = good.pop()
    return dict(x=float(x), y=float(y)), None


def want_pose(floor, point):
    return dict(floor_id=str(floor['id']), map_version_id=str(floor['approved_version_id']),
                x=point['x'], y=point['y'], yaw=0.0, label=POINT)


def plan(cur, org):
    """{robot, old, new} 또는 {warn}. 아무것도 쓰지 않는다."""
    cur.execute(ROBOT_SQL, (org, ROBOT))
    robots = cur.fetchall()
    if len(robots) != 1:
        return dict(warn=f'{ROBOT}: 살아 있는 실기 로봇이 하나가 아님 ({len(robots)} 대) · 바꾸지 않음')
    cur.execute(FLOORS_SQL, (org, BUILDING))
    floor, why = pick_floor(cur.fetchall())
    if floor is None:
        return dict(warn=why)
    cur.execute(POINTS_SQL, (org, str(floor['approved_version_id']), POINT))
    point, why = pick_point(cur.fetchall())
    if point is None:
        return dict(warn=why)
    r = robots[0]
    # 비어 있을 때만 넣는다: 사람이 이미 정한 충전 자리 (같은 값 포함) 는 건드리지 않음 (Codex VERIFY-PUBLIC-GAP A8 1)
    return dict(robot=str(r['id']), old=r['charge_pose'], new=want_pose(floor, point) if r['charge_pose'] is None else None, floor=floor['name'])


def apply(cur, org, p):
    """쓰는 순간에도 비어 있을 때만 (계획 뒤 누가 저장했으면 0 행 → None · 아무것도 안 바꿈)."""
    cur.execute("update robots set charge_pose = %s::jsonb where org_id = %s and id = %s and (charge_pose is null or charge_pose = 'null'::jsonb)",
                (json.dumps(p['new']), org, p['robot']))
    return dict(robot=p['robot'], old=None, new=p['new']) if cur.rowcount == 1 else None


def revert(cur, org, undo):
    """이 도구가 넣은 값이 그대로일 때만 비운다 (뒤에 사람이 다시 저장했으면 0 행 → False · 아무것도 안 바꿈 · Codex A8 2)."""
    cur.execute('update robots set charge_pose = null where org_id = %s and id = %s and charge_pose = %s::jsonb',
                (org, undo['robot'], json.dumps(undo['new'])))
    return cur.rowcount == 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--org', default=ORG)
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--backup', help='--apply 때 되돌리기 파일 (필수 · 있는 파일은 덮지 않음)')
    ap.add_argument('--revert', help='되돌리기 파일로 되돌림 (--apply 없으면 내용만 출력)')
    a = ap.parse_args(argv)
    if a.apply and not a.revert and not a.backup:
        sys.exit('--apply 에는 --backup 이 필요합니다')
    with connect() as conn, conn.cursor() as cur:
        if a.revert:
            undo = json.load(open(a.revert, encoding='utf-8'))
            print(json.dumps(undo, ensure_ascii=False, indent=1))
            if a.apply:
                if not revert(cur, a.org, undo):
                    conn.rollback()
                    print('멈춤: 지금 충전 자리가 이 도구가 넣은 값이 아님 (뒤에 바뀜) · 바꾸지 않음')
                    return
                conn.commit()
                print('되돌림 완료 (충전 자리 비움)')
            else:
                conn.rollback()
                print('dry-run: --apply 로 되돌림')
            return
        p = plan(cur, a.org)
        print(json.dumps(p, ensure_ascii=False, indent=1))
        if 'warn' in p or p['new'] is None:
            conn.rollback()
            print('바꿀 것 없음' if 'warn' not in p else '멈춤: 위 까닭')
            return
        if not a.apply:
            conn.rollback()
            print('dry-run: 바꾸지 않음 · --apply --backup <파일> 로 씀')
            return
        undo = apply(cur, a.org, p)
        if undo is None:
            conn.rollback()
            print('멈춤: 계획 뒤 충전 자리가 저장됨 · 바꾸지 않음')
            return
        with open(a.backup, 'x', encoding='utf-8') as f:
            json.dump(undo, f, ensure_ascii=False, indent=1)
        conn.commit()
        print(f'적용 완료 · 되돌리기 파일 {a.backup}')


if __name__ == '__main__':
    main()
