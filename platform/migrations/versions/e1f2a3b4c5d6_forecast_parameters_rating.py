"""forecast parameters and rating curve calibration

Revision ID: e1f2a3b4c5d6
Revises: d0e1f2a3b4c5
Create Date: 2026-10-29 01:20:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "e1f2a3b4c5d6"
down_revision = "d0e1f2a3b4c5"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "forecast_parameters",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("model", sa.String(length=16), nullable=False, server_default="linear"),
        sa.Column("runoff_coeff", sa.Float(), nullable=False, server_default="0.55"),
        sa.Column("curve_number", sa.Integer(), nullable=False, server_default="75"),
        sa.Column("initial_abstraction_ratio", sa.Float(), nullable=False, server_default="0.2"),
        sa.Column("pa_max_mm", sa.Float(), nullable=False, server_default="60"),
        sa.Column("pa_decay_k", sa.Float(), nullable=False, server_default="0.9"),
        sa.Column("baseflow_m3s", sa.Float(), nullable=False, server_default="0"),
        sa.Column("calibrated", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("calibrated_at", sa.DateTime(), nullable=True),
        sa.Column("calibrated_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("calibration_note", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("note", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id", name="uq_forecast_parameter_site"),
    )
    op.create_index("ix_forecast_parameters_site_id", "forecast_parameters", ["site_id"])

    op.add_column("discharge_curves", sa.Column("gate_station_id", sa.Integer(), nullable=True))
    op.add_column(
        "discharge_curves",
        sa.Column("opening_reference_pct", sa.Float(), nullable=False, server_default="100"),
    )
    op.add_column("discharge_curves", sa.Column("points", sa.JSON(), nullable=True))
    op.add_column("discharge_curves", sa.Column("r2", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("discharge_curves", "r2")
    op.drop_column("discharge_curves", "points")
    op.drop_column("discharge_curves", "opening_reference_pct")
    op.drop_column("discharge_curves", "gate_station_id")
    op.drop_index("ix_forecast_parameters_site_id", table_name="forecast_parameters")
    op.drop_table("forecast_parameters")
