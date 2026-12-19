"""임시 예행 로봇 (팀장 12/03 17:27 「목록에 쌓이지 않고 그때만 쓰고 버리는 로봇」).

robots.sim_rehearsal_at: 시뮬 보기에서 띄운 예행 로봇의 마지막 화면 신호 시각 (null = 보통 로봇).
값이 있는 로봇은 로봇 · 관제 · 근무조 목록, 일정 가용, 기록 로봇 칸에서 빠지고 (띄운 사람 본인 목록에만 rehearsal 로 옴),
지우면 보관 (archived_at) 되며, 서버가 신호가 끊긴 지 오래면 스스로 지운다. 시뮬 로봇만 가질 수 있다.
되돌리기는 남은 예행 줄을 먼저 보관해 옛 판 목록에 나타나지 않게 한 뒤 열을 지운다.
"""
from alembic import op
import sqlalchemy as sa

revision = 'sim_rehearsal_1203'
down_revision = 'shift_crew_1203'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('sim_rehearsal_at', sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint('robot_rehearsal_sim', 'robots', 'sim_rehearsal_at IS NULL OR simulation')


def downgrade():
    op.execute('UPDATE robots SET archived_at = coalesce(archived_at, now()) WHERE sim_rehearsal_at IS NOT NULL')
    op.drop_constraint('robot_rehearsal_sim', 'robots', type_='check')
    op.drop_column('robots', 'sim_rehearsal_at')
