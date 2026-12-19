"""예행 · 실제 임무 보고서 (팀장 12/02 19:16 승인 시안 r1 · r2 · r3).

본문은 웹이 만든 fh.mission-report/1 JSON 그대로 둔다. 지우기 · 고치기 없음.
revision 이름을 번호로 짓지 않은 것: backup/1201 가지들에 0039 ~ 0048 이 따로 있어
번호가 겹치지 않게 했다. 합칠 때 그 줄의 머리 뒤로 down_revision 을 다시 잇는다.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = 'mission_reports_1202'
down_revision = 'shift_group_robot'  # 12/02 server-1900 합칠 때 이 묶음 머리 뒤로 이음 (원래 0038)
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('mission_reports',
        sa.Column('org_id', UUID(), nullable=False),
        sa.Column('id', sa.Text(), nullable=False),
        sa.Column('kind', sa.Text(), nullable=False),
        sa.Column('day', sa.Date(), nullable=False),
        sa.Column('floor_id', UUID(), nullable=True),
        sa.Column('run_id', UUID(), nullable=True),
        sa.Column('made_by', UUID(), nullable=False),
        sa.Column('made_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('body', JSONB(), nullable=False),
        sa.PrimaryKeyConstraint('org_id', 'id'),
        sa.ForeignKeyConstraint(['org_id'], ['organizations.id']),
        sa.ForeignKeyConstraint(['org_id', 'made_by'], ['users.org_id', 'users.id']),
        sa.CheckConstraint("kind IN ('REHEARSAL','ACTUAL')", name='mission_report_kind'))
    op.create_index('mission_reports_day', 'mission_reports', ['org_id', 'day'])
    op.create_index('mission_reports_run', 'mission_reports', ['org_id', 'run_id'])
    op.execute('GRANT SELECT, INSERT ON mission_reports TO fh_app')
    op.execute('GRANT SELECT ON mission_reports TO fh_readonly')


def downgrade():
    op.drop_table('mission_reports')
