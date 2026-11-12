"""派生量小时快照表

Revision ID: c2d3e4f5a6b7
Revises: b7c8d9e0f1a2
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "d8e9f0a1b2c3"
down_revision = "b7c8d9e0f1a2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "derived_snapshots" in set(inspector.get_table_names()):
        return
    op.create_table(
        "derived_snapshots",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
        sa.Column("ts", sa.DateTime(), nullable=False),
        sa.Column("level", sa.Float(), nullable=True),
        sa.Column("storage_wan_m3", sa.Float(), nullable=True),
        sa.Column("total_capacity_wan_m3", sa.Float(), nullable=True),
        sa.Column("storage_ratio", sa.Float(), nullable=True),
        sa.Column("flood_limit_margin_m", sa.Float(), nullable=True),
        sa.Column("remaining_storage_wan_m3", sa.Float(), nullable=True),
        sa.Column("rain_capacity_mm", sa.Float(), nullable=True),
        sa.Column("rain_capacity_pa_mm", sa.Float(), nullable=True),
        sa.Column("reference_levels", sa.JSON(), nullable=True),
        sa.Column("capacity_layers", sa.JSON(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("site_id", "ts", name="uq_derived_snapshot_site_ts"),
    )
    op.create_index("ix_derived_snapshots_site_id", "derived_snapshots", ["site_id"])
    op.create_index("ix_derived_snapshots_ts", "derived_snapshots", ["ts"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "derived_snapshots" not in set(inspector.get_table_names()):
        return
    op.drop_index("ix_derived_snapshots_ts", table_name="derived_snapshots")
    op.drop_index("ix_derived_snapshots_site_id", table_name="derived_snapshots")
    op.drop_table("derived_snapshots")
