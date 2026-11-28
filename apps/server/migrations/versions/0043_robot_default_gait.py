"""로봇 기본 걷기 모드 (로봇 설정 「걷기 모드」, REQ-lead-1129 D22).

robots.default_gait: null 허용, 기존 행은 null (더하기만, 행을 바꾸지 않음). 값은 계약 GaitName 과 같은 넷.
fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001). 0039 demo 와 같이 따로 주지 않는다.

번호: 이 가지 (local/bundle-1129-g) 의 머리는 0042 다. 다른 가지가 0043 을 먼저 쓰면 합칠 때 이 파일의
revision 만 다음 번호로 바꾸고 down_revision 을 그 앞 머리로 한 줄 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa

revision = '0043'
down_revision = '0042'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('default_gait', sa.Text(), nullable=True))
    op.create_check_constraint('robot_default_gait', 'robots',
                               "default_gait IS NULL OR default_gait IN ('classic','sport','start','ame2')")


def downgrade():
    op.drop_constraint('robot_default_gait', 'robots', type_='check')
    op.drop_column('robots', 'default_gait')
