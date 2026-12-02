"""주간 · 야간 조 (팀장 12/03 03:46 「근무조, 대기조 번갈아가면서」).

robots.shift_crew: 'DAY' | 'NIGHT' | null. 정해진 로봇만 조 교대 시각 (조직 설정 shift_change_times) 에
shift_group 이 바뀐다: 주간 시간에는 DAY 가 근무조 (ON_DUTY), NIGHT 가 대기조 (STANDBY), 야간은 반대.
null 은 교대에 들지 않는다 (기존 로봇 · 실기는 그대로). 기존 행은 모두 null 로 시작한다.
fh_app 은 robots 에 이미 UPDATE 권한이 있다.
"""
from alembic import op
import sqlalchemy as sa

revision = 'shift_crew_1203'
down_revision = 'mission_reports_1202'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('shift_crew', sa.Text(), nullable=True))
    op.create_check_constraint('robot_shift_crew', 'robots', "shift_crew IS NULL OR shift_crew IN ('DAY','NIGHT')")


def downgrade():
    op.drop_constraint('robot_shift_crew', 'robots', type_='check')
    op.drop_column('robots', 'shift_crew')
