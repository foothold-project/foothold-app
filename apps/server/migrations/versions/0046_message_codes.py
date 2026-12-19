"""서버 사건 · 알림 글에 고정 코드와 값 (S8, 11/29).

events.message_code · message_params, notifications.title_code · message_code · message_params.
모두 null 허용이고 더하기만 한다. 옛 행은 null 이며 화면은 그때 message · title · body 글을 그대로 쓴다.
fh_app 의 events · notifications 권한은 표 단위 SELECT, INSERT 라 새 칸에도 그대로 걸린다 (0001 · 0008).
events 의 UPDATE 금지도 그대로다: 값은 INSERT 때 한 번 쓴다.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

revision = '0046'
down_revision = '0045'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('events', sa.Column('message_code', sa.Text(), nullable=True))
    op.add_column('events', sa.Column('message_params', JSONB(), nullable=True))
    op.add_column('notifications', sa.Column('title_code', sa.Text(), nullable=True))
    op.add_column('notifications', sa.Column('message_code', sa.Text(), nullable=True))
    op.add_column('notifications', sa.Column('message_params', JSONB(), nullable=True))


def downgrade():
    op.drop_column('notifications', 'message_params')
    op.drop_column('notifications', 'message_code')
    op.drop_column('notifications', 'title_code')
    op.drop_column('events', 'message_params')
    op.drop_column('events', 'message_code')
