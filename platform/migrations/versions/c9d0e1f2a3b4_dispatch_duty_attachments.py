"""dispatch plans and orders, duty shifts, callouts, archive attachments

Revision ID: c9d0e1f2a3b4
Revises: b2c3d4e5f6a8
Create Date: 2026-10-29 00:20:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "c9d0e1f2a3b4"
down_revision = "b2c3d4e5f6a8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "dispatch_plans",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("plan_year", sa.Integer(), nullable=False, server_default="2026"),
        sa.Column("plan_type", sa.String(length=16), nullable=False, server_default="annual"),
        sa.Column("title", sa.String(length=200), nullable=False, server_default=""),
        sa.Column("flood_limit_level", sa.Float(), nullable=True),
        sa.Column("normal_level", sa.Float(), nullable=True),
        sa.Column("dead_level", sa.Float(), nullable=True),
        sa.Column("crest_level", sa.Float(), nullable=True),
        sa.Column("max_discharge", sa.Float(), nullable=True),
        sa.Column("approved_by", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("approved_on", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="draft"),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("file_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_dispatch_plans_site_id", "dispatch_plans", ["site_id"])
    op.create_index("ix_dispatch_plans_status", "dispatch_plans", ["status"])
    op.create_index("ix_dispatch_plan_site_year", "dispatch_plans", ["site_id", "plan_year"])

    op.create_table(
        "dispatch_orders",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("order_no", sa.String(length=32), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False, server_default=""),
        sa.Column("instruction", sa.Text(), nullable=False, server_default=""),
        sa.Column("basis", sa.Text(), nullable=False, server_default=""),
        sa.Column("target_level", sa.Float(), nullable=True),
        sa.Column("target_opening_pct", sa.Float(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="draft"),
        sa.Column("drafted_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("issued_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("issued_at", sa.DateTime(), nullable=True),
        sa.Column("acknowledged_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("acknowledged_at", sa.DateTime(), nullable=True),
        sa.Column("closed_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("feedback", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_dispatch_orders_site_id", "dispatch_orders", ["site_id"])
    op.create_index("ix_dispatch_orders_order_no", "dispatch_orders", ["order_no"])
    op.create_index("ix_dispatch_orders_status", "dispatch_orders", ["status"])
    op.create_index("ix_dispatch_order_site_issued", "dispatch_orders", ["site_id", "issued_at"])

    op.add_column("gate_operations", sa.Column("dispatch_order_id", sa.Integer(), nullable=True))
    op.create_index("ix_gate_operations_dispatch_order_id", "gate_operations", ["dispatch_order_id"])

    op.create_table(
        "duty_shifts",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("shift_date", sa.Date(), nullable=False),
        sa.Column("shift_type", sa.String(length=16), nullable=False, server_default="day"),
        sa.Column("leader", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("leader_phone", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("members", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="planned"),
        sa.Column("handover_note", sa.Text(), nullable=False, server_default=""),
        sa.Column("incoming_note", sa.Text(), nullable=False, server_default=""),
        sa.Column("started_at", sa.DateTime(), nullable=True),
        sa.Column("ended_at", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_duty_shifts_site_id", "duty_shifts", ["site_id"])
    op.create_index("ix_duty_shifts_shift_date", "duty_shifts", ["shift_date"])
    op.create_index("ix_duty_shifts_status", "duty_shifts", ["status"])
    op.create_index("ix_duty_shift_site_date", "duty_shifts", ["site_id", "shift_date"])

    op.create_table(
        "callout_records",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("alarm_id", sa.Integer(), nullable=True),
        sa.Column("person_name", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("person_role", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("phone", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("channel", sa.String(length=16), nullable=False, server_default="phone"),
        sa.Column("notified_at", sa.DateTime(), nullable=False),
        sa.Column("answered", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("answered_at", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("recorded_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["alarm_id"], ["alarms.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_callout_records_site_id", "callout_records", ["site_id"])
    op.create_index("ix_callout_records_alarm_id", "callout_records", ["alarm_id"])
    op.create_index("ix_callout_records_notified_at", "callout_records", ["notified_at"])
    op.create_index("ix_callout_site_notified", "callout_records", ["site_id", "notified_at"])

    op.add_column("knowledge_docs", sa.Column("file_url", sa.String(length=255), nullable=False, server_default=""))
    op.add_column("knowledge_docs", sa.Column("file_name", sa.String(length=255), nullable=False, server_default=""))
    op.add_column("management_records", sa.Column("file_name", sa.String(length=255), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("management_records", "file_name")
    op.drop_column("knowledge_docs", "file_name")
    op.drop_column("knowledge_docs", "file_url")
    op.drop_index("ix_callout_site_notified", table_name="callout_records")
    op.drop_index("ix_callout_records_notified_at", table_name="callout_records")
    op.drop_index("ix_callout_records_alarm_id", table_name="callout_records")
    op.drop_index("ix_callout_records_site_id", table_name="callout_records")
    op.drop_table("callout_records")
    op.drop_index("ix_duty_shift_site_date", table_name="duty_shifts")
    op.drop_index("ix_duty_shifts_status", table_name="duty_shifts")
    op.drop_index("ix_duty_shifts_shift_date", table_name="duty_shifts")
    op.drop_index("ix_duty_shifts_site_id", table_name="duty_shifts")
    op.drop_table("duty_shifts")
    op.drop_index("ix_gate_operations_dispatch_order_id", table_name="gate_operations")
    op.drop_column("gate_operations", "dispatch_order_id")
    op.drop_index("ix_dispatch_order_site_issued", table_name="dispatch_orders")
    op.drop_index("ix_dispatch_orders_status", table_name="dispatch_orders")
    op.drop_index("ix_dispatch_orders_order_no", table_name="dispatch_orders")
    op.drop_index("ix_dispatch_orders_site_id", table_name="dispatch_orders")
    op.drop_table("dispatch_orders")
    op.drop_index("ix_dispatch_plan_site_year", table_name="dispatch_plans")
    op.drop_index("ix_dispatch_plans_status", table_name="dispatch_plans")
    op.drop_index("ix_dispatch_plans_site_id", table_name="dispatch_plans")
    op.drop_table("dispatch_plans")
