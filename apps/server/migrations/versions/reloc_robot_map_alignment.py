"""로봇 지도 위치 맞추기 (재위치 추정 1 단계 · 11/30 lead 「로봇 위치를 등록 지도에 맞추는 재위치 추정」).

robots.map_alignment: null 허용 JSONB {alignment_id, floor_id, map_version_id, x, y, yaw, set_by, set_at}
(계약 MapAlignment). 기존 행은 null (더하기만). fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'reloc_map_alignment'
down_revision = '0052'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('map_alignment', postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column('robots', 'map_alignment')
