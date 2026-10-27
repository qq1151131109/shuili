# 离线安装与升级

适用：内网/等保环境，目标机器无法访问互联网。

## 1. 准备（联网机器）

```bash
cd platform
WITH_WHEELS=1 scripts/build_offline_package.sh
```

产物：`dist/reservoir-os-<版本>-<日期>.tar.gz`。wheel 与构建机器的操作系统/CPU 架构绑定；
若目标机器是麒麟/统信 ARM，请在同架构机器或容器中构建。信创环境还需替换为麒麟/统信
自带的 Python 与达梦/金仓驱动，本包不包含商业数据库驱动。

## 2. 安装（目标机器）

```bash
tar -xzf reservoir-os-*.tar.gz
cd reservoir-os-*/
python3 -m venv .venv
./.venv/bin/pip install --no-index --find-links wheels -r requirements.txt
cp .env.example .env
# 必须修改：JWT_SECRET、INGEST_API_KEY、数据库、CORS、短信/上报参数
# 生产建议：SEED_DEMO=0、ENABLE_API_DOCS=0、METRICS_TOKEN=<随机串>、COOKIE_SECURE=1（HTTPS）
./.venv/bin/python -m alembic upgrade head
./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8796
```

`SEED_DEMO=0` 可关闭演示数据。首次启动后访问 `http://<host>:8796`，用 `.env` 中的管理员账号登录。

浏览器只把访问令牌放在内存，刷新令牌走 HttpOnly Cookie；使用 HTTPS 时务必设置
`COOKIE_SECURE=1`。`ENABLE_API_DOCS` 默认跟随 `SEED_DEMO`，生产未显式开启时
`/docs`、`/redoc`、`/openapi.json` 不可访问。

### SL651 设备接入

```bash
./.venv/bin/python -m app.sl651_server --port 9500
```

该进程与 Web 服务共用数据库，必须等 Alembic 迁移完成后再启动。设备/网关通过 TCP
长连接发送 SL651 上行帧；HTTP 批量接入仍走 `POST /api/ingest/measurements`。

### 数据保留

```bash
# 先演练；默认只清理审计/叫应/接入批次，观测数据永久保留
./.venv/bin/python scripts/prune_data.py --dry-run
# 正式执行（示例：观测保留 5 年，日志保留 180/90 天）
./.venv/bin/python scripts/prune_data.py --measurements-days 1825 --force
```

建议用系统定时任务每天执行一次，并监控磁盘占用。`measurements-days` 小于 365 天会
破坏年度报表与整编依据，脚本要求显式加 `--force`。

## 3. 升级

1. 先备份：`scripts/backup.sh`
2. 解压新版本到新目录，复制旧 `.env` 与 `uploads`
3. `pip install --no-index --find-links wheels -r requirements.txt`
4. `alembic upgrade head`
5. 启动并检查 `/api/health`、总览、巡检、报表下载

## 4. 回滚

- 代码：切回上一版本目录
- 数据库：`scripts/restore.sh backups/<备份>.tar.gz --yes`（会覆盖当前数据）
- 升级前必须做一次恢复演练，确认备份可用

## 5. Docker Compose 部署

```bash
cd platform/deploy
cp ../.env.example .env   # 按生产要求修改
docker compose up -d --build
```

Compose 包含四个服务：

| 服务 | 作用 | 暴露端口 |
|---|---|---|
| `app` | Web/API 与 React 控制台 | `8796` |
| `db` | PostgreSQL 16 | 仅容器网络 |
| `sl651` | SL651 TCP 设备接入 | `9500` |
| `backup` | 每日 `pg_dump`，保留 `BACKUP_KEEP_DAYS` 天 | 无 |

备份文件位于 `backups` 卷。恢复时把 dump 拷出后使用 `pg_restore`，或使用非容器部署的
`scripts/restore.sh`。生产必须替换 `.env` 中的默认密码与 `JWT_SECRET`，并设置
`CORS_ORIGINS` 为实际域名；不要保留 `*`。

升级顺序：先 `docker compose exec app python -m alembic upgrade head`，再滚动重启
`app`/`sl651`；升级前确认当日备份已完成。
