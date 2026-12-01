"""Field Wi-Fi progress on a pairing offer (wifiqr-1202).

Only a stage and a reason code; never an SSID or a password.
"""
from alembic import op
import sqlalchemy as sa

revision = 'wifiqr_offer_wifi'
down_revision = 'reloc_map_alignment'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('pairing_offers', sa.Column('wifi_stage', sa.Text(), nullable=True))
    op.add_column('pairing_offers', sa.Column('wifi_reason', sa.Text(), nullable=True))
    op.create_check_constraint('pairing_offer_wifi_stage', 'pairing_offers',
        "wifi_stage IS NULL OR wifi_stage IN ('SWITCHING','JOINED','RETURNED')")
    op.create_check_constraint('pairing_offer_wifi_reason', 'pairing_offers',
        "wifi_reason IS NULL OR wifi_reason IN ('NETWORK_NOT_FOUND','AUTH_FAILED','TIMEOUT',"
        "'SERVER_UNREACHABLE','QR_EXPIRED','QR_REUSED','QR_INVALID')")


def downgrade():
    op.drop_constraint('pairing_offer_wifi_reason', 'pairing_offers')
    op.drop_constraint('pairing_offer_wifi_stage', 'pairing_offers')
    op.drop_column('pairing_offers', 'wifi_reason')
    op.drop_column('pairing_offers', 'wifi_stage')
