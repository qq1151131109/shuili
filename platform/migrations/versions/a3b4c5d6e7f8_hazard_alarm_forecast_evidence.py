"""hazard rectification, alarm/dispatch/duty evidence and forecast adjustments

Revision ID: a3b4c5d6e7f8
Revises: f2a3b4c5d6e7
Create Date: 2026-10-29 02:30:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "a3b4c5d6e7f8"
down_revision = "f2a3b4c5d6e7"
branch_labels = None
depends_on = None


def _columns(table: str) -> set[str]:
    inspector = sa.inspect(op.get_bind())
    return {column["name"] for column in inspector.get_columns(table)}


def _add(table: str, column: sa.Column) -> None:
    if column.name in _columns(table):
        return
    with op.batch_alter_table(table) as batch:
        batch.add_column(column)


def upgrade() -> None:
    _add("dispatch_plans", sa.Column("file_name", sa.String(length=128), nullable=False, server_default=""))
    _add("callout_records", sa.Column("answer_method", sa.String(length=32), nullable=False, server_default=""))
    _add("alarms", sa.Column("closed_by", sa.String(length=64), nullable=False, server_default=""))

    _add("hazards", sa.Column("responsible", sa.String(length=64), nullable=False, server_default=""))
    _add("hazards", sa.Column("due_at", sa.DateTime(), nullable=True))
    _add("hazards", sa.Column("rectification", sa.Text(), nullable=False, server_default=""))
    _add("hazards", sa.Column("maintenance_order_id", sa.Integer(), nullable=True))
    _add("hazards", sa.Column("evidence_url", sa.String(length=255), nullable=False, server_default=""))
    _add("hazards", sa.Column("evidence_name", sa.String(length=128), nullable=False, server_default=""))
    _add("hazards", sa.Column("closed_by", sa.String(length=64), nullable=False, server_default=""))

    _add("forecast_runs", sa.Column("adjustments", sa.JSON(), nullable=True))
    _add("forecast_runs", sa.Column("adjust_note", sa.Text(), nullable=False, server_default=""))
    _add("forecast_runs", sa.Column("adjusted_by", sa.String(length=64), nullable=False, server_default=""))
    _add("forecast_runs", sa.Column("adjusted_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("forecast_runs") as batch:
        batch.drop_column("adjusted_at")
        batch.drop_column("adjusted_by")
        batch.drop_column("adjust_note")
        batch.drop_column("adjustments")
    with op.batch_alter_table("hazards") as batch:
        batch.drop_column("closed_by")
        batch.drop_column("evidence_name")
        batch.drop_column("evidence_url")
        batch.drop_column("maintenance_order_id")
        batch.drop_column("rectification")
        batch.drop_column("due_at")
        batch.drop_column("responsible")
    with op.batch_alter_table("alarms") as batch:
        batch.drop_column("closed_by")
    with op.batch_alter_table("callout_records") as batch:
        batch.drop_column("answer_method")
    with op.batch_alter_table("dispatch_plans") as batch:
        batch.drop_column("file_name")
