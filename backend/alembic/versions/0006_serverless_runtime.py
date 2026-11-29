"""Serverless runtime: trips.started_at and a shared rate-limit table

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-29

"""
import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("trips", sa.Column("started_at", sa.DateTime(timezone=True), nullable=True))
    op.create_index("ix_trips_created_at", "trips", ["created_at"])
    op.create_table(
        "rate_hits",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("bucket", sa.String(20), nullable=False),
        sa.Column("key", sa.String(100), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_rate_hits_lookup", "rate_hits", ["bucket", "key", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_rate_hits_lookup", table_name="rate_hits")
    op.drop_table("rate_hits")
    op.drop_index("ix_trips_created_at", table_name="trips")
    op.drop_column("trips", "started_at")
