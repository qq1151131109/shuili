# 部署、备份与安全加固

- 版本：0.3.0
- 适用：单县/单库私有化、市级多库部署
- 原则：没有真实设备、摄像头、短信网关、省市平台接口时，相关能力保持“未配置/未接入”，不伪造数据与发送成功

---

## 1. 快速启动（SQLite，演示/单机）

```bash
cd platform
python3 -m venv .venv
./.venv/bin/pip install -r requirements.txt
cp .env.example .env
# 修改 JWT_SECRET、INGEST_API_KEY、管理员密码
./.venv/bin/python -m alembic upgrade head
./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8796
```

- 首次启动 `SEED_DEMO=1` 会写入青山水库演示数据；生产设 `SEED_DEMO=0`。
- `SEED_DEMO=0` 的空库会创建管理员账号（`BOOTSTRAP_ADMIN_USERNAME` + `ADMIN_PASSWORD`）；若设置 `BOOTSTRAP_SITE_CODE`/`BOOTSTRAP_SITE_NAME`，同时创建一个空水库，否则登录后在「首次使用：登记水库」页面创建。
- 浏览器访问 `http://<host>:8796`；React 控制台迁移期访问 `http://<host>:8796/console/`，旧原生后台仍保留在根路径。
- 健康检查：`GET /api/health`（返回 `status`/`database`/`version`）。
- 运行指标：`GET /metrics`（Prometheus 文本）；设置 `METRICS_TOKEN` 后需 `Authorization: Bearer <token>` 或 `?token=`。每个响应带 `X-Request-ID`、`X-Process-Time-Ms`；`ACCESS_LOG_JSON=1` 输出 JSON 访问日志。
- SQLite 只适合单实例；多 worker 会锁库，保持 `--workers 1`。

## 2. PostgreSQL（推荐生产）

```bash
createdb ros
export DATABASE_URL='postgresql+psycopg://ros:password@127.0.0.1:5432/ros'
./.venv/bin/python -m alembic upgrade head
USE_ALEMBIC=1 SEED_DEMO=0 ./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8796 --workers 2
```

迁移链：

1. `e28aebe024e3` 初始 16 表
2. `9b2fc3db650d` 新增堤防/危险源/应急资源/处置/资产/管护/档案/知识库/上报/流量曲线与新字段
3. `3255afbdb46c` 新增备件库存与运维/SLA 合同
4. `82eaee10a565` 新增仪器履历、数据质量标记、平台巡检计划/记录
5. `a1b2c3d4e5f6` 高级预警模型与测量唯一索引
6. `b2c3d4e5f6a7` 后台任务租约、旧用户站点范围回填（共 31 张业务表）

已有 SQLite 库升级：

```bash
./.venv/bin/python -m alembic stamp e28aebe024e3   # 仅当旧库结构与初始基线一致时
./.venv/bin/python -m alembic upgrade head
```

升级前先执行备份。生产不要使用 `stamp` 跳过未知结构。

## 3. Docker / Colima

```bash
cd platform
docker compose -f deploy/docker-compose.yml up -d --build
```

- Colima socket：`~/.colima/default/docker.sock`（按本机 Docker 配置设置 `DOCKER_HOST`）。
- compose 默认 PostgreSQL 16 + 应用，上传目录与备份目录使用 volume。
- 生产必须通过环境变量覆盖 compose 中的占位密码与 `JWT_SECRET`。
- 反向代理样例：`deploy/nginx.conf`（TLS、上传大小、安全响应头）。

## 3.1 React 控制台（迁移期）

后台新界面源码位于 `frontend/`，使用 React + TypeScript + Vite + Ant Design ProComponents + ECharts + React Leaflet。构建前端并发布到 FastAPI 静态目录：

```bash
cd platform
scripts/build_console.sh
```

构建流程会先执行 TypeScript 类型检查，再将干净产物写入 `app/static/console/`。FastAPI 以同源方式提供 `/console/`，前端使用 HashRouter，因此刷新 `#/overview`、`#/alarms` 等页面不依赖服务端 history fallback。前端依赖和临时构建目录不会进入 Docker/离线交付包；`app/static/console/` 会随平台静态资源交付。

React 控制台目前覆盖登录、会话恢复、水库切换、总览、预警、雨水情、安全监测和知识库；未迁移模块继续从根路径旧后台使用。迁移完成前不要删除旧 SPA、Service Worker、巡检离线队列或三维孪生授权逻辑。

React 构建不引入 CDN、远程字体或外部运行时资源，API 使用同源 `/api`，附件继续使用登录后的 `/uploads` Cookie 鉴权。上线前需在真实浏览器检查 CSP、资源 404、桌面/移动布局和站点切换数据隔离。

## 4. 备份与恢复

```bash
# 备份数据库 + uploads（默认不含 .env）
scripts/backup.sh
# 需要同时备份 .env（含密钥）时
INCLUDE_ENV=1 scripts/backup.sh

# 恢复会覆盖当前数据，必须显式确认
scripts/restore.sh backups/reservoir-os-YYYYmmdd-HHMMSS.tar.gz --yes
```

- PostgreSQL 备份依赖 `pg_dump` / `psql`。
- 恢复脚本会先保留当前 SQLite 文件的 `.before-restore.*` 副本。
- 每季度至少做一次恢复演练；备份文件应异机保存并加密。

## 5. 离线交付包

```bash
WITH_WHEELS=1 scripts/build_offline_package.sh
```

产物含源码、迁移、测试、部署脚本、`.env.example` 与 wheels。安装步骤见包内 `INSTALL-OFFLINE.md`。
wheel 与构建机器的操作系统/架构绑定；信创环境需在麒麟/统信同架构机器上构建，并替换为达梦/金仓驱动。

## 6. 安全加固清单

已实现：

- JWT HS256，`iat/exp` 使用 UTC；修改密码后旧令牌立即失效（`pwd` 版本声明）。
- PBKDF2-SHA256 60 万次迭代（旧哈希仍按原迭代次数校验）；密码最小长度 10 位，需字母+数字，弱密码拒绝。
- 连续登录失败 5 次锁定 15 分钟（可配）；失败/锁定写审计日志。
- 四角色 RBAC、按水库隔离；非管理员 `site_ids` 为空=无权；升级迁移会把旧空范围回填为全部现有水库，升级后请人工复核。
- 设备接入使用独立 `X-API-Key`；附件下载需登录（HttpOnly Cookie 或 Bearer）并校验水库范围。
- 写操作审计；CSP、nosniff、SAMEORIGIN、Referrer-Policy、Permissions-Policy；报表 HTML 自动转义。
- 图片上传校验、重编码去 EXIF、大小与像素上限；前端对照片/证书 URL 只允许 `/uploads/` 或 http(s)。
- 短信/企微/上报未配置时记 skipped，不伪造成功。
- `SEED_DEMO=0` 时检测到默认/过短 JWT、设备密钥或管理员密码会拒绝启动。
- 多实例部署使用 `service_leases` 租约，升级叫应/省报不会重复执行；健康检查数据库故障返回 HTTP 503。
- 数字孪生 iframe 只接收 5 分钟有效、仅限 `/api/twin/*` 的 scoped token，不再传递完整登录令牌；CSP 默认只允许 `http://127.0.0.1:8100` 作为 `frame-src`。

上线前必须完成：

- 修改所有默认密码与 `JWT_SECRET`、`INGEST_API_KEY`。
- `CORS_ORIGINS` 收敛到实际域名，禁止 `*`。
- 全站 HTTPS；反向代理关闭 TLS 1.0/1.1。
- 数据库、Redis（如引入）不暴露公网；最小权限账号。
- 关闭演示数据 `SEED_DEMO=0`；删除或停用演示账号。
- 配置日志轮转、磁盘与进程监控、NTP 时钟同步。
- 按项目要求开展等保测评与商用密码应用评估；本平台尚未取得测评报告。
- 信创适配（麒麟/统信、达梦/金仓、鲲鹏/飞腾）需在目标环境重新验证，不在当前交付范围。

## 7. 能力边界（部署时必须向客户说明）

| 能力 | 当前状态 | 激活条件 |
|---|---|---|
| SL651 HTTP/TCP 接入 | 已实现，模拟器验证 | 真实 RTU 需现场联调字段偏移与时区 |
| 视频监控/GB28181 | 未接入，仅资产登记 | 摄像头、WVP-GB28181-pro、ZLMediaKit |
| 水尺识别叠加 | 未接入平台 | 摄像头画面与识别服务 |
| 短信叫应 | 通用网关/阿里云已实现 | `SMS_*` / 阿里云参数 |
| 企微/钉钉叫应 | Webhook 已实现 | `ALARM_WEBHOOK_URL` |
| 省市平台上报 | 通用 HTTP + HMAC + 重试/对账 | 省级接口地址、密钥、字段映射；设置 `PROVINCE_REPORT_ENABLED=1` 后按 `PROVINCE_REPORT_INTERVAL_MINUTES` 自动上报，多 worker 时只在一个实例开启 |
| 洪水预报/预演 | 简化水量平衡，明确非调度依据 | 专业模型合作后替换 |
| 大模型助手 | 可选 OpenAI 兼容 + 本地 RAG | `LLM_*` |
| 等保/信创/检测报告 | 未完成 | 第三方测评与适配 |

## 8. 性能与容量

- 开发机基线（Apple M4 / SQLite / 单进程）：100k 点 5.25 s，约 19,043 点/秒；启用四类高级预警规则后 50k 点约 11,527 点/秒；2 分钟持续写入 199 万点零错误，p95 约 245 ms。条件与限制见 `docs/tech/PERFORMANCE.md`。
- 上述是短时峰值，不是生产容量或 SLA 承诺；SQLite 单实例仍建议按单库≤1 万测点/日规划，市级多库切 PostgreSQL。
- 批量接入脚本：`scripts/run_benchmark.sh`（自动起临时服务与库）；单条/批量通用客户端：`scripts/load_test.py`。
- SL651 TCP 压测脚本：`scripts/sl651_tcp_stress.py`（10 连接 × 20 帧）。
- 上线前必须做：PostgreSQL 同口径压测、72 小时浸泡、并发登录/报表/GIS 混合负载、磁盘写满与进程重启演练、备份恢复演练。
- 生产监控建议：抓取 `/metrics`，至少告警 `ros_database_up=0`、`ros_http_request_duration_seconds` p95 超阈值、`ros_ingest_points_total` 长时间无增长、`ros_open_alarms` 持续升高。

## 9. 升级与回滚

1. `scripts/backup.sh`
2. 新版本代码 + `alembic upgrade head`
3. 检查 `/api/health`、登录、总览、预警确认、巡检提交、报表下载
4. 异常时回滚代码，必要时 `scripts/restore.sh` 恢复数据库与 uploads

## 10. 常用环境变量

见 `platform/.env.example`。重点：

- `DATABASE_URL`、`USE_ALEMBIC`、`SEED_DEMO`
- `JWT_SECRET`、`INGEST_API_KEY`、`LOGIN_MAX_ATTEMPTS`、`PASSWORD_MIN_LENGTH`
- `CORS_ORIGINS`、`UPLOAD_DIR`、`MAX_UPLOAD_MB`
- `ALARM_WEBHOOK_*`、`SMS_*`、`ALIYUN_SMS_*`
- `ALARM_ESCALATE_MINUTES`、`ALARM_ESCALATE_MAX`、`ALARM_ESCALATE_INTERVAL_SECONDS`
- `METRICS_TOKEN`、`ACCESS_LOG_JSON`
- `LLM_*`
- `PROVINCE_REPORT_*`
