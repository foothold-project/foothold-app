"""충전 자리 이름 (팀장 12/07 00:07 「오늘 서버 칸 만들어 넣기」 · B2 시안 「충전소 A 앞 · 방향 0°」).

스키마 변경 없음 · 더하기만: robots.charge_pose JSONB 안에 label 키를 더한다. 이름은 지어내지 않는다:
같은 조직 · 같은 지도 판 (charge_pose.map_version_id) 시나리오 지점 가운데 이름에 「충전」 이 든 가장 가까운 곳이
15 m 안이면 그 이름 (fh_server.robots.nearest_charge_name 과 같은 규칙, 그 뒤 저장은 PATCH 가 정한다). 없으면 그대로.
거리는 파이썬에서 잰다: 아주 큰 유한 좌표 (1e155 등) 는 SQL 제곱에서 float8 이 넘쳐 이전이 멈췄다 (Codex VERIFY-CHARGE 1 절) → 그런 행은 이름 없이 넘어간다.
되돌리기 = label 키만 뺀다 (좌표 · 층 · 방향은 그대로). 옛 서버 판은 label 을 모른다 (계약 extra forbid) →
옛 판으로 내리기 전에 downgrade 를 먼저 건다.
"""
import json
import math

from alembic import op
import sqlalchemy as sa

revision = 'charge_label_1207'
down_revision = 'merge_duty_rehearsal_1203'
branch_labels = None
depends_on = None

LIMIT_M = 15.0


def nearest(points, x, y):
    best = None
    for name, px, py in points:
        try:
            dx, dy = abs(float(px) - float(x)), abs(float(py) - float(y))
        except (TypeError, ValueError, OverflowError):
            continue
        if dx > LIMIT_M or dy > LIMIT_M:
            continue
        d = math.hypot(dx, dy)
        if d <= LIMIT_M and (best is None or (d, name) < best):
            best = (d, name)
    return best and best[1]


def upgrade():
    conn = op.get_bind()
    robots = conn.execute(sa.text("""
        SELECT id, org_id, charge_pose FROM robots
        WHERE jsonb_typeof(charge_pose) = 'object' AND charge_pose ? 'map_version_id'
          AND jsonb_typeof(charge_pose->'x') = 'number' AND jsonb_typeof(charge_pose->'y') = 'number'
          AND NOT charge_pose ? 'label'""")).all()
    points = {}
    for rid, org, pose in robots:
        key = (org, pose['map_version_id'])
        if key not in points:
            points[key] = conn.execute(sa.text("""
                SELECT w->>'name', w->'x', w->'y' FROM scenario_versions sv CROSS JOIN LATERAL jsonb_array_elements(
                    CASE WHEN jsonb_typeof(sv.waypoints) = 'array' THEN sv.waypoints ELSE '[]'::jsonb END) w
                WHERE sv.org_id = :org AND w->>'map_version_id' = :mv AND w->>'name' LIKE :pat
                  AND jsonb_typeof(w->'x') = 'number' AND jsonb_typeof(w->'y') = 'number'"""),
                dict(org=org, mv=str(pose['map_version_id']), pat='%충전%')).all()
        name = nearest(points[key], pose['x'], pose['y'])
        if name:
            conn.execute(sa.text("UPDATE robots SET charge_pose = charge_pose || CAST(:add AS jsonb) WHERE id = :id"),
                         dict(add=json.dumps({'label': name[:128]}, ensure_ascii=False), id=rid))


def downgrade():
    op.execute("UPDATE robots SET charge_pose = charge_pose - 'label' WHERE jsonb_typeof(charge_pose) = 'object' AND charge_pose ? 'label'")
