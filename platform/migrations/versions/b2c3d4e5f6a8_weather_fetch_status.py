"""weather fetch status

Revision ID: b2c3d4e5f6a8
Revises: f8a9b0c1d2e3
Create Date: 2026-10-28 23:30:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'b2c3d4e5f6a8'
down_revision = 'f8a9b0c1d2e3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'weather_fetch_status',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('site_id', sa.Integer(), nullable=False),
        sa.Column('provider', sa.String(length=32), nullable=False),
        sa.Column('last_attempt_at', sa.DateTime(), nullable=True),
        sa.Column('last_success_at', sa.DateTime(), nullable=True),
        sa.Column('last_error', sa.String(length=255), nullable=False),
        sa.Column('last_error_at', sa.DateTime(), nullable=True),
        sa.Column('consecutive_failures', sa.Integer(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['site_id'], ['sites.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('site_id', name='uq_weather_fetch_status_site'),
    )
    op.create_index('ix_weather_fetch_status_site_id', 'weather_fetch_status', ['site_id'])


def downgrade() -> None:
    op.drop_index('ix_weather_fetch_status_site_id', table_name='weather_fetch_status')
    op.drop_table('weather_fetch_status')
