"""Keep record-only simulation robots outside the live fleet."""

from alembic import op
import sqlalchemy as sa


revision = 's30_history_robots'
down_revision = 's30_history_scope'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('robots', sa.Column('history_only', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_check_constraint('robot_history_only', 'robots',
        "NOT history_only OR (simulation AND NOT demo AND archived_at IS NOT NULL AND serial IS NULL AND sim_state = 'IDLE')")
    op.create_index('robots_history_org_name', 'robots', ['org_id', 'name'], unique=True,
                    postgresql_where=sa.text('history_only'))


def downgrade():
    op.drop_index('robots_history_org_name', table_name='robots')
    op.drop_constraint('robot_history_only', 'robots', type_='check')
    op.drop_column('robots', 'history_only')
