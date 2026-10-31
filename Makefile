SHELL := /bin/bash
PY := $(CURDIR)/.venv/bin/python
NPM ?= npm
PORT ?= 8796

.DEFAULT_GOAL := help
.PHONY: help setup dev build twin twin-assets cesium-preview typecheck lint test test-frontend demo-data demo gauge backup prune lock-deps check-external

help:
	@echo "水库管理平台常用命令"
	@echo ""
	@echo "  make setup      安装后端与前端依赖（首次）"
	@echo "  make dev        启动平台（默认 127.0.0.1:8796）"
	@echo "  make build      构建 React 控制台到 platform/app/static/console/"
	@echo "  make twin       构建数字孪生静态产物（含合成 3DGS / 3D Tiles 底板）"
	@echo "  make cesium-preview  构建离线 Cesium 水库视觉预览"
	@echo "  make aukerman-preview 构建公开无人机实景小水库预览"
	@echo "  make detroit-preview 构建 USACE 航拍视频重建的底特律大坝预览"
	@echo "  make typecheck  前端 TypeScript 检查"
	@echo "  make lint       前端 ESLint"
	@echo "  make test       运行后端 pytest"
	@echo "  make test-frontend 运行前端 Vitest"
	@echo "  make demo-data  重建演示库最近 30 天观测、运行记录与专题演示数据（仅演示）"
	@echo "  make demo-multi-site 增加 2 座演示水库，用于多库总览（仅演示）"
	@echo "  make demo       启动网页演示 demos/web-demo（8795）"
	@echo "  make gauge      启动水尺识别 Demo（8765）"
	@echo "  make backup     备份平台数据库与上传附件"
	@echo "  make prune      按保留策略清理日志（默认不删观测数据）"
	@echo "  make lock-deps  生成 platform/requirements.lock（直接依赖精确版本）"
	@echo "  make check-external 检查语音/GB28181/证据窗口配置是否就绪（不联网）"
	@echo ""
	@echo "变量：PORT=8796 可改平台端口"

$(PY):
	python3 -m venv .venv

setup: $(PY)
	$(PY) -m pip install -r platform/requirements-dev.txt
	cd platform/frontend && $(NPM) ci

dev:
	cd platform && $(PY) -m uvicorn app.main:app --reload --host 127.0.0.1 --port $(PORT)

build:
	cd platform/frontend && $(NPM) run build

twin-assets:
	node demos/reservoir-twin/scripts/build-splat.mjs
	node demos/reservoir-twin/scripts/build-tiles.mjs

twin: twin-assets
	node demos/reservoir-twin/scripts/build-app.mjs

cesium-preview:
	cd demos/cesium-preview && $(NPM) ci && $(NPM) run build

aukerman-preview:
	cd demos/aukerman-preview && $(NPM) ci && $(NPM) run build

detroit-preview:
	cd demos/detroit-preview && $(NPM) ci && $(NPM) run build

typecheck:
	cd platform/frontend && $(NPM) run typecheck

lint:
	cd platform/frontend && $(NPM) run lint

test:
	cd platform && $(PY) -m pytest -q

test-frontend:
	cd platform/frontend && $(NPM) run test

demo-data:
	cd platform && $(PY) scripts/refresh_demo.py
	cd platform && $(PY) scripts/seed_appendix_demo.py
	cd platform && $(PY) scripts/seed_demo_full.py

demo-multi-site:
	cd platform && $(PY) scripts/seed_multi_site_demo.py

demo:
	python3 -m http.server 8795 --bind 127.0.0.1 --directory demos/web-demo

gauge:
	cd gauge && $(PY) -m uvicorn server:app --host 127.0.0.1 --port 8765

backup:
	cd platform && ./scripts/backup.sh

prune:
	cd platform && $(PY) scripts/prune_data.py --dry-run

lock-deps:
	cd platform && $(PY) scripts/lock_deps.py

check-external:
	cd platform && $(PY) scripts/check_external_config.py --env-file .env
