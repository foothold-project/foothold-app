"""근무조 순찰 칸 표지 schedule_slots.duty (12/03 재검토 1 · 조정 승인).

서버가 근무조 편성 길 (POST /schedule/duty-slots · 대신 맡기) 로 만든 칸만 참이다. 사용자 요청 모양에는 이 필드가
없다. 이 칸의 실행만 운영자 확인 무응답을 「확인 없음」 으로 넘긴다. 기존 칸은 모두 false 로 시작한다 (메모로 짐작하지
않는다): 8830 의 남은 근무조 칸은 duty_fill 을 새 길로 다시 채운다. 되돌리기 = downgrade (칼럼 삭제).
"""
from alembic import op
import sqlalchemy as sa

revision = 'slot_duty_1203'
down_revision = 'shift_crew_1203'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('schedule_slots', sa.Column('duty', sa.Boolean(), nullable=False, server_default=sa.text('false')))


def downgrade():
    op.drop_column('schedule_slots', 'duty')
