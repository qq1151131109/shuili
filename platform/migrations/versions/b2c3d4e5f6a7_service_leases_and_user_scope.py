"""service leases and user site scope backfill

Revision ID: b2c3d4e5f6a7
Revises: a1b2c3d4e5f6
Create Date: 2026-10-27 12:00:00.000000
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "b2c3d4e5f6a7"
down_revision = "a1b2c3d4e5f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "service_leases",
        sa.Column("name", sa.String(64), primary_key=True),
        sa.Column("owner", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_service_leases_expires_at", "service_leases", ["expires_at"])

    # 旧的空 site_ids 代表“全库”；改为显式列出全部现有水库，保持升级后访问不中断。
    users = sa.table(
        "users",
        sa.column("id", sa.Integer),
        sa.column("role", sa.String),
        sa.column("site_ids", sa.JSON),
    )
    sites = sa.table("sites", sa.column("id", sa.Integer))
    bind = op.get_bind()
    site_ids = [row[0] for row in bind.execute(sa.select(sites.c.id)).all()]
    if not site_ids:
        return
    for user_id, role, assigned in bind.execute(
        sa.select(users.c.id, users.c.role, users.c.site_ids)
    ).all():
        if role != "admin" and not assigned:
            bind.execute(
                users.update().where(users.c.id == user_id).values(site_ids=site_ids)
            )


def downgrade() -> None:
    op.drop_index("ix_service_leases_expires_at", table_name="service_leases")
    op.drop_table("service_leases")
