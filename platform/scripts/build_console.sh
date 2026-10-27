#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR=$(cd "$(dirname "$0")/.." && pwd)
FRONTEND_DIR="$ROOT_DIR/frontend"
TARGET_DIR="$ROOT_DIR/app/static/console"

cd "$FRONTEND_DIR"
npm run typecheck
rm -rf "$TARGET_DIR"
npm run build
printf 'React 控制台已发布到 %s\n' "$TARGET_DIR"
