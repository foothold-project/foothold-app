"""조종권 요청 시한 30 초 (팀장 11/29 05:24 D11 · reviewer 조건). 데이터만 바꾼다.

조직 설정에 옛 기본값 10 이 그대로 저장된 조직만 30 으로 올린다. 다른 값 (5~30 사이에서 사람이 고른 값) 과
저장하지 않은 조직 (새 기본값 30 을 읽음) 은 그대로 둔다. 되돌리기는 30 을 10 으로 되돌리지 않는다 (사람이 고른
30 과 가를 수 없음).

번호: 이 가지 (local/bundle-1129-g 기준) 의 머리는 0042 다. 다른 가지가 0043 을 먼저 쓰면 합칠 때 번호와
down_revision 을 한 줄 바꾼다 (머리 둘 방지).
"""
from alembic import op

revision = '0043'
down_revision = '0042'
branch_labels = None
depends_on = None

UPGRADE_SQL = ("UPDATE organizations SET settings = jsonb_set(settings, '{lease_request_timeout_s}', '30'::jsonb) "
               "WHERE settings->'lease_request_timeout_s' = '10'::jsonb")


def upgrade():
    op.execute(UPGRADE_SQL)


def downgrade():
    pass
