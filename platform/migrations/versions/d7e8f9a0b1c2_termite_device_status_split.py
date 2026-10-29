"""split termite point status into device_status and hazard_level

Revision ID: d7e8f9a0b1c2
Revises: c6d7e8f9a0b1
Create Date: 2026-10-29 18:40:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "d7e8f9a0b1c2"
down_revision = "c6d7e8f9a0b1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "termite_points",
        sa.Column("device_status", sa.String(length=16), nullable=False, server_default="normal"),
    )
    # 旧 status 里的 offline/damaged 是装置状态；attention 是危害状态，已经在 hazard_level 里
    op.execute("UPDATE termite_points SET device_status = status WHERE status IN ('offline', 'damaged')")
    op.drop_index("ix_termite_points_status", table_name="termite_points")
    with op.batch_alter_table("termite_points") as batch:
        batch.drop_column("status")
    op.create_index("ix_termite_points_device_status", "termite_points", ["device_status"])


def downgrade() -> None:
    op.add_column(
        "termite_points",
        sa.Column("status", sa.String(length=16), nullable=False, server_default="normal"),
    )
    op.execute("UPDATE termite_points SET status = device_status")
    op.execute(
        "UPDATE termite_points SET status = 'attention' "
        "WHERE device_status = 'normal' AND hazard_level <> 'none'"
    )
    op.drop_index("ix_termite_points_device_status", table_name="termite_points")
    with op.batch_alter_table("termite_points") as batch:
        batch.drop_column("device_status")
    op.create_index("ix_termite_points_status", "termite_points", ["status"])
