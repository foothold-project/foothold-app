"""시뮬 · 데모 로봇 「연결 끊기」 표시 (11/29, 조정 2 단계).

robots.disconnected_at: null 허용, 기존 행은 null (더하기만). 값이 있는 동안 서버는 그 로봇의 에이전트 연결을
받지 않는다 (realtime.agent_auth). 「다시 연결」 은 null 로 되돌린다. DB 에 있으므로 서버 · 시뮬 관리자를 다시 켜도 그대로다.
fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

번호: 0043 은 S2 (robot_default_gait), 0044 는 S1. 이것은 0045.
"""
from alembic import op
import sqlalchemy as sa

revision = '0045'
# 0044 는 S1 (local/lease-owner-1129, lease_request_timeout_30) 자리. 이 가지에는 0044 가 없어 0043 뒤에 잇고,
# 합칠 때 down_revision 을 '0044' 로 한 줄 바꾼다 (머리 둘 방지, 조정 06:21 번호 결정).
down_revision = '0043'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('disconnected_at', sa.DateTime(timezone=True), nullable=True))


def downgrade():
    op.drop_column('robots', 'disconnected_at')
