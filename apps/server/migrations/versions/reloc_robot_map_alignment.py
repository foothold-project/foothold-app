"""로봇 지도 위치 맞추기 (재위치 추정 1 단계 · 11/30 lead 「로봇 위치를 등록 지도에 맞추는 재위치 추정」).

robots.map_alignment: null 허용 JSONB {alignment_id, floor_id, map_version_id, x, y, yaw, set_by, set_at}
(계약 MapAlignment). 기존 행은 null (더하기만). fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

번호: 이 가지 (local/reloc-1130) 의 머리는 0048 이다. 8830 계보 (45295c76) 는 0052 · a12 · s30 이 더 있어 머리가
0052 다. 그 계보에 옮길 때 down_revision 만 그 머리 ('0052') 로 바꾼다 (머리 둘 방지). revision 이름은 번호가 아니라 겹치지 않는다.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'reloc_map_alignment'
down_revision = '0048'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('map_alignment', postgresql.JSONB(), nullable=True))


def downgrade():
    op.drop_column('robots', 'map_alignment')
