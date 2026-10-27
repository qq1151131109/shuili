"""asset lifecycle, station ledger and asset documents

Revision ID: c3d4e5f6a7b8
Revises: b2c3d4e5f6a7
Create Date: 2026-10-28 01:00:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "c3d4e5f6a7b8"
down_revision = "b2c3d4e5f6a7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("stations") as batch:
        batch.add_column(sa.Column("address", sa.String(255), nullable=False, server_default=""))
        batch.add_column(sa.Column("established_on", sa.Date(), nullable=True))
        batch.add_column(sa.Column("datum", sa.String(64), nullable=False, server_default=""))
        batch.add_column(sa.Column("management_unit", sa.String(128), nullable=False, server_default=""))
        batch.add_column(sa.Column("observer", sa.String(64), nullable=False, server_default=""))
        batch.add_column(sa.Column("ledger_note", sa.Text(), nullable=False, server_default=""))
        batch.add_column(sa.Column("ledger_updated_at", sa.DateTime(), nullable=True))

    with op.batch_alter_table("assets") as batch:
        batch.add_column(sa.Column("monthly_fee", sa.Float(), nullable=True))
        batch.add_column(sa.Column("sim_number", sa.String(64), nullable=False, server_default=""))
        batch.add_column(sa.Column("fee_expires_on", sa.Date(), nullable=True))
        batch.add_column(sa.Column("doc_name", sa.String(128), nullable=False, server_default=""))
        batch.add_column(sa.Column("doc_url", sa.String(255), nullable=False, server_default=""))
        batch.add_column(sa.Column("manual_url", sa.String(255), nullable=False, server_default=""))

    op.create_table(
        "asset_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
        sa.Column("asset_id", sa.Integer(), sa.ForeignKey("assets.id"), nullable=False),
        sa.Column("event_type", sa.String(24), nullable=False),
        sa.Column("from_status", sa.String(16), nullable=False, server_default=""),
        sa.Column("to_status", sa.String(16), nullable=False, server_default=""),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("applicant", sa.String(64), nullable=False, server_default=""),
        sa.Column("approver", sa.String(64), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("approval_note", sa.Text(), nullable=False, server_default=""),
        sa.Column("applied_at", sa.DateTime(), nullable=False),
        sa.Column("approved_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_asset_events_site_id", "asset_events", ["site_id"])
    op.create_index("ix_asset_events_asset_id", "asset_events", ["asset_id"])
    op.create_index("ix_asset_events_event_type", "asset_events", ["event_type"])
    op.create_index("ix_asset_events_status", "asset_events", ["status"])
    op.create_index("ix_asset_events_created_at", "asset_events", ["created_at"])
    op.create_index("ix_asset_event_asset_created", "asset_events", ["asset_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_asset_event_asset_created", table_name="asset_events")
    op.drop_index("ix_asset_events_created_at", table_name="asset_events")
    op.drop_index("ix_asset_events_status", table_name="asset_events")
    op.drop_index("ix_asset_events_event_type", table_name="asset_events")
    op.drop_index("ix_asset_events_asset_id", table_name="asset_events")
    op.drop_index("ix_asset_events_site_id", table_name="asset_events")
    op.drop_table("asset_events")

    with op.batch_alter_table("assets") as batch:
        batch.drop_column("manual_url")
        batch.drop_column("doc_url")
        batch.drop_column("doc_name")
        batch.drop_column("fee_expires_on")
        batch.drop_column("sim_number")
        batch.drop_column("monthly_fee")

    with op.batch_alter_table("stations") as batch:
        batch.drop_column("ledger_updated_at")
        batch.drop_column("ledger_note")
        batch.drop_column("observer")
        batch.drop_column("management_unit")
        batch.drop_column("datum")
        batch.drop_column("established_on")
        batch.drop_column("address")
