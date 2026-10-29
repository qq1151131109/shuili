"""maintenance plans and periodic work orders

周期养护计划：割草、清淤、闸门保养、汛前试运行等按规程重复的工作，
到期自动生成养护工单（同一计划同一周期只生成一次）。

Revision ID: d3e4f5a6b7c8
Revises: c2d3e4f5a6b7
Create Date: 2026-10-29 20:40:00.000000

"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "d3e4f5a6b7c8"
down_revision = "c2d3e4f5a6b7"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 开发库可能已由 create_all + 补列逻辑建过，这里保持幂等。
    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if "maintenance_plans" not in tables:
        op.create_table(
            "maintenance_plans",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
            sa.Column("title", sa.String(length=128), nullable=False),
            sa.Column("category", sa.String(length=32), nullable=False, server_default="other"),
            sa.Column("cycle", sa.String(length=16), nullable=False, server_default="monthly"),
            sa.Column("standard", sa.Text(), nullable=False, server_default=""),
            sa.Column("assignee", sa.String(length=64), nullable=False, server_default=""),
            sa.Column("next_due_at", sa.DateTime(), nullable=False),
            sa.Column("last_generated_at", sa.DateTime(), nullable=True),
            sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
            sa.Column("note", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
        op.create_index("ix_maintenance_plans_site_id", "maintenance_plans", ["site_id"])
        op.create_index("ix_maintenance_plans_category", "maintenance_plans", ["category"])
        op.create_index("ix_maintenance_plans_next_due_at", "maintenance_plans", ["next_due_at"])
        op.create_index("ix_maintenance_plan_site_due", "maintenance_plans", ["site_id", "next_due_at"])

    order_columns = {column["name"] for column in inspector.get_columns("maintenance_orders")}
    missing = [name for name in ("plan_id", "period_key") if name not in order_columns]
    if missing:
        with op.batch_alter_table("maintenance_orders") as batch:
            if "plan_id" in missing:
                batch.add_column(
                    sa.Column(
                        "plan_id",
                        sa.Integer(),
                        # SQLite 批量改表要求外键命名，否则报 "Constraint must have a name"
                        sa.ForeignKey("maintenance_plans.id", name="fk_maintenance_orders_plan_id"),
                        nullable=True,
                    )
                )
            if "period_key" in missing:
                batch.add_column(
                    sa.Column("period_key", sa.String(length=32), nullable=False, server_default="")
                )
        op.create_index("ix_maintenance_orders_plan_id", "maintenance_orders", ["plan_id"])
        op.create_index(
            "uq_maintenance_order_plan_period",
            "maintenance_orders",
            ["plan_id", "period_key"],
            unique=True,
        )


def downgrade() -> None:
    op.drop_index("uq_maintenance_order_plan_period", table_name="maintenance_orders")
    op.drop_index("ix_maintenance_orders_plan_id", table_name="maintenance_orders")
    with op.batch_alter_table("maintenance_orders") as batch:
        batch.drop_column("period_key")
        batch.drop_column("plan_id")
    op.drop_index("ix_maintenance_plan_site_due", table_name="maintenance_plans")
    op.drop_index("ix_maintenance_plans_next_due_at", table_name="maintenance_plans")
    op.drop_index("ix_maintenance_plans_category", table_name="maintenance_plans")
    op.drop_index("ix_maintenance_plans_site_id", table_name="maintenance_plans")
    op.drop_table("maintenance_plans")
