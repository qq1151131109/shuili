"""大坝安全监测断面与测点归属

Revision ID: b4c5d6e7f8a9
Revises: a3b4c5d6e7f8
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "b4c5d6e7f8a9"
down_revision = "a3b4c5d6e7f8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if "dam_sections" not in tables:
        op.create_table(
            "dam_sections",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
            sa.Column("code", sa.String(length=64), nullable=False, server_default=""),
            sa.Column("name", sa.String(length=128), nullable=False),
            sa.Column("chainage_m", sa.Float(), nullable=True),
            sa.Column("crest_elevation", sa.Float(), nullable=True),
            sa.Column("design_phreatic", sa.JSON(), nullable=True),
            sa.Column("note", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.UniqueConstraint("site_id", "code", name="uq_dam_section_site_code"),
        )
        op.create_index("ix_dam_sections_site_id", "dam_sections", ["site_id"])
    columns = {column["name"] for column in inspector.get_columns("stations")}
    if "section_id" not in columns:
        with op.batch_alter_table("stations") as batch:
            batch.add_column(sa.Column("section_id", sa.Integer(), nullable=True))
            batch.create_foreign_key("fk_stations_section", "dam_sections", ["section_id"], ["id"])
            batch.create_index("ix_stations_section_id", ["section_id"])
    if "section_offset_m" not in columns:
        with op.batch_alter_table("stations") as batch:
            batch.add_column(sa.Column("section_offset_m", sa.Float(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("stations")}
    if "section_offset_m" in columns:
        with op.batch_alter_table("stations") as batch:
            batch.drop_column("section_offset_m")
    if "section_id" in columns:
        with op.batch_alter_table("stations") as batch:
            batch.drop_index("ix_stations_section_id")
            batch.drop_constraint("fk_stations_section", type_="foreignkey")
            batch.drop_column("section_id")
    if "dam_sections" in set(inspector.get_table_names()):
        op.drop_table("dam_sections")
