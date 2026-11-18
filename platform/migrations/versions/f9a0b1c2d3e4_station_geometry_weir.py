"""站点点位几何（测压管/闸门）与量水堰

Revision ID: f9a0b1c2d3e4
Revises: e4f5a6b7c8d9
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "f9a0b1c2d3e4"
down_revision = "e4f5a6b7c8d9"
branch_labels = None
depends_on = None

SITE_COLUMNS = [("flood_high_level", sa.Float())]
STATION_COLUMNS = [
    ("pipe_top_elevation", sa.Float()),
    ("pipe_bottom_elevation", sa.Float()),
    ("sill_elevation", sa.Float()),
    ("gate_height_m", sa.Float()),
    ("gate_width_m", sa.Float()),
    ("opening_max_m", sa.Float()),
]


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    site_columns = {column["name"] for column in inspector.get_columns("sites")}
    missing_site = [item for item in SITE_COLUMNS if item[0] not in site_columns]
    if missing_site:
        with op.batch_alter_table("sites") as batch:
            for name, type_ in missing_site:
                batch.add_column(sa.Column(name, type_, nullable=True))

    station_columns = {column["name"] for column in inspector.get_columns("stations")}
    missing_station = [item for item in STATION_COLUMNS if item[0] not in station_columns]
    if missing_station:
        with op.batch_alter_table("stations") as batch:
            for name, type_ in missing_station:
                batch.add_column(sa.Column(name, type_, nullable=True))

    if "weirs" not in tables:
        op.create_table(
            "weirs",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("site_id", sa.Integer(), sa.ForeignKey("sites.id"), nullable=False),
            sa.Column("station_id", sa.Integer(), sa.ForeignKey("stations.id"), nullable=True),
            sa.Column("name", sa.String(length=128), nullable=False, server_default="坝后量水堰"),
            sa.Column("weir_type", sa.String(length=16), nullable=False, server_default="v90"),
            sa.Column("crest_elevation", sa.Float(), nullable=True),
            sa.Column("notch_width_m", sa.Float(), nullable=True),
            sa.Column("notch_angle_deg", sa.Float(), nullable=True),
            sa.Column("coefficient", sa.Float(), nullable=True),
            sa.Column("calibrated", sa.Boolean(), nullable=False, server_default=sa.false()),
            sa.Column("note", sa.Text(), nullable=False, server_default=""),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )
        op.create_index("ix_weirs_site_id", "weirs", ["site_id"])
        op.create_index("ix_weirs_station_id", "weirs", ["station_id"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "weirs" in set(inspector.get_table_names()):
        op.drop_index("ix_weirs_station_id", table_name="weirs")
        op.drop_index("ix_weirs_site_id", table_name="weirs")
        op.drop_table("weirs")

    station_columns = {column["name"] for column in inspector.get_columns("stations")}
    existing_station = [name for name, _ in STATION_COLUMNS if name in station_columns]
    if existing_station:
        with op.batch_alter_table("stations") as batch:
            for name in existing_station:
                batch.drop_column(name)

    site_columns = {column["name"] for column in inspector.get_columns("sites")}
    existing_site = [name for name, _ in SITE_COLUMNS if name in site_columns]
    if existing_site:
        with op.batch_alter_table("sites") as batch:
            for name in existing_site:
                batch.drop_column(name)
