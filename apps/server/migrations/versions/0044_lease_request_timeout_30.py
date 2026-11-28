"""조종권 요청 시한 30 초 (팀장 11/29 05:24 D11 · reviewer 조건). 데이터만 바꾼다.

조직 설정에 옛 기본값 10 이 그대로 저장된 조직만 30 으로 올린다. 다른 값 (5~30 사이에서 사람이 고른 값) 과
저장하지 않은 조직 (새 기본값 30 을 읽음) 은 그대로 둔다. 되돌리기는 30 을 10 으로 되돌리지 않는다 (사람이 고른
30 과 가를 수 없음).

번호: S2 (local/robot-admin-1129) 의 0043_robot_default_gait 다음 자리 (합치는 순서 S2 → S1, 조정 세션 11/29 06:18).
"""
from alembic import op

revision = '0044'
down_revision = '0043'
branch_labels = None
depends_on = None

UPGRADE_SQL = ("UPDATE organizations SET settings = jsonb_set(settings, '{lease_request_timeout_s}', '30'::jsonb) "
               "WHERE settings->'lease_request_timeout_s' = '10'::jsonb")


def upgrade():
    op.execute(UPGRADE_SQL)


def downgrade():
    pass
