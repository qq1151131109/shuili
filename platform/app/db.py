"""数据库会话与初始化。默认 SQLite，生产用 DATABASE_URL 指向 PostgreSQL。"""

from __future__ import annotations

import logging
from collections.abc import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine_options: dict = {"future": True, "connect_args": connect_args}
if not settings.database_url.startswith("sqlite"):
    engine_options.update(
        pool_pre_ping=True,
        pool_size=10,
        max_overflow=20,
        pool_recycle=1800,
    )
engine = create_engine(settings.database_url, **engine_options)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, future=True)

if settings.database_url.startswith("sqlite"):

    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_connection, _connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.close()


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _default_sql(column) -> str | None:
    """把模型的 Python 默认值转成 SQL 字面量；无法安全转换时返回 None。"""
    default = column.default
    if default is None:
        return None
    value = default.arg
    if callable(value):
        # list/dict 默认值在 SQLAlchemy 里是工厂函数，落成空的 JSON 字面量
        if value is list:
            return "'[]'"
        if value is dict:
            return "'{}'"
        return None
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return "'" + value.replace("'", "''") + "'"
    return None


def _sync_sqlite_columns() -> None:
    """开发库补列：create_all 只会新建表，不会给已有表加列。

    只做 ADD COLUMN，不改类型、不删列。补完列后要把旧行的 NULL 回填成合法值，
    否则响应模型（布尔/字符串/JSON 列）会因为 NULL 直接校验失败返回 500。
    生产环境请用 USE_ALEMBIC=1 + alembic upgrade head。
    """
    from sqlalchemy import inspect, text

    inspector = inspect(engine)
    existing_tables = set(inspector.get_table_names())
    preparer = engine.dialect.identifier_preparer
    added: list[str] = []
    with engine.begin() as conn:
        for table in Base.metadata.sorted_tables:
            if table.name not in existing_tables:
                continue
            have = {column["name"] for column in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name in have:
                    continue
                type_sql = column.type.compile(dialect=engine.dialect)
                quoted_table = preparer.quote(table.name)
                quoted_column = preparer.quote(column.name)
                conn.execute(
                    text(f"ALTER TABLE {quoted_table} ADD COLUMN {quoted_column} {type_sql}")
                )
                if (table.name, column.name) == ("inspection_records", "submitted_at"):
                    # 历史记录没有提交时间，按记录时间回填：不追溯判补录
                    conn.execute(
                        text("UPDATE inspection_records SET submitted_at = recorded_at")
                    )
                elif not column.nullable:
                    fill = _default_sql(column) or "CURRENT_TIMESTAMP"
                    conn.execute(
                        text(f"UPDATE {quoted_table} SET {quoted_column} = {fill} WHERE {quoted_column} IS NULL")
                    )
                added.append(f"{table.name}.{column.name}")
    if added:
        logger.warning("开发库已补列（生产请改用 alembic）：%s", ", ".join(added))


def init_db() -> None:
    from . import models  # noqa: F401  确保模型注册

    Base.metadata.create_all(bind=engine)
    if engine.dialect.name == "sqlite":
        _sync_sqlite_columns()
