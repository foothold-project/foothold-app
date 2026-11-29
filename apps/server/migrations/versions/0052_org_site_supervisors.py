"""Keep account identifiers while assigning three scoped site supervisors."""

from alembic import op
import sqlalchemy as sa

from apps.server.fh_server.org_roster_0052 import DIRECTOR, OPERATORS, REHEARSAL, SUPERVISORS, WORLD_SITE

revision = '0052'
down_revision = 's30_history_robots'
branch_labels = None
depends_on = None

PROFILES = (
    ('정하윤', DIRECTOR, None), ('정하윤 · 시험', DIRECTOR + ' · 시험', None),
    *zip(('김도윤', '이서연', '박지훈', '최유진', '한민재'), OPERATORS, (None,) * 5),
    ('김도윤 · 시험', SUPERVISORS['factory'], 'factory'),
    ('이서연 · 시험', SUPERVISORS['tunnel'], 'tunnel'),
    ('박지훈 · 시험', SUPERVISORS['overseas'], 'overseas'),
    ('최유진 · 시험', OPERATORS[5], None),
)

LEGACY_OWNERS = {
    '정하윤': ('K-02', 'K-08'),
    '김도윤': ('K-03', '공장 지붕 3', '공장 지붕 4', '공정동 2층 1', '공정동 2층 3',
            '공장 지붕 2', '해외 지상 3', '해외 배관층 2'),
    '이서연': ('K-04', '공동구 A 2', '공동구 B 1'),
    '박지훈': ('K-05', 'K-06', '마당 교대 4', '공정동 2층 4', '공정동 2층 2',
            '공장 지붕 1', '공동구 A 3', '공동구 B 2', '공동구 B 3'),
    '최유진': ('K-07', '해외 지상 1', '해외 지상 2', '해외 배관층 1'),
    '한민재': ('경기장 2',),
}


def rename_profiles(reverse=False):
    changes = [(new, old, None) if reverse else (old, new, site) for old, new, site in PROFILES]
    params = {'anchor': DIRECTOR if reverse else '정하윤'}
    rows = []
    for i, (old, new, site) in enumerate(changes):
        rows.append(f'(:old{i}, :new{i}, CAST(:site{i} AS text), :role{i})')
        params.update({f'old{i}': old, f'new{i}': new, f'site{i}': site,
                       f'role{i}': 'ORG_ADMIN' if i < 2 else 'OPERATOR'})
    op.execute(sa.text(f"""
        UPDATE users AS u SET display_name = p.new_name, lease_site = p.site
        FROM organizations AS o, (VALUES {', '.join(rows)}) AS p(old_name, new_name, site, role)
        WHERE o.id = u.org_id AND o.name = '한결현장운영' AND u.archived_at IS NULL
          AND u.display_name = p.old_name AND u.role = p.role
          AND EXISTS (SELECT 1 FROM users AS chief WHERE chief.org_id = o.id
              AND chief.role = 'ORG_ADMIN' AND chief.archived_at IS NULL AND chief.display_name = :anchor)
    """).bindparams(**params))


def assign_rehearsal(reverse=False):
    new_name = {old: new for old, new, _ in PROFILES}
    legacy = {robot: new_name[owner] for owner, robots in LEGACY_OWNERS.items() for robot in robots}
    for world, robots in REHEARSAL.items():
        for name, operator in robots:
            old, new = legacy[name], f'운영자 {operator}'
            if reverse:
                old, new = new, old
            op.execute(sa.text("""
                UPDATE robots AS r SET owner_user_id = target.id, lease_site = :site
                FROM organizations AS o, users AS current_owner, users AS target
                WHERE o.id = r.org_id AND o.name = '한결현장운영' AND r.name = :robot
                  AND r.simulation AND (r.archived_at IS NULL OR r.history_only)
                  AND current_owner.org_id = o.id AND current_owner.id = r.owner_user_id
                  AND current_owner.display_name IN (:old, :new)
                  AND target.org_id = o.id AND target.display_name = :new
                  AND target.archived_at IS NULL AND NOT target.locked
                  AND (SELECT count(*) FROM users AS u WHERE u.org_id = o.id
                      AND u.display_name = :new AND u.archived_at IS NULL AND NOT u.locked) = 1
            """).bindparams(robot=name, old=old, new=new, site=None if reverse else WORLD_SITE.get(world)))


def upgrade():
    for table in ('users', 'robots'):
        op.add_column(table, sa.Column('lease_site', sa.Text(), nullable=True))
        op.create_check_constraint(f'{table}_lease_site', table,
            "lease_site IN ('factory','tunnel','overseas')")
    rename_profiles()
    assign_rehearsal()


def downgrade():
    assign_rehearsal(reverse=True)
    rename_profiles(reverse=True)
    for table in ('robots', 'users'):
        op.drop_constraint(f'{table}_lease_site', table, type_='check')
        op.drop_column(table, 'lease_site')
