"""inspection record backfill and anti-cheat flags

巡检记录增加提交时间、补录标记与防伪提示。
补录：recorded_at 由客户端回填，submitted_at 由服务端写入，两者相差超过阈值即判补录；
防伪：照片拍摄时间偏离、定位距点位过远、相邻点位推算速度异常，只标记不拦截。

Revision ID: e4f5a6b7c8d9
Revises: d3e4f5a6b7c8
Create Date: 2026-10-29 21:10:00.000000

"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "e4f5a6b7c8d9"
down_revision = "d3e4f5a6b7c8"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("inspection_records")}
    with op.batch_alter_table("inspection_records") as batch:
        if "submitted_at" not in columns:
            batch.add_column(sa.Column("submitted_at", sa.DateTime(), nullable=True))
        if "is_backfill" not in columns:
            batch.add_column(
                sa.Column("is_backfill", sa.Boolean(), nullable=False, server_default=sa.false())
            )
        if "flags" not in columns:
            batch.add_column(sa.Column("flags", sa.JSON(), nullable=True))
    if "submitted_at" not in columns:
        # 旧记录没有提交时间，按记录时间回填：历史数据不追溯判补录
        op.execute("UPDATE inspection_records SET submitted_at = recorded_at WHERE submitted_at IS NULL")
    indexes = {index["name"] for index in inspector.get_indexes("inspection_records")}
    if "ix_inspection_records_submitted_at" not in indexes:
        op.create_index("ix_inspection_records_submitted_at", "inspection_records", ["submitted_at"])
    if "ix_inspection_records_is_backfill" not in indexes:
        op.create_index("ix_inspection_records_is_backfill", "inspection_records", ["is_backfill"])


def downgrade() -> None:
    op.drop_index("ix_inspection_records_is_backfill", table_name="inspection_records")
    op.drop_index("ix_inspection_records_submitted_at", table_name="inspection_records")
    with op.batch_alter_table("inspection_records") as batch:
        batch.drop_column("flags")
        batch.drop_column("is_backfill")
        batch.drop_column("submitted_at")
