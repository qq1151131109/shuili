"""GNSS 变形监测网：基点/监测点角色、基点关联与天线高

Revision ID: b7c8d9e0f1a2
Revises: f9a0b1c2d3e4
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "b7c8d9e0f1a2"
down_revision = "f9a0b1c2d3e4"
branch_labels = None
depends_on = None

COLUMNS = [
    ("gnss_role", sa.String(length=16), ""),
    ("gnss_base_code", sa.String(length=64), ""),
    ("antenna_height_m", sa.Float(), None),
]


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing = {column["name"] for column in inspector.get_columns("stations")}
    missing = [item for item in COLUMNS if item[0] not in existing]
    if not missing:
        return
    with op.batch_alter_table("stations") as batch:
        for name, type_, default in missing:
            batch.add_column(sa.Column(name, type_, nullable=default is None, server_default=default))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing = {column["name"] for column in inspector.get_columns("stations")}
    present = [name for name, _, _ in COLUMNS if name in existing]
    if not present:
        return
    with op.batch_alter_table("stations") as batch:
        for name in present:
            batch.drop_column(name)
