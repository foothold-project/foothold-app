"""지도 탭 표시 칸 (u7_1, 11/28 22:37 지시). 모두 null 허용, 기존 행은 null.

sites: region (DOMESTIC · OVERSEAS · TEST) · scan_plan (1~64 자) · sort_order (0~100000).
map_versions: point_count · area_m2 · origin_kind (FIELD_SCAN · IMPORTED · TEST_TERRAIN) · label (1~32 자)
· captured_on. 판 내용 (그림 · 요소) 은 그대로 넣기만 하고, 이 표시 칸만 0035 의 모형 칸처럼 열 단위 UPDATE 권한을 준다.
fh_app 은 sites 에 이미 UPDATE 권한이 있다.

번호: 통합 사본의 0041 (robot_track_points) 다음 자리로 0042 를 쓴다. 이 가지 (88825c1f 기준) 에는 0041 이 없어
down_revision 은 0040 이다. 0041 이 있는 묶음에 합칠 때는 down_revision 을 '0041' 로 한 줄 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa

revision = '0042'
down_revision = '0040'
branch_labels = None
depends_on = None

VERSION_COLUMNS = 'point_count, area_m2, origin_kind, label, captured_on'


def upgrade():
    op.add_column('sites', sa.Column('region', sa.Text(), nullable=True))
    op.add_column('sites', sa.Column('scan_plan', sa.Text(), nullable=True))
    op.add_column('sites', sa.Column('sort_order', sa.Integer(), nullable=True))
    op.create_check_constraint('site_region', 'sites', "region IS NULL OR region IN ('DOMESTIC','OVERSEAS','TEST')")
    op.create_check_constraint('site_scan_plan', 'sites', 'scan_plan IS NULL OR char_length(scan_plan) BETWEEN 1 AND 64')
    op.create_check_constraint('site_sort_order', 'sites', 'sort_order IS NULL OR sort_order BETWEEN 0 AND 100000')
    op.add_column('map_versions', sa.Column('point_count', sa.BigInteger(), nullable=True))
    op.add_column('map_versions', sa.Column('area_m2', sa.Float(), nullable=True))
    op.add_column('map_versions', sa.Column('origin_kind', sa.Text(), nullable=True))
    op.add_column('map_versions', sa.Column('label', sa.Text(), nullable=True))
    op.add_column('map_versions', sa.Column('captured_on', sa.Date(), nullable=True))
    op.create_check_constraint('map_version_point_count', 'map_versions', 'point_count IS NULL OR point_count BETWEEN 0 AND 1000000000000')
    op.create_check_constraint('map_version_area', 'map_versions', 'area_m2 IS NULL OR (area_m2 > 0 AND area_m2 <= 100000000)')
    op.create_check_constraint('map_version_origin_kind', 'map_versions',
                               "origin_kind IS NULL OR origin_kind IN ('FIELD_SCAN','IMPORTED','TEST_TERRAIN')")
    op.create_check_constraint('map_version_label', 'map_versions', 'label IS NULL OR char_length(label) BETWEEN 1 AND 32')
    op.execute(f'GRANT UPDATE ({VERSION_COLUMNS}) ON map_versions TO fh_app')


def downgrade():
    op.execute(f'REVOKE UPDATE ({VERSION_COLUMNS}) ON map_versions FROM fh_app')
    for name in ('map_version_label', 'map_version_origin_kind', 'map_version_area', 'map_version_point_count'):
        op.drop_constraint(name, 'map_versions', type_='check')
    for column in ('captured_on', 'label', 'origin_kind', 'area_m2', 'point_count'):
        op.drop_column('map_versions', column)
    for name in ('site_sort_order', 'site_scan_plan', 'site_region'):
        op.drop_constraint(name, 'sites', type_='check')
    for column in ('sort_order', 'scan_plan', 'region'):
        op.drop_column('sites', column)
