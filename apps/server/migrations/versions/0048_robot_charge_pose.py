"""로봇 충전 자리 (A6 복귀 · 팀장 11/29 17:13 「복귀 = 충전 자리, 없으면 임무 출발점」).

robots.charge_pose: null 허용 JSONB {floor_id, x, y, yaw} (계약 ChargePose). 기존 행은 null (더하기만).
fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

번호: 이 가지 (feature/a6-voice-stt) 의 머리는 0047 이다. 다른 가지가 0048 을 먼저 쓰면 합칠 때 이 파일의
revision 만 다음 번호로, down_revision 을 그 앞 머리로 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0048'
down_revision = '0047'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('charge_pose', postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column('robots', 'charge_pose')
