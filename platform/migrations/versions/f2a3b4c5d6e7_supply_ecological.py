"""supply plans, release records and ecological flow setting

Revision ID: f2a3b4c5d6e7
Revises: e1f2a3b4c5d6
Create Date: 2026-10-29 01:10:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "f2a3b4c5d6e7"
down_revision = "e1f2a3b4c5d6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "supply_plans",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("plan_year", sa.Integer(), nullable=False, server_default="2026"),
        sa.Column("category", sa.String(length=16), nullable=False, server_default="irrigation"),
        sa.Column("planned_volume_wan_m3", sa.Float(), nullable=False, server_default="0"),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id", "plan_year", "category", name="uq_supply_plan_site_year_category"),
    )
    op.create_index("ix_supply_plans_site_id", "supply_plans", ["site_id"])
    op.create_index("ix_supply_plan_site_year", "supply_plans", ["site_id", "plan_year"])

    op.create_table(
        "release_records",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("released_at", sa.DateTime(), nullable=False),
        sa.Column("purpose", sa.String(length=16), nullable=False, server_default="irrigation"),
        sa.Column("target", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("volume_wan_m3", sa.Float(), nullable=False, server_default="0"),
        sa.Column("duration_hours", sa.Float(), nullable=True),
        sa.Column("gate_opening_pct", sa.Float(), nullable=True),
        sa.Column("measured", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("measure_method", sa.String(length=16), nullable=False, server_default="estimate"),
        sa.Column("evidence_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("evidence_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("recorded_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_release_records_site_id", "release_records", ["site_id"])
    op.create_index("ix_release_records_released_at", "release_records", ["released_at"])
    op.create_index("ix_release_records_purpose", "release_records", ["purpose"])
    op.create_index("ix_release_site_time", "release_records", ["site_id", "released_at"])

    op.create_table(
        "ecological_flow_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("min_flow_m3s", sa.Float(), nullable=False, server_default="0"),
        sa.Column("approval_no", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("approved_on", sa.Date(), nullable=True),
        sa.Column("file_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("file_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id"),
    )
    op.create_index("ix_ecological_flow_settings_site_id", "ecological_flow_settings", ["site_id"])


def downgrade() -> None:
    op.drop_index("ix_ecological_flow_settings_site_id", table_name="ecological_flow_settings")
    op.drop_table("ecological_flow_settings")
    op.drop_index("ix_release_site_time", table_name="release_records")
    op.drop_index("ix_release_records_purpose", table_name="release_records")
    op.drop_index("ix_release_records_released_at", table_name="release_records")
    op.drop_index("ix_release_records_site_id", table_name="release_records")
    op.drop_table("release_records")
    op.drop_index("ix_supply_plan_site_year", table_name="supply_plans")
    op.drop_index("ix_supply_plans_site_id", table_name="supply_plans")
    op.drop_table("supply_plans")
