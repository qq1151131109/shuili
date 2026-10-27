SHELL := /bin/bash
PY := $(CURDIR)/.venv/bin/python
NPM ?= npm
PORT ?= 8796

.DEFAULT_GOAL := help
.PHONY: help setup dev build typecheck test demo-data demo gauge backup

help:
	@echo "水库管理平台常用命令"
	@echo ""
	@echo "  make setup      安装后端与前端依赖（首次）"
	@echo "  make dev        启动平台（默认 127.0.0.1:8796）"
	@echo "  make build      构建 React 控制台到 platform/app/static/console/"
	@echo "  make typecheck  前端 TypeScript 检查"
	@echo "  make test       运行后端 pytest"
	@echo "  make demo-data  刷新演示库的水位/雨量/在线状态（仅演示）"
	@echo "  make demo       启动网页演示 demos/web-demo（8795）"
	@echo "  make gauge      启动水尺识别 Demo（8765）"
	@echo "  make backup     备份平台数据库与上传附件"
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

typecheck:
	cd platform/frontend && $(NPM) run typecheck

test:
	cd platform && $(PY) -m pytest -q

demo-data:
	cd platform && $(PY) scripts/refresh_demo.py

demo:
	python3 -m http.server 8795 --bind 127.0.0.1 --directory demos/web-demo

gauge:
	cd gauge && $(PY) -m uvicorn server:app --host 127.0.0.1 --port 8765

backup:
	cd platform && ./scripts/backup.sh
