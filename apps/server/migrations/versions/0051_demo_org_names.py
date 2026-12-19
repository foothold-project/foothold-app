"""Rename the recognized local demo organization and its existing profiles."""

from alembic import op
import sqlalchemy as sa

revision = '0051'
down_revision = 'a12_web_push'
branch_labels = None
depends_on = None

OLD_COMPANY = '로컬 개발 조직'
NEW_COMPANY = '한결현장운영'
PROFILES = (
    ('ORG_ADMIN', '나', '정하윤'),
    ('ORG_ADMIN', '로컬 총괄', '정하윤 · 시험'),
    ('OPERATOR', '운영자 A', '김도윤'),
    ('OPERATOR', '운영자 B', '이서연'),
    ('OPERATOR', '운영자 C', '박지훈'),
    ('OPERATOR', '운영자 D', '최유진'),
    ('OPERATOR', '운영자 E', '한민재'),
    ('OPERATOR', '로컬 운영자', '김도윤 · 시험'),
    ('OPERATOR', '로컬 운영자 2', '이서연 · 시험'),
    ('OPERATOR', '로컬 운영자 3', '박지훈 · 시험'),
    ('OPERATOR', '로컬 운영자 4', '최유진 · 시험'),
)


def rename(source_company, target_company, before, after):
    # Require both demo administrator aliases. An unrelated tenant may
    # independently use the generic local organization name.
    params = dict(source=source_company, target=target_company,
                  primary=PROFILES[0][before], alternate=PROFILES[1][before])
    rows = []
    for index, profile in enumerate(PROFILES):
        rows.append(f'(:role{index}, :old{index}, :new{index})')
        params.update({f'role{index}': profile[0], f'old{index}': profile[before],
                       f'new{index}': profile[after]})
    values = ', '.join(rows)
    op.execute(sa.text(f"""
        WITH demo_org AS (
            UPDATE organizations AS o SET name = :target
            WHERE o.name = :source
              AND (SELECT count(*) FROM users AS u
                   WHERE u.org_id = o.id AND u.role = 'ORG_ADMIN'
                     AND u.archived_at IS NULL AND u.display_name = :primary) = 1
              AND (SELECT count(*) FROM users AS u
                   WHERE u.org_id = o.id AND u.role = 'ORG_ADMIN'
                     AND u.archived_at IS NULL AND u.display_name = :alternate) = 1
            RETURNING id
        )
        UPDATE users AS u SET display_name = profile.new_name
        FROM demo_org AS o, (VALUES {values}) AS profile(role, old_name, new_name)
        WHERE u.org_id = o.id AND u.archived_at IS NULL
          AND u.role = profile.role AND u.display_name = profile.old_name
    """).bindparams(**params))


def upgrade():
    rename(OLD_COMPANY, NEW_COMPANY, 1, 2)


def downgrade():
    rename(NEW_COMPANY, OLD_COMPANY, 2, 1)
