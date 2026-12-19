"""로봇 운용 조 (근무조 · 대기조, 팀장 12/02 12:20).

shift_group 은 총괄이 정하는 로봇 속성 (ON_DUTY · STANDBY). 기존 로봇은 모두 ON_DUTY 로 시작한다.
운영의 K-10~K-17 을 STANDBY 로 두는 것은 이 이전 뒤 PATCH /robots/{id} 로 한다 (자료 이름을 이전에 박지 않음).
fh_app 은 robots 에 이미 UPDATE 권한이 있다.
"""
from alembic import op
import sqlalchemy as sa

revision = 'shift_group_robot'
down_revision = 'wifiqr_wifi_only'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('shift_group', sa.Text(), nullable=False, server_default=sa.text("'ON_DUTY'")))
    op.create_check_constraint('robot_shift_group', 'robots', "shift_group IN ('ON_DUTY','STANDBY')")


def downgrade():
    op.drop_constraint('robot_shift_group', 'robots', type_='check')
    op.drop_column('robots', 'shift_group')
