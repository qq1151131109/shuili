"""emergency response events

Revision ID: d0e1f2a3b4c5
Revises: c9d0e1f2a3b4
Create Date: 2026-10-29 00:40:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "d0e1f2a3b4c5"
down_revision = "c9d0e1f2a3b4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "emergency_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False, server_default=""),
        sa.Column("event_type", sa.String(length=16), nullable=False, server_default="flood"),
        sa.Column("level", sa.String(length=8), nullable=False, server_default="IV"),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="active"),
        sa.Column("source", sa.String(length=16), nullable=False, server_default="manual"),
        sa.Column("alarm_id", sa.Integer(), nullable=True),
        sa.Column("command_lead", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("measures", sa.Text(), nullable=False, server_default=""),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("started_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("closed_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("review", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["alarm_id"], ["alarms.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_emergency_events_site_id", "emergency_events", ["site_id"])
    op.create_index("ix_emergency_events_event_type", "emergency_events", ["event_type"])
    op.create_index("ix_emergency_events_level", "emergency_events", ["level"])
    op.create_index("ix_emergency_events_status", "emergency_events", ["status"])
    op.create_index("ix_emergency_events_started_at", "emergency_events", ["started_at"])
    op.create_index("ix_emergency_events_alarm_id", "emergency_events", ["alarm_id"])
    op.create_index("ix_emergency_event_site_started", "emergency_events", ["site_id", "started_at"])


def downgrade() -> None:
    op.drop_index("ix_emergency_event_site_started", table_name="emergency_events")
    op.drop_index("ix_emergency_events_alarm_id", table_name="emergency_events")
    op.drop_index("ix_emergency_events_started_at", table_name="emergency_events")
    op.drop_index("ix_emergency_events_status", table_name="emergency_events")
    op.drop_index("ix_emergency_events_level", table_name="emergency_events")
    op.drop_index("ix_emergency_events_event_type", table_name="emergency_events")
    op.drop_index("ix_emergency_events_site_id", table_name="emergency_events")
    op.drop_table("emergency_events")
