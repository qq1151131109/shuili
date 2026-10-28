"""capacity curves and forecast runs

Revision ID: e6f7a8b9c0d1
Revises: d5e6f7a8b9c0
Create Date: 2026-10-28 23:30:00.000000

"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = 'e6f7a8b9c0d1'
down_revision = 'd5e6f7a8b9c0'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'capacity_curves',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('site_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=128), nullable=False),
        sa.Column('points', sa.JSON(), nullable=False),
        sa.Column('calibrated', sa.Boolean(), nullable=False),
        sa.Column('source', sa.String(length=64), nullable=False),
        sa.Column('note', sa.String(length=255), nullable=False),
        sa.Column('updated_by', sa.String(length=64), nullable=False),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['site_id'], ['sites.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('site_id', name='uq_capacity_curve_site'),
    )
    op.create_index('ix_capacity_curves_site_id', 'capacity_curves', ['site_id'])

    op.create_table(
        'forecast_runs',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('site_id', sa.Integer(), nullable=False),
        sa.Column('issued_at', sa.DateTime(), nullable=False),
        sa.Column('hours', sa.Integer(), nullable=False),
        sa.Column('current_level', sa.Float(), nullable=False),
        sa.Column('rain_source', sa.String(length=32), nullable=False),
        sa.Column('rain_is_demo', sa.Boolean(), nullable=False),
        sa.Column('total_rain_mm', sa.Float(), nullable=False),
        sa.Column('predicted', sa.JSON(), nullable=False),
        sa.Column('model', sa.String(length=64), nullable=False),
        sa.Column('created_by', sa.String(length=64), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['site_id'], ['sites.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_forecast_runs_site_id', 'forecast_runs', ['site_id'])
    op.create_index('ix_forecast_runs_issued_at', 'forecast_runs', ['issued_at'])
    op.create_index('ix_forecast_run_site_issued', 'forecast_runs', ['site_id', 'issued_at'])


def downgrade() -> None:
    op.drop_index('ix_forecast_run_site_issued', table_name='forecast_runs')
    op.drop_index('ix_forecast_runs_issued_at', table_name='forecast_runs')
    op.drop_index('ix_forecast_runs_site_id', table_name='forecast_runs')
    op.drop_table('forecast_runs')
    op.drop_index('ix_capacity_curves_site_id', table_name='capacity_curves')
    op.drop_table('capacity_curves')
