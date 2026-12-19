"""Keep generated rehearsal resources out of operational lists."""

from alembic import op
import sqlalchemy as sa


revision = 's30_history_scope'
down_revision = '0051'
branch_labels = None
depends_on = None

TABLES = ('missions', 'scenarios', 'schedule_slots')


def upgrade():
    for table in TABLES:
        op.add_column(table, sa.Column('sim_history', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.execute("""
        UPDATE schedule_slots AS slot SET sim_history = true
        FROM runs AS run
        WHERE slot.org_id = run.org_id AND slot.run_id = run.id
          AND run.simulation AND run.device_id = 'adce0482-a26d-5cf9-9611-fb5f65e1402c'
          AND slot.memo LIKE '모의 예행 · %'
    """)
    # The live Plant A preset has its own notes and is intentionally kept.
    op.execute("""
        UPDATE scenarios AS scenario SET sim_history = true
        FROM schedule_slots AS slot
        JOIN scenario_versions AS version ON version.org_id = slot.org_id
            AND version.scenario_id = slot.scenario_id AND version.number = slot.scenario_version
        WHERE scenario.org_id = slot.org_id AND scenario.id = slot.scenario_id AND slot.sim_history
            AND version.notes ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2} 모의 예행 · '
    """)
    op.execute("""
        UPDATE missions AS mission SET sim_history = true
        FROM scenarios AS scenario
        JOIN scenario_versions AS version ON version.org_id = scenario.org_id AND version.scenario_id = scenario.id
        CROSS JOIN LATERAL jsonb_array_elements(version.waypoints) AS waypoint
        WHERE scenario.sim_history AND mission.org_id = scenario.org_id
            AND mission.id::text = waypoint->>'mission_id'
    """)


def downgrade():
    for table in reversed(TABLES):
        op.drop_column(table, 'sim_history')
