"""rainfall forecasts

Revision ID: d5e6f7a8b9c0
Revises: b7c1d2e3f4a5
Create Date: 2026-10-28 23:10:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'd5e6f7a8b9c0'
down_revision = 'b7c1d2e3f4a5'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'rainfall_forecasts',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('site_id', sa.Integer(), nullable=False),
        sa.Column('station_id', sa.Integer(), nullable=True),
        sa.Column('issued_at', sa.DateTime(), nullable=False),
        sa.Column('valid_at', sa.DateTime(), nullable=False),
        sa.Column('interval_minutes', sa.Integer(), nullable=False),
        sa.Column('mm', sa.Float(), nullable=False),
        sa.Column('source', sa.String(length=32), nullable=False),
        sa.Column('method', sa.String(length=32), nullable=False),
        sa.Column('is_demo', sa.Boolean(), nullable=False),
        sa.Column('note', sa.String(length=255), nullable=False),
        sa.Column('created_by', sa.String(length=64), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['site_id'], ['sites.id']),
        sa.ForeignKeyConstraint(['station_id'], ['stations.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_rainfall_forecasts_site_id', 'rainfall_forecasts', ['site_id'])
    op.create_index('ix_rainfall_forecasts_station_id', 'rainfall_forecasts', ['station_id'])
    op.create_index('ix_rainfall_forecasts_issued_at', 'rainfall_forecasts', ['issued_at'])
    op.create_index('ix_rainfall_forecasts_valid_at', 'rainfall_forecasts', ['valid_at'])
    op.create_index('ix_rainfall_forecasts_source', 'rainfall_forecasts', ['source'])
    op.create_index('ix_rainfall_forecast_site_valid', 'rainfall_forecasts', ['site_id', 'valid_at'])


def downgrade() -> None:
    op.drop_index('ix_rainfall_forecast_site_valid', table_name='rainfall_forecasts')
    op.drop_index('ix_rainfall_forecasts_source', table_name='rainfall_forecasts')
    op.drop_index('ix_rainfall_forecasts_valid_at', table_name='rainfall_forecasts')
    op.drop_index('ix_rainfall_forecasts_issued_at', table_name='rainfall_forecasts')
    op.drop_index('ix_rainfall_forecasts_station_id', table_name='rainfall_forecasts')
    op.drop_index('ix_rainfall_forecasts_site_id', table_name='rainfall_forecasts')
    op.drop_table('rainfall_forecasts')
