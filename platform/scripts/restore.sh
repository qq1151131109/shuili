#!/usr/bin/env bash
# 从备份恢复数据库与照片。会覆盖当前数据，必须显式加 --yes。
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# -lt 1 ]]; then
  echo "用法：scripts/restore.sh <backup.tar.gz> --yes" >&2
  exit 1
fi
ARCHIVE=$1
if [[ "${2:-}" != "--yes" ]]; then
  echo "恢复会覆盖当前数据库与 uploads，确认后加 --yes 重新执行。" >&2
  exit 1
fi
if [[ ! -f "$ARCHIVE" ]]; then
  echo "备份文件不存在：$ARCHIVE" >&2
  exit 1
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
tar -xzf "$ARCHIVE" -C "$WORK"
if [[ ! -f "$WORK/database.txt" ]]; then
  echo "备份格式不正确：缺少 database.txt" >&2
  exit 1
fi

DB_URL=${DATABASE_URL:-$(grep '^path=' "$WORK/database.txt" 2>/dev/null | cut -d= -f2-)}
TYPE=$(grep '^type=' "$WORK/database.txt" | cut -d= -f2-)

# 先保留一份当前状态，避免恢复失败后无法回退
if [[ "$TYPE" == "sqlite" ]]; then
  DB_PATH=${DB_URL#sqlite:///}
  [[ "$DB_PATH" = /* ]] || DB_PATH="./$DB_PATH"
  if [[ -f "$DB_PATH" ]]; then
    cp "$DB_PATH" "$DB_PATH.before-restore.$(date +%Y%m%d-%H%M%S)"
  fi
  cp "$WORK/platform.db" "$DB_PATH"
  echo "SQLite 已恢复：$DB_PATH"
elif [[ "$TYPE" == "postgresql" ]]; then
  if [[ -z "${DATABASE_URL:-}" ]]; then
    echo "PostgreSQL 恢复需设置 DATABASE_URL" >&2
    exit 1
  fi
  # 显式恢复：先重建 public schema，避免灌入非空库时冲突
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
    -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" >/dev/null
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 < "$WORK/platform.sql"
  echo "PostgreSQL 已恢复"
else
  echo "未知备份类型：$TYPE" >&2
  exit 1
fi

if [[ -d "$WORK/uploads" ]]; then
  TARGET=${UPLOAD_DIR:-./uploads}
  rm -rf "$TARGET"
  cp -a "$WORK/uploads" "$TARGET"
  echo "uploads 已恢复：$TARGET"
fi

if [[ -f "$WORK/env.backup" ]]; then
  cp "$WORK/env.backup" .env
  echo ".env 已恢复"
fi
echo "恢复完成，请启动服务并检查 /api/health 与首页。"
