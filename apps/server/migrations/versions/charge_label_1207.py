"""충전 자리 이름 (팀장 12/07 00:07 「오늘 서버 칸 만들어 넣기」 · B2 시안 「충전소 A 앞 · 방향 0°」).

스키마 변경 없음 · 더하기만: robots.charge_pose JSONB 안에 label 키를 더한다. 이름은 지어내지 않는다:
같은 조직 · 같은 지도 판 (charge_pose.map_version_id) 시나리오 지점 가운데 이름에 「충전」 이 든 가장 가까운 곳이
15 m 안이면 그 이름 (fh_server.robots.CHARGE_LABEL_SQL 과 같은 규칙, 그 뒤 저장은 PATCH 가 정한다). 없으면 그대로.
되돌리기 = label 키만 뺀다 (좌표 · 층 · 방향은 그대로). 옛 서버 판은 label 을 모른다 (계약 extra forbid) →
옛 판으로 내리기 전에 downgrade 를 먼저 건다.
"""
from alembic import op

revision = 'charge_label_1207'
down_revision = 'merge_duty_rehearsal_1203'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE robots r SET charge_pose = r.charge_pose || jsonb_build_object('label', left(s.name, 128))
        FROM (SELECT r2.id, (
                SELECT w->>'name' FROM scenario_versions sv CROSS JOIN LATERAL jsonb_array_elements(
                    CASE WHEN jsonb_typeof(sv.waypoints) = 'array' THEN sv.waypoints ELSE '[]'::jsonb END) w
                WHERE sv.org_id = r2.org_id AND w->>'map_version_id' = r2.charge_pose->>'map_version_id'
                  AND w->>'name' LIKE '%충전%'
                  AND jsonb_typeof(w->'x') = 'number' AND jsonb_typeof(w->'y') = 'number'
                  AND ((w->>'x')::float8 - (r2.charge_pose->>'x')::float8) ^ 2
                    + ((w->>'y')::float8 - (r2.charge_pose->>'y')::float8) ^ 2 <= 225
                ORDER BY ((w->>'x')::float8 - (r2.charge_pose->>'x')::float8) ^ 2
                       + ((w->>'y')::float8 - (r2.charge_pose->>'y')::float8) ^ 2, w->>'name'
                LIMIT 1) AS name
              FROM robots r2
              WHERE jsonb_typeof(r2.charge_pose) = 'object' AND r2.charge_pose ? 'map_version_id'
                AND jsonb_typeof(r2.charge_pose->'x') = 'number' AND jsonb_typeof(r2.charge_pose->'y') = 'number'
                AND NOT r2.charge_pose ? 'label') s
        WHERE s.id = r.id AND s.name IS NOT NULL""")


def downgrade():
    op.execute("UPDATE robots SET charge_pose = charge_pose - 'label' WHERE jsonb_typeof(charge_pose) = 'object' AND charge_pose ? 'label'")
