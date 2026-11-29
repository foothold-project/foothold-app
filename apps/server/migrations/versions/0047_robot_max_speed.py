"""로봇별 속도 상한 (로봇 설정 「속도 상한」, REQ-lead-1129 D22 · S19).

robots.max_speed_mps: null 허용, 기존 행은 null (더하기만, 행을 바꾸지 않음). null = 정책 · 조직 상한 그대로.
값은 0 초과 · 1.5 이하 (계약 RobotSpeedCap = teleop.SIM_CEILING max_vx). 시뮬 로봇만 값을 가진다
(실기 server-drive 는 정해진 속도 표라 잘라 보낼 수 없다). fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

번호: 이 가지 (local/s19-speedcap-1129) 의 머리는 0046 이다. 다른 가지가 0047 을 먼저 쓰면 합칠 때 이 파일의
revision 만 다음 번호로 바꾸고 down_revision 을 그 앞 머리로 한 줄 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa

revision = '0047'
down_revision = '0046'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('max_speed_mps', sa.Float(), nullable=True))
    op.create_check_constraint('robot_max_speed', 'robots',
                               'max_speed_mps IS NULL OR (simulation AND max_speed_mps > 0 AND max_speed_mps <= 1.5)')


def downgrade():
    op.drop_constraint('robot_max_speed', 'robots', type_='check')
    op.drop_column('robots', 'max_speed_mps')
