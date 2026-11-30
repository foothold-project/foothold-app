"""로봇 스피커 주기 알림 (팀장 11/30 22:40 · 로봇 설정).

robots.voice_periodic_enabled (기본 true) · voice_periodic_min (기본 60, 5 ~ 720) · voice_quiet_hours
('HH:MM-HH:MM' 로봇 쪽 지역 시각, 자정을 넘을 수 있음, 시작 <> 끝, null = 없음). 기존 행은 기본값 (더하기만).
에이전트에는 t='voice.settings' 로 간다 (계약 AgentVoiceSettings). fh_app 은 robots 에 이미 표 단위 UPDATE 권한이 있다 (0001).

번호: bundle-2230 위로 옮기며 0049 가 겹쳐 0053 · down 0052 로 바꿨다 (reviewer 11/30 23:11). 다시 겹치면 이 파일의
revision 만 다음 번호로, down_revision 을 그 앞 머리로 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa

revision = '0053'
down_revision = '0052'
branch_labels = None
depends_on = None

QUIET = ("voice_quiet_hours IS NULL OR (voice_quiet_hours ~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$' "
         "AND substr(voice_quiet_hours, 1, 5) <> substr(voice_quiet_hours, 7, 5))")


def upgrade():
    op.add_column('robots', sa.Column('voice_periodic_enabled', sa.Boolean(), nullable=False, server_default=sa.text('true')))
    op.add_column('robots', sa.Column('voice_periodic_min', sa.Integer(), nullable=False, server_default=sa.text('60')))
    op.add_column('robots', sa.Column('voice_quiet_hours', sa.Text(), nullable=True))
    op.create_check_constraint('robot_voice_periodic_min', 'robots', 'voice_periodic_min BETWEEN 5 AND 720')
    op.create_check_constraint('robot_voice_quiet_hours', 'robots', QUIET)


def downgrade():
    op.drop_constraint('robot_voice_quiet_hours', 'robots', type_='check')
    op.drop_constraint('robot_voice_periodic_min', 'robots', type_='check')
    op.drop_column('robots', 'voice_quiet_hours')
    op.drop_column('robots', 'voice_periodic_min')
    op.drop_column('robots', 'voice_periodic_enabled')
