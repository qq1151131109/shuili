"""闸门操作票运行记录字段、票号与闸孔编号

Revision ID: c1d2e3f4a5b6
Revises: b4c5d6e7f8a9
Create Date: 2026-10-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "c1d2e3f4a5b6"
down_revision = "b4c5d6e7f8a9"
branch_labels = None
depends_on = None

NEW_COLUMNS: tuple[tuple[str, sa.types.TypeEngine, bool, object], ...] = (
    ("op_no", sa.String(length=32), False, ""),
    ("gate_no", sa.String(length=16), False, ""),
    ("before_opening_at", sa.DateTime(), True, None),
    ("monitor", sa.String(length=64), False, ""),
    ("exec_started_at", sa.DateTime(), True, None),
    ("exec_finished_at", sa.DateTime(), True, None),
    ("level_up_before", sa.Float(), True, None),
    ("level_down_before", sa.Float(), True, None),
    ("level_up_after", sa.Float(), True, None),
    ("level_down_after", sa.Float(), True, None),
    ("flow_regime", sa.String(length=16), False, ""),
    ("device_before", sa.String(length=16), False, ""),
    ("device_after", sa.String(length=16), False, ""),
    ("abnormal", sa.Text(), False, ""),
    ("measures", sa.Text(), False, ""),
    ("checklist", sa.JSON(), True, None),
    ("signature", sa.String(length=64), False, ""),
    ("signed_at", sa.DateTime(), True, None),
    ("measured_opening_pct", sa.Float(), True, None),
    ("measured_at", sa.DateTime(), True, None),
)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("gate_operations")}
    with op.batch_alter_table("gate_operations") as batch:
        for name, column_type, nullable, server_default in NEW_COLUMNS:
            if name in columns:
                continue
            batch.add_column(sa.Column(name, column_type, nullable=nullable, server_default=server_default))

    station_columns = {column["name"] for column in inspector.get_columns("stations")}
    if "gate_no" not in station_columns:
        with op.batch_alter_table("stations") as batch:
            batch.add_column(sa.Column("gate_no", sa.String(length=16), nullable=False, server_default=""))

    # 历史票补票号：ZM-申请日期-序号；必须在加唯一约束前完成，否则重复空串会冲突。
    # 序号按同日递增分配而不是对 id 取模，避免同日超过 1000 条时票号重复、
    # 唯一约束创建失败导致升级卡死且无法重跑自愈。
    bind.execute(sa.text("UPDATE gate_operations SET checklist = '[]' WHERE checklist IS NULL"))
    rows = bind.execute(
        sa.text("SELECT id, applied_at FROM gate_operations WHERE op_no IS NULL OR op_no = '' ORDER BY id")
    ).fetchall()
    daily_sequences: dict[str, int] = {}
    for row in rows:
        applied_at = row[1]
        if hasattr(applied_at, "strftime"):
            day = applied_at.strftime("%Y%m%d")
        elif isinstance(applied_at, str) and len(applied_at) >= 10:
            # SQLite 直接返回文本时间
            day = applied_at[:10].replace("-", "")
        else:
            day = "00000000"
        sequence = daily_sequences.get(day, 0) + 1
        daily_sequences[day] = sequence
        bind.execute(
            sa.text("UPDATE gate_operations SET op_no = :op_no WHERE id = :id"),
            {"op_no": f"ZM-{day}-{sequence:03d}", "id": row[0]},
        )

    inspector = sa.inspect(bind)
    with op.batch_alter_table("gate_operations") as batch:
        if "ix_gate_operations_op_no" not in {index["name"] for index in inspector.get_indexes("gate_operations")}:
            batch.create_index("ix_gate_operations_op_no", ["op_no"])
        constraint_names = {item["name"] for item in inspector.get_unique_constraints("gate_operations")}
        if "uq_gate_operation_site_no" not in constraint_names:
            batch.create_unique_constraint("uq_gate_operation_site_no", ["site_id", "op_no"])

    # 旧库只有一孔闸门时补成 1 号孔，保证启闭顺序与操作票归属可用
    bind.execute(
        sa.text(
            "UPDATE stations SET gate_no = '1' "
            "WHERE metric = 'gate' AND (gate_no IS NULL OR gate_no = '') AND code = 'QS-GATE-01'"
        )
    )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    with op.batch_alter_table("gate_operations") as batch:
        constraint_names = {item["name"] for item in inspector.get_unique_constraints("gate_operations")}
        if "uq_gate_operation_site_no" in constraint_names:
            batch.drop_constraint("uq_gate_operation_site_no", type_="unique")
        index_names = {index["name"] for index in inspector.get_indexes("gate_operations")}
        if "ix_gate_operations_op_no" in index_names:
            batch.drop_index("ix_gate_operations_op_no")
        existing = {column["name"] for column in inspector.get_columns("gate_operations")}
        for name, _type, _nullable, _default in reversed(NEW_COLUMNS):
            if name in existing:
                batch.drop_column(name)
    station_columns = {column["name"] for column in inspector.get_columns("stations")}
    if "gate_no" in station_columns:
        with op.batch_alter_table("stations") as batch:
            batch.drop_column("gate_no")
