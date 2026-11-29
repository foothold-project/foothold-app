"""Recipient-bound Web Push subscriptions and durable delivery queue."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

revision = 'a12_web_push'
down_revision = '0050'  # bundle5g: A4 0050_lease_log_period 뒤로 (머리 하나)
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('push_subscriptions',
        sa.Column('id', UUID(), primary_key=True),
        sa.Column('org_id', UUID(), nullable=False),
        sa.Column('user_id', UUID(), nullable=False),
        sa.Column('session_id', UUID(), nullable=False),
        sa.Column('endpoint', sa.Text(), nullable=False, unique=True),
        sa.Column('keys', JSONB(), nullable=False),
        sa.ForeignKeyConstraint(['org_id', 'user_id'], ['users.org_id', 'users.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['session_id'], ['sessions.id'], ondelete='CASCADE'))
    op.create_index('push_subscriptions_owner', 'push_subscriptions', ['org_id', 'user_id'])
    op.create_table('push_deliveries',
        sa.Column('org_id', UUID(), nullable=False),
        sa.Column('subscription_id', UUID(), primary_key=True),
        sa.Column('notification_id', sa.BigInteger(), primary_key=True),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('next_attempt_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['subscription_id'], ['push_subscriptions.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['notification_id'], ['notifications.id'], ondelete='CASCADE'))
    op.create_index('push_deliveries_due', 'push_deliveries', ['org_id', 'next_attempt_at'])
    op.execute('GRANT SELECT, INSERT, DELETE ON push_subscriptions, push_deliveries TO fh_app')
    op.execute('GRANT UPDATE (keys, session_id) ON push_subscriptions TO fh_app')
    op.execute('GRANT UPDATE (next_attempt_at) ON push_deliveries TO fh_app')


def downgrade():
    op.drop_table('push_deliveries')
    op.drop_table('push_subscriptions')
