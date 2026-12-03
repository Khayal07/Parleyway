"""trips.arrival_time / departure_time — optional local flight times (HH:MM)

Revision ID: 0007
Revises: 0006
Create Date: 2026-12-03

"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Nullable: trips made before this revision simply have no times
    op.add_column("trips", sa.Column("arrival_time", sa.String(5), nullable=True))
    op.add_column("trips", sa.Column("departure_time", sa.String(5), nullable=True))


def downgrade() -> None:
    op.drop_column("trips", "departure_time")
    op.drop_column("trips", "arrival_time")
