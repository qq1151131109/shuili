"""advanced alarm models and measurement uniqueness

Revision ID: a1b2c3d4e5f6
Revises: 82eaee10a565
Create Date: 2026-10-27 10:00:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "a1b2c3d4e5f6"
down_revision = "82eaee10a565"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("alarm_rules") as batch_op:
        batch_op.add_column(
            sa.Column("rule_type", sa.String(16), nullable=False, server_default="threshold")
        )
        batch_op.add_column(
            sa.Column("window_minutes", sa.Integer(), nullable=False, server_default="60")
        )
        batch_op.add_column(
            sa.Column("trend_points", sa.Integer(), nullable=False, server_default="6")
        )
        batch_op.add_column(
            sa.Column("lead_minutes", sa.Integer(), nullable=False, server_default="60")
        )
        batch_op.add_column(
            sa.Column("rate_operator", sa.String(16), nullable=False, server_default="ge")
        )
        batch_op.add_column(sa.Column("rate_threshold", sa.Float(), nullable=True))
        batch_op.add_column(
            sa.Column("suppress_lower", sa.Boolean(), nullable=False, server_default=sa.true())
        )
        batch_op.add_column(
            sa.Column("escalate_minutes", sa.Integer(), nullable=False, server_default="0")
        )

    with op.batch_alter_table("alarms") as batch_op:
        batch_op.add_column(
            sa.Column("trigger_kind", sa.String(16), nullable=False, server_default="threshold")
        )
        batch_op.add_column(sa.Column("baseline_value", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("trend_slope", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("projected_value", sa.Float(), nullable=True))
        batch_op.add_column(sa.Column("projected_at", sa.DateTime(), nullable=True))
        batch_op.add_column(sa.Column("escalated_at", sa.DateTime(), nullable=True))
        batch_op.add_column(
            sa.Column("escalation_count", sa.Integer(), nullable=False, server_default="0")
        )

    # 历史重复数据先按最小 id 保留一条，再建唯一索引
    op.execute(
        "DELETE FROM measurements WHERE id NOT IN "
        "(SELECT MIN(id) FROM measurements GROUP BY station_id, metric, ts)"
    )
    op.drop_index("ix_measurement_station_metric_ts", table_name="measurements")
    op.create_index(
        "uq_measurement_station_metric_ts",
        "measurements",
        ["station_id", "metric", "ts"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_measurement_station_metric_ts", table_name="measurements")
    op.create_index(
        "ix_measurement_station_metric_ts",
        "measurements",
        ["station_id", "metric", "ts"],
        unique=False,
    )

    with op.batch_alter_table("alarms") as batch_op:
        batch_op.drop_column("escalation_count")
        batch_op.drop_column("escalated_at")
        batch_op.drop_column("projected_at")
        batch_op.drop_column("projected_value")
        batch_op.drop_column("trend_slope")
        batch_op.drop_column("baseline_value")
        batch_op.drop_column("trigger_kind")

    with op.batch_alter_table("alarm_rules") as batch_op:
        batch_op.drop_column("escalate_minutes")
        batch_op.drop_column("suppress_lower")
        batch_op.drop_column("rate_threshold")
        batch_op.drop_column("rate_operator")
        batch_op.drop_column("lead_minutes")
        batch_op.drop_column("trend_points")
        batch_op.drop_column("window_minutes")
        batch_op.drop_column("rule_type")
