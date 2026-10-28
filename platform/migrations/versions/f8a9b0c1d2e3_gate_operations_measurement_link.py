"""gate operations and video measurement link

Revision ID: f8a9b0c1d2e3
Revises: e6f7a8b9c0d1
Create Date: 2026-10-28 23:10:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "f8a9b0c1d2e3"
down_revision = "e6f7a8b9c0d1"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gate_operations",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("station_id", sa.Integer(), nullable=False),
        sa.Column("gate_name", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("operation_type", sa.String(length=16), nullable=False, server_default="adjust"),
        sa.Column("before_opening_pct", sa.Float(), nullable=True),
        sa.Column("target_opening_pct", sa.Float(), nullable=False),
        sa.Column("after_opening_pct", sa.Float(), nullable=True),
        sa.Column("planned_at", sa.DateTime(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="pending"),
        sa.Column("applicant", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("approver", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("approval_note", sa.Text(), nullable=False, server_default=""),
        sa.Column("applied_at", sa.DateTime(), nullable=False),
        sa.Column("approved_at", sa.DateTime(), nullable=True),
        sa.Column("executor", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("executed_at", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["station_id"], ["stations.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_gate_operations_site_id", "gate_operations", ["site_id"])
    op.create_index("ix_gate_operations_station_id", "gate_operations", ["station_id"])
    op.create_index("ix_gate_operations_status", "gate_operations", ["status"])
    op.create_index("ix_gate_operations_applied_at", "gate_operations", ["applied_at"])
    op.create_index("ix_gate_operation_site_applied", "gate_operations", ["site_id", "applied_at"])

    op.add_column("gauge_readings", sa.Column("measurement_id", sa.Integer(), nullable=True))
    op.create_index("ix_gauge_readings_measurement_id", "gauge_readings", ["measurement_id"])

    # 视频水尺站改为水位站：视频是采集手段，观测量是水位
    op.execute("UPDATE stations SET metric = 'water_level' WHERE type = 'video' AND metric = 'video'")


def downgrade() -> None:
    op.drop_index("ix_gauge_readings_measurement_id", table_name="gauge_readings")
    op.drop_column("gauge_readings", "measurement_id")
    op.drop_index("ix_gate_operation_site_applied", table_name="gate_operations")
    op.drop_index("ix_gate_operations_applied_at", table_name="gate_operations")
    op.drop_index("ix_gate_operations_status", table_name="gate_operations")
    op.drop_index("ix_gate_operations_station_id", table_name="gate_operations")
    op.drop_index("ix_gate_operations_site_id", table_name="gate_operations")
    op.drop_table("gate_operations")
    op.execute("UPDATE stations SET metric = 'video' WHERE type = 'video' AND metric = 'water_level'")
