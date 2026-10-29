"""supervision, dam defect, decommission, termite, intrusion and dam-break targets

Revision ID: c6d7e8f9a0b1
Revises: b5c6d7e8f9a0
Create Date: 2026-10-29 17:30:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "c6d7e8f9a0b1"
down_revision = "b5c6d7e8f9a0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "supervision_tasks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="self"),
        sa.Column("source", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("leader", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("members", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("planned_on", sa.Date(), nullable=True),
        sa.Column("started_on", sa.Date(), nullable=True),
        sa.Column("ended_on", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="planned"),
        sa.Column("summary", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_supervision_tasks_site_id", "supervision_tasks", ["site_id"])
    op.create_index("ix_supervision_tasks_status", "supervision_tasks", ["status"])
    op.create_index("ix_supervision_tasks_ended_on", "supervision_tasks", ["ended_on"])

    op.create_table(
        "supervision_issues",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("task_id", sa.Integer(), nullable=True),
        sa.Column("title", sa.String(length=200), nullable=False),
        sa.Column("category", sa.String(length=16), nullable=False, server_default="engineering"),
        sa.Column("severity", sa.String(length=16), nullable=False, server_default="medium"),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="open"),
        sa.Column("responsible", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("due_on", sa.Date(), nullable=True),
        sa.Column("rectification", sa.Text(), nullable=False, server_default=""),
        sa.Column("evidence_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("evidence_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("closed_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("closed_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["task_id"], ["supervision_tasks.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_supervision_issues_site_id", "supervision_issues", ["site_id"])
    op.create_index("ix_supervision_issues_task_id", "supervision_issues", ["task_id"])
    op.create_index("ix_supervision_issues_status", "supervision_issues", ["status"])
    op.create_index("ix_supervision_issue_site_status", "supervision_issues", ["site_id", "status"])

    op.create_table(
        "dam_defect_records",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("level", sa.String(length=16), nullable=False, server_default="class3"),
        sa.Column("identified_on", sa.Date(), nullable=True),
        sa.Column("defect_types", sa.JSON(), nullable=False),
        sa.Column("conclusion", sa.Text(), nullable=False, server_default=""),
        sa.Column("authority", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("document_no", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("restriction", sa.Text(), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="identified"),
        sa.Column("plan", sa.Text(), nullable=False, server_default=""),
        sa.Column("closed_on", sa.Date(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_dam_defect_records_site_id", "dam_defect_records", ["site_id"])
    op.create_index("ix_dam_defect_records_identified_on", "dam_defect_records", ["identified_on"])
    op.create_index("ix_dam_defect_records_status", "dam_defect_records", ["status"])
    op.create_index("ix_dam_defect_site_status", "dam_defect_records", ["site_id", "status"])

    op.create_table(
        "decommission_requests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="downgrade"),
        sa.Column("reason", sa.Text(), nullable=False, server_default=""),
        sa.Column("technical_conclusion", sa.Text(), nullable=False, server_default=""),
        sa.Column("authority", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("approval_no", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("approved_on", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="draft"),
        sa.Column("effective_on", sa.Date(), nullable=True),
        sa.Column("file_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("file_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_decommission_requests_site_id", "decommission_requests", ["site_id"])
    op.create_index("ix_decommission_requests_status", "decommission_requests", ["status"])

    op.create_table(
        "termite_points",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("code", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="pile"),
        sa.Column("location", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("lon", sa.Float(), nullable=True),
        sa.Column("lat", sa.Float(), nullable=True),
        sa.Column("installed_on", sa.Date(), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="normal"),
        sa.Column("hazard_level", sa.String(length=16), nullable=False, server_default="none"),
        sa.Column("last_checked_on", sa.Date(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("site_id", "code", name="uq_termite_point_site_code"),
    )
    op.create_index("ix_termite_points_site_id", "termite_points", ["site_id"])
    op.create_index("ix_termite_points_status", "termite_points", ["status"])

    op.create_table(
        "termite_checks",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("point_id", sa.Integer(), nullable=False),
        sa.Column("checked_on", sa.Date(), nullable=False),
        sa.Column("result", sa.String(length=16), nullable=False, server_default="normal"),
        sa.Column("severity", sa.String(length=16), nullable=False, server_default="none"),
        sa.Column("action", sa.Text(), nullable=False, server_default=""),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("photo_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("recorded_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["point_id"], ["termite_points.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_termite_checks_site_id", "termite_checks", ["site_id"])
    op.create_index("ix_termite_checks_point_id", "termite_checks", ["point_id"])
    op.create_index("ix_termite_checks_checked_on", "termite_checks", ["checked_on"])
    op.create_index("ix_termite_check_site_time", "termite_checks", ["site_id", "checked_on"])

    op.create_table(
        "intrusion_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("channel_id", sa.Integer(), nullable=True),
        sa.Column("event_type", sa.String(length=16), nullable=False, server_default="intrusion"),
        sa.Column("occurred_at", sa.DateTime(), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("snapshot_url", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="open"),
        sa.Column("source", sa.String(length=16), nullable=False, server_default="vms"),
        sa.Column("handled_by", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("handled_at", sa.DateTime(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.ForeignKeyConstraint(["channel_id"], ["video_channels.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_intrusion_events_site_id", "intrusion_events", ["site_id"])
    op.create_index("ix_intrusion_events_channel_id", "intrusion_events", ["channel_id"])
    op.create_index("ix_intrusion_events_occurred_at", "intrusion_events", ["occurred_at"])
    op.create_index("ix_intrusion_events_status", "intrusion_events", ["status"])
    op.create_index("ix_intrusion_site_time", "intrusion_events", ["site_id", "occurred_at"])

    op.create_table(
        "dam_break_targets",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("site_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False, server_default="village"),
        sa.Column("lon", sa.Float(), nullable=True),
        sa.Column("lat", sa.Float(), nullable=True),
        sa.Column("population", sa.Integer(), nullable=True),
        sa.Column("distance_km", sa.Float(), nullable=True),
        sa.Column("ground_elevation", sa.Float(), nullable=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["site_id"], ["sites.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_dam_break_targets_site_id", "dam_break_targets", ["site_id"])


def downgrade() -> None:
    op.drop_index("ix_dam_break_targets_site_id", table_name="dam_break_targets")
    op.drop_table("dam_break_targets")
    op.drop_index("ix_intrusion_site_time", table_name="intrusion_events")
    op.drop_index("ix_intrusion_events_status", table_name="intrusion_events")
    op.drop_index("ix_intrusion_events_occurred_at", table_name="intrusion_events")
    op.drop_index("ix_intrusion_events_channel_id", table_name="intrusion_events")
    op.drop_index("ix_intrusion_events_site_id", table_name="intrusion_events")
    op.drop_table("intrusion_events")
    op.drop_index("ix_termite_check_site_time", table_name="termite_checks")
    op.drop_index("ix_termite_checks_checked_on", table_name="termite_checks")
    op.drop_index("ix_termite_checks_point_id", table_name="termite_checks")
    op.drop_index("ix_termite_checks_site_id", table_name="termite_checks")
    op.drop_table("termite_checks")
    op.drop_index("ix_termite_points_status", table_name="termite_points")
    op.drop_index("ix_termite_points_site_id", table_name="termite_points")
    op.drop_table("termite_points")
    op.drop_index("ix_decommission_requests_status", table_name="decommission_requests")
    op.drop_index("ix_decommission_requests_site_id", table_name="decommission_requests")
    op.drop_table("decommission_requests")
    op.drop_index("ix_dam_defect_site_status", table_name="dam_defect_records")
    op.drop_index("ix_dam_defect_records_status", table_name="dam_defect_records")
    op.drop_index("ix_dam_defect_records_identified_on", table_name="dam_defect_records")
    op.drop_index("ix_dam_defect_records_site_id", table_name="dam_defect_records")
    op.drop_table("dam_defect_records")
    op.drop_index("ix_supervision_issue_site_status", table_name="supervision_issues")
    op.drop_index("ix_supervision_issues_status", table_name="supervision_issues")
    op.drop_index("ix_supervision_issues_task_id", table_name="supervision_issues")
    op.drop_index("ix_supervision_issues_site_id", table_name="supervision_issues")
    op.drop_table("supervision_issues")
    op.drop_index("ix_supervision_tasks_ended_on", table_name="supervision_tasks")
    op.drop_index("ix_supervision_tasks_status", table_name="supervision_tasks")
    op.drop_index("ix_supervision_tasks_site_id", table_name="supervision_tasks")
    op.drop_table("supervision_tasks")
