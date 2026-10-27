#!/usr/bin/env bash
# 构建离线交付包（源码 + 可选依赖 wheel）。请在目标操作系统/架构上构建。
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=${APP_VERSION:-0.3.0}
DIST=${DIST:-./dist}
STAMP=$(date +%Y%m%d)
NAME="reservoir-os-$VERSION-$STAMP"
TARGET="$DIST/$NAME"
mkdir -p "$TARGET"

tar -cf - \
  --exclude='./.venv' \
  --exclude='./platform.db' \
  --exclude='./platform.db-*' \
  --exclude='./uploads' \
  --exclude='./backups' \
  --exclude='./frontend/node_modules' \
  --exclude='./frontend/.cache' \
  --exclude='./frontend/dist' \
  --exclude='./dist' \
  --exclude='./.env' \
  --exclude='__pycache__' \
  --exclude='.pytest_cache' \
  --exclude='*.pyc' \
  . | tar -xf - -C "$TARGET"

if [[ "${WITH_WHEELS:-0}" == "1" ]]; then
  echo "下载依赖 wheel（当前平台）…"
  python3 -m pip download --only-binary=:all: -r requirements.txt -d "$TARGET/wheels"
fi

cp deploy/INSTALL-OFFLINE.md "$TARGET/INSTALL-OFFLINE.md"
ARCHIVE="$DIST/$NAME.tar.gz"
tar -czf "$ARCHIVE" -C "$DIST" "$NAME"
echo "离线包：$ARCHIVE"
if [[ "${WITH_WHEELS:-0}" != "1" ]]; then
  echo "提示：未包含 wheel。联网机器上执行 WITH_WHEELS=1 scripts/build_offline_package.sh，或在内网准备同架构 PyPI 镜像。"
fi
