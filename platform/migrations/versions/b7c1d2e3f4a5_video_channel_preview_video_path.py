"""video channel preview video path

Revision ID: b7c1d2e3f4a5
Revises: cf1257bbbae6
Create Date: 2026-10-28 20:20:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'b7c1d2e3f4a5'
down_revision = 'cf1257bbbae6'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('video_channels', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column('preview_video_path', sa.String(length=255), nullable=False, server_default='')
        )


def downgrade() -> None:
    with op.batch_alter_table('video_channels', schema=None) as batch_op:
        batch_op.drop_column('preview_video_path')
