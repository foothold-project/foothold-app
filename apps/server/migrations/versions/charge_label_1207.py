"""충전 자리 이름 (팀장 12/07 00:07 「오늘 서버 칸 만들어 넣기」 · B2 시안 「충전소 A 앞 · 방향 0°」).

스키마 변경 없음 · 더하기만: robots.charge_pose JSONB 안에 label 키를 더한다. 이름은 지어내지 않는다:
같은 조직 · 같은 지도 판 (charge_pose.map_version_id) 시나리오 지점 가운데 이름에 「충전」 이 든 가장 가까운 곳이
15 m 안이면 그 이름 (fh_server.robots.nearest_charge_name 과 같은 규칙, 그 뒤 저장은 PATCH 가 정한다). 없으면 그대로.
거리는 파이썬에서 잰다: 아주 큰 유한 좌표 (1e155 등) 는 SQL 제곱에서 float8 이 넘쳐 이전이 멈췄다 (Codex VERIFY-CHARGE 1 절) → 그런 행은 이름 없이 넘어간다.
되돌리기 = label 키만 뺀다 (좌표 · 층 · 방향은 그대로). 옛 서버 판은 label 을 모른다 (계약 extra forbid) →
옛 판으로 내리기 전에 downgrade 를 먼저 건다.
"""
import json

from alembic import context, op
import sqlalchemy as sa

revision = 'charge_label_1207'
down_revision = 'merge_duty_rehearsal_1203'
branch_labels = None
depends_on = None

LIMIT_M = 15.0

# 오프라인 (alembic upgrade --sql) 은 SELECT 결과를 읽을 수 없어 같은 규칙을 SQL 한 문장으로 낸다 (Codex VERIFY-CHARGE2 1 절).
# 판정은 온라인 nearest() 와 같은 float8 식이다: dx = abs(float8 - float8), (dx*dx)+(dy*dy) <= 225 (VERIFY-CHARGE3 2 절:
# numeric 으로 재면 -46.999 / -31.999 가 15.000 으로 붙고 파이썬 float 는 15.000000000000004 로 빠졌다).
# float8 뺄셈이 넘치는 경우 (부호가 다르고 합이 1e308 이상) 는 파이썬에서 inf 로 빠지므로 SQL 에서도 NULL 로 뺀다.
# float8 범위 밖 jsonb 수 (1e400 등) 는 파이썬에서 inf 가 되어 빠지므로 SQL 에서도 뺀다. 캐스트는 중첩 CASE 로 형 검사 뒤에만 한다.
# 같은 거리면 이름을 코드 포인트 순 (COLLATE "C") 으로 골라 파이썬 (d2, name) 순서와 맞춘다. 온라인 경로는 이 SQL 을 쓰지 않는다.
MAX_F8 = '1.7976931348623157e308'


def _axis(a):
    w, r = f"(w->>'{a}')", f"(r2.charge_pose->>'{a}')"
    return f"""CASE WHEN jsonb_typeof(w->'{a}') = 'number' AND jsonb_typeof(r2.charge_pose->'{a}') = 'number' THEN
             CASE WHEN abs({w}::numeric) <= {MAX_F8} AND abs({r}::numeric) <= {MAX_F8} THEN
               CASE WHEN sign({w}::numeric) = sign({r}::numeric) OR abs({w}::numeric) + abs({r}::numeric) < 1e308
                    THEN abs({w}::float8 - {r}::float8) END END END"""


def _sq(v):
    # PostgreSQL float8 곱은 0 이 아닌 두 수의 곱이 0 으로 떨어지면 22003 underflow 를 낸다 (파이썬은 조용히 0).
    # 1e-154 아래면 제곱이 1e-308 아래라 거리 판정 · 순서에 의미가 없으므로 0 으로 둔다 (Codex VERIFY-CHARGE3 5 절).
    return f"(CASE WHEN {v} < 1e-154 THEN 0::float8 ELSE {v} * {v} END)"


D2 = f"{_sq('c.dx')} + {_sq('c.dy')}"

OFFLINE_SQL = f"""
UPDATE robots r SET charge_pose = r.charge_pose || jsonb_build_object('label', left(n.name, 128))
FROM (
  SELECT DISTINCT ON (c.id) c.id, c.name
  FROM (
    SELECT r2.id, w->>'name' AS name,
           {_axis('x')} AS dx,
           {_axis('y')} AS dy
    FROM robots r2
    JOIN scenario_versions sv ON sv.org_id = r2.org_id
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(sv.waypoints) = 'array' THEN sv.waypoints ELSE '[]'::jsonb END) w
    WHERE jsonb_typeof(r2.charge_pose) = 'object' AND r2.charge_pose ? 'map_version_id'
      AND jsonb_typeof(r2.charge_pose->'x') = 'number' AND jsonb_typeof(r2.charge_pose->'y') = 'number'
      AND NOT r2.charge_pose ? 'label'
      AND w->>'map_version_id' = r2.charge_pose->>'map_version_id'
      AND strpos(w->>'name', '충전') > 0
  ) c
  WHERE c.dx <= 15 AND c.dy <= 15 AND {D2} <= 225
  ORDER BY c.id, {D2}, c.name COLLATE "C"
) n
WHERE r.id = n.id
"""


def nearest(points, x, y):
    best = None
    for name, px, py in points:
        try:
            dx, dy = abs(float(px) - float(x)), abs(float(py) - float(y))
        except (TypeError, ValueError, OverflowError):
            continue
        if dx > LIMIT_M or dy > LIMIT_M:
            continue
        d2 = dx * dx + dy * dy   # 오프라인 SQL 과 같은 float8 식 · 같은 경계 (<= 225)
        if d2 <= LIMIT_M * LIMIT_M and (best is None or (d2, name) < best):
            best = (d2, name)
    return best and best[1]


def upgrade():
    if context.is_offline_mode():
        op.execute(OFFLINE_SQL)
        return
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
