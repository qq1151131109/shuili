"""assessment indicators, manual scores and result snapshots

Revision ID: b5c6d7e8f9a0
Revises: c1d2e3f4a5b6
Create Date: 2026-10-29 10:20:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "b5c6d7e8f9a0"
down_revision = "c1d2e3f4a5b6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "assessment_indicators",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("code", sa.String(length=48), nullable=False),
        sa.Column("name", sa.String(length=64), nullable=False),
        sa.Column("category", sa.String(length=16), nullable=False, server_default="监测预警"),
        sa.Column("weight", sa.Float(), nullable=False, server_default="0"),
        sa.Column("method", sa.String(length=8), nullable=False, server_default="auto"),
        sa.Column("source_key", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id", "code", name="uq_assessment_indicator_site_code"),
    )
    op.create_index("ix_assessment_indicators_site_id", "assessment_indicators", ["site_id"])

    op.create_table(
        "assessment_manual_scores",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("code", sa.String(length=48), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("score", sa.Float(), nullable=False, server_default="0"),
        sa.Column("weight", sa.Float(), nullable=False, server_default="0"),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("scored_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("scored_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id", "code", "period_start", "period_end", name="uq_assessment_manual_period"),
    )
    op.create_index("ix_assessment_manual_scores_site_id", "assessment_manual_scores", ["site_id"])
    op.create_index("ix_assessment_manual_scores_code", "assessment_manual_scores", ["code"])
    op.create_index("ix_assessment_manual_scores_period_start", "assessment_manual_scores", ["period_start"])
    op.create_index("ix_assessment_manual_scores_period_end", "assessment_manual_scores", ["period_end"])

    op.create_table(
        "assessment_runs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("total_score", sa.Float(), nullable=False, server_default="0"),
        sa.Column("grade", sa.String(length=16), nullable=False, server_default=""),
        sa.Column("included_weight", sa.Float(), nullable=False, server_default="0"),
        sa.Column("item_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("detail", sa.JSON(), nullable=False),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_assessment_runs_site_id", "assessment_runs", ["site_id"])
    op.create_index("ix_assessment_run_site_period", "assessment_runs", ["site_id", "period_end"])


def downgrade() -> None:
    op.drop_index("ix_assessment_run_site_period", table_name="assessment_runs")
    op.drop_index("ix_assessment_runs_site_id", table_name="assessment_runs")
    op.drop_table("assessment_runs")
    op.drop_index("ix_assessment_manual_scores_period_end", table_name="assessment_manual_scores")
    op.drop_index("ix_assessment_manual_scores_period_start", table_name="assessment_manual_scores")
    op.drop_index("ix_assessment_manual_scores_code", table_name="assessment_manual_scores")
    op.drop_index("ix_assessment_manual_scores_site_id", table_name="assessment_manual_scores")
    op.drop_table("assessment_manual_scores")
    op.drop_index("ix_assessment_indicators_site_id", table_name="assessment_indicators")
    op.drop_table("assessment_indicators")
