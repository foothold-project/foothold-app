"""조종권 기간 (팀장 11/29 20:40 · A4): lease_log 에 기간과 끝난 까닭.

lease_log.duration: 요청 때 고른 기간 (URGENT · H1 · TODAY · PERMANENT), 없으면 null. ACCEPT · 그 조종권의
RELEASE · EXPIRE 줄에 남는다. lease_log.end_reason: RELEASE · EXPIRE 의 까닭 (lease_release · lease_expired ·
lease_period_end · admin_takeover ...), 다른 줄은 null. 더하기만, 기존 행은 null.

번호: 이 가지 (feature/a4-lease-period-bundle5e) 의 머리는 0049 다. 다른 가지가 0050 을 먼저 쓰면 합칠 때 이 파일의
revision 만 다음 번호로, down_revision 을 그 앞 머리로 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa

revision = '0050'
down_revision = '0049'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('lease_log', sa.Column('duration', sa.Text(), nullable=True))
    op.add_column('lease_log', sa.Column('end_reason', sa.Text(), nullable=True))
    op.create_check_constraint('lease_log_duration', 'lease_log',
                               "duration IS NULL OR duration IN ('URGENT','H1','TODAY','PERMANENT')")


def downgrade():
    op.drop_constraint('lease_log_duration', 'lease_log', type_='check')
    op.drop_column('lease_log', 'end_reason')
    op.drop_column('lease_log', 'duration')
