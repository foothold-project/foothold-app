"""병합: 근무조 칸 표지 (slot_duty_1203) 와 임시 예행 로봇 열 (sim_rehearsal_1203) 은 둘 다 shift_crew_1203 위.

운영 합본 integration/server-1203k 에 예행 가지를 얹으면 head 가 둘이라 `alembic upgrade head` 가 멈춘다 (Codex 12/03 21:00 반려 5).
스키마 변경 없음. 되돌리기 = 두 head 로 돌아감.
"""
revision = 'merge_duty_rehearsal_1203'
down_revision = ('slot_duty_1203', 'sim_rehearsal_1203')
branch_labels = None
depends_on = None


def upgrade():
    pass


def downgrade():
    pass
