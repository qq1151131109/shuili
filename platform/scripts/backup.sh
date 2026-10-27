#!/usr/bin/env bash
# 备份数据库与巡检照片。默认不包含 .env（含密钥）；需要时 INCLUDE_ENV=1。
set -euo pipefail
cd "$(dirname "$0")/.."

BACKUP_DIR=${BACKUP_DIR:-./backups}
STAMP=$(date +%Y%m%d-%H%M%S)
DB_URL=${DATABASE_URL:-sqlite:///./platform.db}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$BACKUP_DIR"

case "$DB_URL" in
  sqlite:*)
    DB_PATH=${DB_URL#sqlite:///}
    [[ "$DB_PATH" = /* ]] || DB_PATH="./$DB_PATH"
    if [[ ! -f "$DB_PATH" ]]; then
      echo "数据库不存在：$DB_PATH" >&2
      exit 1
    fi
    sqlite3 "$DB_PATH" ".backup '$WORK/platform.db'"
    printf 'type=sqlite\npath=%s\n' "$DB_PATH" > "$WORK/database.txt"
    ;;
  postgresql:*|postgres:*)
    if ! command -v pg_dump >/dev/null 2>&1; then
      echo "未找到 pg_dump，请安装 PostgreSQL 客户端" >&2
      exit 1
    fi
    pg_dump "$DB_URL" > "$WORK/platform.sql"
    # 不把含密码的 DATABASE_URL 写进备份包；恢复时从环境变量读取
    printf 'type=postgresql\n' > "$WORK/database.txt"
    ;;
  *)
    echo "不支持的 DATABASE_URL：$DB_URL" >&2
    exit 1
    ;;
esac

if [[ -d "${UPLOAD_DIR:-./uploads}" ]]; then
  cp -a "${UPLOAD_DIR:-./uploads}" "$WORK/uploads"
fi
if [[ "${INCLUDE_ENV:-0}" == "1" && -f .env ]]; then
  cp .env "$WORK/env.backup"
fi

ARCHIVE="$BACKUP_DIR/reservoir-os-$STAMP.tar.gz"
tar -czf "$ARCHIVE" -C "$WORK" .
echo "备份完成：$ARCHIVE"
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
if [[ "$KEEP_DAYS" -gt 0 ]]; then
  find "$BACKUP_DIR" -name 'reservoir-os-*.tar.gz' -mtime "+$KEEP_DAYS" -print -delete
  echo "已清理 $KEEP_DAYS 天前的旧备份"
fi
echo "恢复：scripts/restore.sh $ARCHIVE --yes"
