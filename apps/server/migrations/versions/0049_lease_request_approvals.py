"""조종권 요청 결재 (팀장 2026-11-29 18:04 · A4). 운영자가 남의 로봇 조종권을 요청하면 총괄이 수락 · 거절하고,
그 결정이 approvals 에 kind LEASE_REQUEST 로 쌓인다 (결정된 행만 · PENDING 은 쓰지 않는다).

더하기만 한다: 기존 행을 바꾸지 않고 표를 다시 만들지 않는다.
- assignee_id: 요청 때의 그 로봇 담당자 (없으면 null). duration: 요청 기간 자리 (방향만 · 지금은 늘 null).
- approval_kind · approval_target_type 에 LEASE_REQUEST (target_type 'robot', target_id = 로봇 id) 를 더한다.
- approval_reject_reason: 조종권 거절은 사유 없이 누른다. LEASE_REQUEST 만 빼고 그대로.
fh_app 은 approvals 에 표 단위 INSERT 권한이 있다 (0010).

번호: 0048 은 A6 (0048_robot_charge_pose, feature/a6-voice-stt) 가 쓴다. 이 가지 (local/a4-leaseflow-1129) 의
머리는 0047 이라 revision 0049 · down_revision 0047 로 둔다. 0048 과 함께 합칠 때 down_revision 만 '0048' 로
한 줄 바꾼다 (머리 둘 방지).
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision = '0049'
down_revision = '0047'  # 합칠 때 A6 의 0048_robot_charge_pose 뒤면 '0048' 로 이 한 줄만 바꾼다
branch_labels = None
depends_on = None

OLD_KIND = "kind IN ('MAP_REVISION','MAP_ROLLBACK','SCENARIO_ASSIGNMENT')"
NEW_KIND = "kind IN ('MAP_REVISION','MAP_ROLLBACK','SCENARIO_ASSIGNMENT','LEASE_REQUEST')"
OLD_TARGET = ("(kind IN ('MAP_REVISION','MAP_ROLLBACK') AND target_type = 'map_version') OR "
              "(kind = 'SCENARIO_ASSIGNMENT' AND target_type = 'assignment' AND base_ref_id IS NULL)")
NEW_TARGET = OLD_TARGET + " OR (kind = 'LEASE_REQUEST' AND target_type = 'robot' AND base_ref_id IS NULL)"
OLD_REJECT = "status != 'REJECTED' OR (decision_comment IS NOT NULL AND decision_comment ~ '[^[:space:]]')"
NEW_REJECT = ("status != 'REJECTED' OR kind = 'LEASE_REQUEST' OR "
              "(decision_comment IS NOT NULL AND decision_comment ~ '[^[:space:]]')")


def upgrade():
    op.add_column('approvals', sa.Column('assignee_id', UUID(as_uuid=True), nullable=True))
    op.add_column('approvals', sa.Column('duration', sa.Text(), nullable=True))
    op.create_foreign_key('approval_assignee_fk', 'approvals', 'users',
                          ['org_id', 'assignee_id'], ['org_id', 'id'])
    for name, condition in (('approval_kind', NEW_KIND), ('approval_target_type', NEW_TARGET),
                            ('approval_reject_reason', NEW_REJECT)):
        op.drop_constraint(name, 'approvals', type_='check')
        op.create_check_constraint(name, 'approvals', condition)


def downgrade():
    op.execute("DO $$ BEGIN IF EXISTS (SELECT 1 FROM approvals WHERE kind='LEASE_REQUEST') THEN "
               "RAISE EXCEPTION 'lease request approval history requires backup before downgrade'; END IF; END $$")
    for name, condition in (('approval_kind', OLD_KIND), ('approval_target_type', OLD_TARGET),
                            ('approval_reject_reason', OLD_REJECT)):
        op.drop_constraint(name, 'approvals', type_='check')
        op.create_check_constraint(name, 'approvals', condition)
    op.drop_constraint('approval_assignee_fk', 'approvals', type_='foreignkey')
    op.drop_column('approvals', 'duration')
    op.drop_column('approvals', 'assignee_id')
