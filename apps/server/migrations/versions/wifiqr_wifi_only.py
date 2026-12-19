"""Wi-Fi-only offers for an already registered robot + WIFI_TOOL_FAILED reason (wifiqr-1202 unit 2).

A wifi_only offer names its robot up front (robot_id) and is never claimable; no pairing, no token change.
"""
from alembic import op
import sqlalchemy as sa

revision = 'wifiqr_wifi_only'
down_revision = 'wifiqr_offer_wifi'
branch_labels = None
depends_on = None

OLD = ("wifi_reason IS NULL OR wifi_reason IN ('NETWORK_NOT_FOUND','AUTH_FAILED','TIMEOUT',"
       "'SERVER_UNREACHABLE','QR_EXPIRED','QR_REUSED','QR_INVALID')")
NEW = OLD[:-1] + ",'WIFI_TOOL_FAILED')"


def upgrade():
    op.add_column('pairing_offers', sa.Column('wifi_only', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.drop_constraint('pairing_offer_wifi_reason', 'pairing_offers')
    op.create_check_constraint('pairing_offer_wifi_reason', 'pairing_offers', NEW)
    op.create_check_constraint('pairing_offer_wifi_only_robot', 'pairing_offers',
                               'NOT wifi_only OR robot_id IS NOT NULL')


def downgrade():
    op.drop_constraint('pairing_offer_wifi_only_robot', 'pairing_offers')
    # Keep every row (review N10). A wifi_only offer must not turn into a claimable registration offer,
    # so it closes; WIFI_TOOL_FAILED has no older code, so only that reason is cleared.
    op.execute("UPDATE pairing_offers SET state = 'EXPIRED' WHERE wifi_only AND state IN ('WAITING','READ')")
    op.execute("UPDATE pairing_offers SET wifi_reason = NULL WHERE wifi_reason = 'WIFI_TOOL_FAILED'")
    op.drop_constraint('pairing_offer_wifi_reason', 'pairing_offers')
    op.create_check_constraint('pairing_offer_wifi_reason', 'pairing_offers', OLD)
    op.drop_column('pairing_offers', 'wifi_only')
