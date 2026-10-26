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
# 修改 .env：JWT_SECRET、INGEST_API_KEY、数据库、CORS、短信/上报参数
./.venv/bin/python -m alembic upgrade head
./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8796
```

`SEED_DEMO=0` 可关闭演示数据。首次启动后访问 `http://<host>:8796`，用 `.env` 中的管理员账号登录。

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
