"""闸门孔口流量系数

Revision ID: e9f0a1b2c3d4
Revises: d8e9f0a1b2c3
Create Date: 2026-11-17
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "e9f0a1b2c3d4"
down_revision = "d8e9f0a1b2c3"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("stations")}
    if "gate_coefficient" in columns:
        return
    with op.batch_alter_table("stations") as batch:
        batch.add_column(sa.Column("gate_coefficient", sa.Float(), nullable=True))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("stations")}
    if "gate_coefficient" not in columns:
        return
    with op.batch_alter_table("stations") as batch:
        batch.drop_column("gate_coefficient")
