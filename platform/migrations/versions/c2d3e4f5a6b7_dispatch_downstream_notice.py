"""dispatch downstream notice

开闸前通知下游留痕：调度指令增加「需通知下游」标记，新增通知记录表。

Revision ID: c2d3e4f5a6b7
Revises: d7e8f9a0b1c2
Create Date: 2026-10-29 20:30:00.000000

"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "c2d3e4f5a6b7"
down_revision = "d7e8f9a0b1c2"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 开发库可能已由 create_all + 补列逻辑建过该列/表，这里保持幂等。
    inspector = sa.inspect(op.get_bind())
    order_columns = {column["name"] for column in inspector.get_columns("dispatch_orders")}
    if "downstream_notice_required" not in order_columns:
        with op.batch_alter_table("dispatch_orders") as batch:
            batch.add_column(
                sa.Column("downstream_notice_required", sa.Boolean(), nullable=False, server_default=sa.false())
            )
    if "dispatch_notices" in set(inspector.get_table_names()):
        return
    op.create_table(
        "dispatch_notices",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
        sa.Column("order_id", sa.Integer(), sa.ForeignKey("dispatch_orders.id"), nullable=False),
        sa.Column("target_id", sa.Integer(), sa.ForeignKey("dam_break_targets.id"), nullable=True),
        sa.Column("target_name", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("channel", sa.String(length=16), nullable=False, server_default="phone"),
        sa.Column("contact", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("notified_at", sa.DateTime(), nullable=False),
        sa.Column("notified_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("acknowledged", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("acknowledged_at", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_dispatch_notices_site_id", "dispatch_notices", ["site_id"])
    op.create_index("ix_dispatch_notices_order_id", "dispatch_notices", ["order_id"])
    op.create_index("ix_dispatch_notices_target_id", "dispatch_notices", ["target_id"])
    op.create_index("ix_dispatch_notice_order", "dispatch_notices", ["order_id", "notified_at"])


def downgrade() -> None:
    op.drop_index("ix_dispatch_notice_order", table_name="dispatch_notices")
    op.drop_index("ix_dispatch_notices_target_id", table_name="dispatch_notices")
    op.drop_index("ix_dispatch_notices_order_id", table_name="dispatch_notices")
    op.drop_index("ix_dispatch_notices_site_id", table_name="dispatch_notices")
    op.drop_table("dispatch_notices")
    with op.batch_alter_table("dispatch_orders") as batch:
        batch.drop_column("downstream_notice_required")
