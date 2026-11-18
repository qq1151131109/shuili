# 部署、备份与安全加固

- 版本：0.3.0
- 适用：单县/单库私有化、市级多库部署
- 原则：没有真实设备、摄像头、短信网关、省市平台接口时，相关能力保持“未配置/未接入”，不伪造数据与发送成功

---

## 1. 快速启动（SQLite，演示/单机）

推荐从仓库根使用 Makefile：

```bash
make setup        # 建根 .venv 并安装前后端依赖
make dev          # 127.0.0.1:8796 启动（SEED_DEMO=1 演示库）
```

等价的原始命令：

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
- 演示模式（`SEED_DEMO=1`）默认启动**演示心跳**（`DEMO_HEARTBEAT_MINUTES`，默认 5 分钟）：按采样间隔补齐演示站点观测并刷新在线状态，避免演示约 20 分钟后全部判离线；生产 `SEED_DEMO=0` 不启动。
- `SEED_DEMO=0` 的空库会创建管理员账号（`BOOTSTRAP_ADMIN_USERNAME` + `ADMIN_PASSWORD`）；若设置 `BOOTSTRAP_SITE_CODE`/`BOOTSTRAP_SITE_NAME`，同时创建一个空水库，否则登录后在「首次使用：登记水库」页面创建。
- 浏览器访问 `http://<host>:8796`，根路径即 React 控制台（旧原生 SPA 已随 0fc33de/d8bf34c 归档删除）；`/console/` 仍可访问同一控制台。控制台未构建时根路径返回 503 并提示先运行 `make build`。
- 健康检查：`GET /api/health`（返回 `status`/`database`/`version`）。
- 运行指标：`GET /metrics` 或 `/api/metrics`（Prometheus 文本）。设置 `METRICS_TOKEN` 后需 `Authorization: Bearer <token>` 或 `?token=`；**未设置令牌时，生产（`SEED_DEMO=0`）默认拒绝访问，仅演示库开放**。每个响应带 `X-Request-ID`、`X-Process-Time-Ms`；`ACCESS_LOG_JSON=1` 输出 JSON 访问日志。
- API 文档 `/docs`、`/redoc`、`/openapi.json` 默认跟随 `SEED_DEMO`（演示开、生产关），可用 `ENABLE_API_DOCS` 显式控制。
- SQLite 只适合单实例；多 worker 会锁库，保持 `--workers 1`。

## 2. PostgreSQL（推荐生产）

```bash
createdb ros
export DATABASE_URL='postgresql+psycopg://ros:password@127.0.0.1:5432/ros'
./.venv/bin/python -m alembic upgrade head
USE_ALEMBIC=1 SEED_DEMO=0 ./.venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8796 --workers 2
```

迁移链（共 31 个版本，69 张业务表，SQLite/PostgreSQL 兼容）：

1. `e28aebe024e3` 初始 16 表
2. `9b2fc3db650d` 堤防/危险源/应急资源/处置/资产/管护/档案/知识库/上报/流量曲线
3. `3255afbdb46c` 备件库存与运维/SLA 合同
4. `82eaee10a565` 仪器履历、数据质量标记、平台巡检计划/记录
5. `a1b2c3d4e5f6` 高级预警模型与测量唯一索引
6. `b2c3d4e5f6a7` 后台任务租约、旧用户站点范围回填
7. `c3d4e5f6a7b8` 资产全生命周期、测站台账、资产文档
8. `d4e5f6a7b8c9` Agent 会话/技能包/MCP 服务
9. `cf1257bbbae6` 视频水尺通道、标定与读数
10. `b7c1d2e3f4a5` 视频通道离线预览
11. `d5e6f7a8b9c0` 降雨预报
12. `e6f7a8b9c0d1` 库容曲线与预报运行
13. `f8a9b0c1d2e3` 闸门启闭与视频测量关联
14. `b2c3d4e5f6a8` 气象拉取状态
15. `c9d0e1f2a3b4` 调度指令、值班交接与档案附件
16. `d0e1f2a3b4c5` 应急响应事件
17. `e1f2a3b4c5d6` 预报参数与率定曲线（`forecast_parameters` 表、泄流曲线闸门站与点列）
18. `f2a3b4c5d6e7` 兴利调度（年度供水计划、放水台账、生态流量核定）
19. `a3b4c5d6e7f8` 危险源可能性/后果必填、预警关闭人、预报人工修正留痕
20. `b4c5d6e7f8a9` 大坝安全断面与测点归属
21. `c1d2e3f4a5b6` 闸门运行记录（票号、监护人、操作历时、遥测对账字段）
22. `b5c6d7e8f9a0` 考核评价指标、人工评分与期间快照
23. `c6d7e8f9a0b1` 督查/病险/降等报废/白蚁/入侵/溃坝专题表
24. `d7e8f9a0b1c2` 白蚁点位装置状态与危害等级拆分
25. `c2d3e4f5a6b7` 调度开闸下游通知对象
26. `d3e4f5a6b7c8` 周期养护计划
27. `e4f5a6b7c8d9` 巡检补录双时间戳与三项防伪标记
28. `f9a0b1c2d3e4` 测站几何（管口/管底高程、闸门坎高程/门高/净宽/最大开高）与量水堰台账
29. `b7c8d9e0f1a2` GNSS 变形网（基点/监测点角色、天线高）
30. `d8e9f0a1b2c3` 派生量小时快照（`derived_snapshots`）
31. `e9f0a1b2c3d4` 闸门流量系数

已有 SQLite 库升级：

```bash
./.venv/bin/python -m alembic stamp e28aebe024e3   # 仅当旧库结构与初始基线一致时
./.venv/bin/python -m alembic upgrade head
```

升级前先执行备份。生产不要使用 `stamp` 跳过未知结构。设置 `USE_ALEMBIC=1` 时服务启动会自动执行 `alembic upgrade head`（compose 部署默认开启）。

## 3. Docker / Colima

```bash
cd platform
docker compose -f deploy/docker-compose.yml up -d --build
```

- Colima socket：`~/.colima/default/docker.sock`（按本机 Docker 配置设置 `DOCKER_HOST`）。
- compose 共 4 个服务：
  - `db`：PostgreSQL 16-alpine；
  - `app`：Web 服务（`USE_ALEMBIC=1` 启动自动迁移，`SEED_DEMO=0`、`ENABLE_API_DOCS=0`），对外端口 `${APP_PORT:-8796}:8796`；
  - `sl651`：SL651 TCP 设备接入独立进程（`python -m app.sl651_server`），对外端口 `${SL651_TCP_PORT:-9500}:9500`，**现场 RTU/网关需能访问该端口**；
  - `backup`：每日 `pg_dump -Fc` 备份 sidecar，按 `BACKUP_KEEP_DAYS`（默认 14）清理，产物写入 `backups` volume。
- 上传目录与备份目录使用 volume。
- 生产必须通过环境变量覆盖 compose 中的占位密码与 `JWT_SECRET`。
- 反向代理样例：`deploy/nginx.conf`（TLS、上传大小、安全响应头）。

## 3.1 React 控制台与三维孪生

后台界面源码位于 `frontend/`，使用 React + TypeScript + Vite + Ant Design 5 + ECharts + React Leaflet（首屏不引入 ECharts/ProComponents）：

```bash
make build    # 等价于 cd platform/frontend && npm run build
```

构建流程会先执行 TypeScript 类型检查，再将干净产物写入 `app/static/console/`。根路径与 `/console/` 同源提供控制台，前端使用 HashRouter，因此刷新 `#/overview`、`#/alarms` 等页面不依赖服务端 history fallback。旧原生 SPA 已移除；`sw.js`/`manifest.webmanifest` 提供离线壳：预缓存入口与 `app/static/console/.vite/manifest.json` 构建清单内的全部 JS/CSS（含懒加载页面），带 hash 产物命中缓存即返回；离线冷启动依赖该清单存在，打包/交付不要剔除它。业务数据始终走实时 API。前端依赖和临时构建目录不会进入 Docker/离线交付包；`app/static/console/`（含 `.vite/manifest.json`）会随平台静态资源交付。

三维孪生作为同源平台应用运行在 `/twin-app/`：

```bash
make twin     # 构建到 platform/app/static/twin/，并生成合成底板 static/twin-assets/（3DGS 点云 + 3D Tiles 瓦片）
```

未构建时访问 `/twin-app/` 返回 503 并提示先运行 `make twin`。孪生 iframe 使用 5 分钟有效、仅限 `/api/twin/*` 的 scoped token（见第 6 节），iframe 允许来源由 `TWIN_FRAME_ORIGINS` 控制（默认 `http://127.0.0.1:8100`）。

另有独立的离线 Cesium 视觉预览（非业务孪生）：

```bash
make cesium-preview   # 构建到 platform/app/static/cesium-preview/（约 56MB 地形与影像资源）
```

包含 `/cesium-preview/`（合成场景）与 `/cesium-preview/real.html`（瑞士罗桑大坝，swissALTI3D 0.5 m + SWISSIMAGE 10 cm 公开数据，页面常驻 swisstopo 署名）两个入口；构建与运行均不联网、不显示实时业务读数。真实数据页启动时按 GPU `MAX_TEXTURE_SIZE` 自动降低影像纹理，4096/2048 显卡也能打开。资源随静态目录交付，目标机无需 Node 环境。

React 构建不引入 CDN、远程字体或外部运行时资源，API 使用同源 `/api`，附件使用作用域附件 Cookie 鉴权。上线前需在真实浏览器检查 CSP、资源 404 和站点切换数据隔离。

## 3.2 认证与会话

- 登录后访问令牌只保存在前端内存，不写 localStorage；刷新令牌 `ros_refresh` 为 HttpOnly Cookie（`path=/api/auth`，有效期 `REFRESH_TOKEN_DAYS`，默认 7 天），前端用 `POST /api/auth/refresh` 静默换发新访问令牌（`JWT_EXPIRE_MINUTES`，默认 60 分钟）。
- 附件下载使用作用域 Cookie `ros_upload`（`path=/uploads`，12 小时）；HTTPS 部署必须设置 `COOKIE_SECURE=1`。
- 修改密码后旧访问令牌立即失效（`pwd` 版本声明）；登出会清除上述 Cookie。

## 4. 备份与恢复

```bash
# 备份数据库 + uploads（默认不含 .env）
scripts/backup.sh        # 或仓库根 make backup
# 需要同时备份 .env（含密钥）时
INCLUDE_ENV=1 scripts/backup.sh

# 恢复会覆盖当前数据，必须显式确认
scripts/restore.sh backups/reservoir-os-YYYYmmdd-HHMMSS.tar.gz --yes
```

- PostgreSQL 备份依赖 `pg_dump` / `psql`；compose 部署另有每日自动备份 sidecar（见第 3 节）。
- 恢复脚本会先保留当前 SQLite 文件的 `.before-restore.*` 副本。
- 日志与批次表按保留策略清理：`scripts/prune_data.py`（仓库根 `make prune` 先做 dry-run；默认不删观测数据）。
- 每季度至少做一次恢复演练；备份文件应异机保存并加密。

## 5. 离线交付包

```bash
WITH_WHEELS=1 scripts/build_offline_package.sh
```

打包整个 `platform/`（排除 `.venv`、数据库、`uploads`、`backups`、`node_modules`、`dist`、`.env` 等），因此会一并带上已构建的前端与三维静态产物：控制台 `app/static/console/`、孪生 `app/static/twin/` 与 `twin-assets/`、Cesium 预览 `app/static/cesium-preview/`（约 56MB），不含 wheels 时包体约 60MB 量级。安装步骤见包内 `INSTALL-OFFLINE.md`；目标机不需要 Node 环境。若修改了前端或三维源码，需先在构建机执行 `make build`、`make twin`、`make cesium-preview` 再打包。

wheel 与构建机器的操作系统/架构绑定；信创环境需在麒麟/统信同架构机器上构建，并替换为达梦/金仓驱动。

## 6. 安全加固清单

已实现：

- JWT HS256，`iat/exp` 使用 UTC；修改密码后旧令牌立即失效（`pwd` 版本声明）。访问令牌仅存内存，刷新走 HttpOnly Cookie（见 3.2 节）。
- PBKDF2-SHA256 60 万次迭代（旧哈希仍按原迭代次数校验）；密码最小长度 10 位，需字母+数字，弱密码拒绝。
- 连续登录失败 5 次锁定 15 分钟（可配）；失败/锁定写审计日志。
- 四角色 RBAC、按水库隔离；非管理员 `site_ids` 为空=无权；升级迁移会把旧空范围回填为全部现有水库，升级后请人工复核。
- 设备接入使用独立 `X-API-Key`，可选 `INGEST_SITE_KEYS` **一库一钥**（JSON 映射，按库密钥只能写入指定水库，测站编码跨库重复时失败关闭 409）；附件下载需登录（作用域 Cookie 或 Bearer）并校验水库范围。
- 写操作审计；CSP、nosniff、SAMEORIGIN、Referrer-Policy、Permissions-Policy；报表 HTML 自动转义。
- 图片上传校验、重编码去 EXIF、大小与像素上限；前端对照片/证书 URL 只允许 `/uploads/` 或 http(s)。
- 短信/企微/语音/上报未配置时记 skipped，不伪造成功。
- `SEED_DEMO=0` 时启动自检：检测到默认/过短 JWT、设备密钥、默认管理员密码或 `CORS_ORIGINS=*` 任一项都会拒绝启动。
- 多实例部署使用 `service_leases` 租约，省报上报、升级叫应与自动预报任务（`forecast_job`）不会重复执行；健康检查数据库故障返回 HTTP 503。
- 周期养护后台任务**默认开启**（`MAINTENANCE_JOB_ENABLED=1`，60 分钟一轮）：到期计划自动生成养护工单并推进下一周期，只生成工单、不发通知、不代替现场作业与验收；现场不需要时显式设为 `0`。
- 数字孪生 iframe 只接收 5 分钟有效、仅限 `/api/twin/*` 的 scoped token，不传递完整登录令牌；CSP `frame-src` 由 `TWIN_FRAME_ORIGINS` 控制，默认只允许 `http://127.0.0.1:8100`。

上线前必须完成：

- 修改所有默认密码与 `JWT_SECRET`、`INGEST_API_KEY`。
- `CORS_ORIGINS` 收敛到实际域名，禁止 `*`（自检已强制）。
- 全站 HTTPS，并设置 `COOKIE_SECURE=1`；反向代理关闭 TLS 1.0/1.1。
- 数据库不暴露公网；最小权限账号。
- 关闭演示数据 `SEED_DEMO=0`；删除或停用演示账号；确认 `METRICS_TOKEN` 已设置（否则 `/metrics` 拒绝访问）。
- 若无授权气象源，确认 `WEATHER_PROVIDER=none`、`FORECAST_JOB_ENABLED=false`（见第 7 节）。
- 配置日志轮转、磁盘与进程监控、NTP 时钟同步。
- 按项目要求开展等保测评与商用密码应用评估；本平台尚未取得测评报告。
- 信创适配（麒麟/统信、达梦/金仓、鲲鹏/飞腾）需在目标环境重新验证，不在当前交付范围。

## 7. 能力边界（部署时必须向客户说明）

| 能力 | 当前状态 | 激活条件 |
|---|---|---|
| SL651 HTTP/TCP 接入 | 已实现，模拟器验证；TCP 为独立进程（默认 9500，compose 已编排） | 真实 RTU 需现场联调字段偏移与时区 |
| 视频水尺识别复核 | 平台侧已接入：通道台账、水尺标定、识别留痕、人工复核、视频水位预警；演示视频与 4 个标定点可用 | 识别由独立 gauge 服务承担（`GAUGE_SERVICE_URL`，默认 `127.0.0.1:8765`，`make gauge` 启动）；真实摄像头画面需现场联调 |
| 视频平台（GB28181/WVP） | 未接入实时播放/云台；已支持通道登记、离线样例预览与接入状态展示 | `GB28181_WVP_*` 配置 + WVP-GB28181-pro、ZLMediaKit 与现场摄像头 |
| 短信叫应 | 通用网关/阿里云已实现 | `SMS_*` / 阿里云参数 |
| 语音电话叫应 | 通用 HTTP 网关已实现（generic） | `VOICE_*` |
| 企微/钉钉叫应 | Webhook 已实现 | `ALARM_WEBHOOK_URL` |
| 气象预报源 | 演示库默认 Open-Meteo（境外免费联调源、非商业用途）；生产默认 `none` | `WEATHER_PROVIDER`；**生产必须替换为气象部门或授权服务** |
| 自动预报任务 | 演示库默认开启（拉气象→算水位→留痕→同步预报预警，默认 30 分钟一轮） | `FORECAST_JOB_ENABLED`；生产无授权气象源时保持关闭 |
| 省市平台上报 | 通用 HTTP + HMAC + 重试/对账 | 省级接口地址、密钥、字段映射；设置 `PROVINCE_REPORT_ENABLED=1` 后按 `PROVINCE_REPORT_INTERVAL_MINUTES` 自动上报，多 worker 时只在一个实例开启 |
| 洪水预报/预演 | 简化水量平衡 + 库容/泄流曲线、入库反推与精度评估，明确非调度依据 | 专业模型合作后替换 |
| 大模型助手 | 可选 OpenAI 兼容 + 本地 RAG | `LLM_*` |
| 等保/信创/检测报告 | 未完成 | 第三方测评与适配 |

## 8. 性能与容量

- 开发机基线（Apple M4 / SQLite / 单进程）：100k 点 5.25 s，约 19,043 点/秒；启用四类高级预警规则后 50k 点约 11,527 点/秒；2 分钟持续写入 199 万点零错误，p95 约 245 ms。条件与限制见仓库根 `docs/tech/PERFORMANCE.md`。
- 上述是短时峰值，不是生产容量或 SLA 承诺；SQLite 单实例仍建议按单库≤1 万测点/日规划，市级多库切 PostgreSQL（PostgreSQL 4 worker × 50 并发、100k 点与 60 秒持续写入基准已完成，见同一文档）。
- 批量接入脚本：`scripts/run_benchmark.sh`（自动起临时服务与库）；单条/批量通用客户端：`scripts/load_test.py`。
- SL651 TCP 压测脚本：`scripts/sl651_tcp_stress.py`（10 连接 × 20 帧）。
- 上线前必须做：72 小时浸泡、并发登录/报表/GIS 混合负载、磁盘写满与进程重启演练、备份恢复演练（PostgreSQL 同口径压测已完成）。
- 生产监控建议：抓取 `/metrics`，至少告警 `ros_database_up=0`、`ros_http_request_duration_seconds` p95 超阈值、`ros_ingest_points_total` 长时间无增长、`ros_open_alarms` 持续升高。

## 9. 升级与回滚

1. `scripts/backup.sh`
2. 新版本代码 + `alembic upgrade head`
3. 检查 `/api/health`、登录、总览、预警确认、巡检提交、报表下载
4. 异常时回滚代码，必要时 `scripts/restore.sh` 恢复数据库与 uploads

## 10. 常用命令（仓库根 Makefile）

| 命令 | 作用 |
|---|---|
| `make setup` / `make dev` | 安装依赖 / 启动平台（默认 8796，`PORT=` 可改） |
| `make build` / `make twin` | 构建 React 控制台 / 三维孪生产物（含合成 3DGS 与 3D Tiles 底板） |
| `make cesium-preview` | 构建离线 Cesium 视觉预览与真实公开数据大屏（`/cesium-preview/`） |
| `make typecheck` / `make lint` | 前端 TypeScript 检查 / ESLint |
| `make test` / `make test-frontend` | 后端 pytest / 前端 Vitest |
| `make demo-data` | 重建演示库最近 30 天观测、运行记录与专题演示数据（仅演示库；只刷 24 小时可单跑 `scripts/refresh_demo.py --no-history`） |
| `make demo-multi-site` | 增加 2 座演示水库，用于县市多库总览（仅演示库） |
| `make demo` / `make gauge` | 网页演示（8795）/ 水尺识别服务（8765） |
| `make backup` / `make prune` | 备份数据库与附件 / 按保留策略清理日志（dry-run） |
| `make lock-deps` | 生成 `requirements.lock`（可复现构建） |
| `make check-external` | 检查语音/GB28181/证据窗口配置是否就绪（不联网） |

## 11. 常用环境变量

完整清单见 `platform/.env.example`（与本节一一对应）。重点：

- `.env` 加载：启动时自动读取 `platform/.env`（`make dev` 与直接 uvicorn 都生效）；已有真实环境变量优先，含 `replace`/`example`/`please` 等占位字样的值按未配置跳过。用 `PLATFORM_ENV_FILE=<路径>` 指定其他文件，显式设为空串则完全禁用（测试用）。

- 基础：`DATABASE_URL`、`USE_ALEMBIC`、`SEED_DEMO`、`TIMEZONE`、`APP_VERSION`
- 认证与会话：`JWT_SECRET`、`JWT_EXPIRE_MINUTES`、`REFRESH_TOKEN_DAYS`、`COOKIE_SECURE`、`LOGIN_MAX_ATTEMPTS`、`PASSWORD_MIN_LENGTH`
- 设备接入：`INGEST_API_KEY`、`INGEST_SITE_KEYS`（一库一钥，JSON 映射）、`SL651_TCP_HOST`、`SL651_TCP_PORT`（默认 9500）
- 气象与自动预报：`WEATHER_PROVIDER`（none/open-meteo）、`WEATHER_API_BASE`、`WEATHER_TIMEOUT_SECONDS`、`WEATHER_CACHE_MINUTES`、`FORECAST_JOB_ENABLED`、`FORECAST_JOB_INTERVAL_MINUTES`、`FORECAST_JOB_INITIAL_DELAY_SECONDS`、`FORECAST_RUN_MIN_INTERVAL_MINUTES`、`WEATHER_AUTO_FETCH`、`FORECAST_AUTO_WARNING`
- 后台任务：`DEMO_HEARTBEAT_MINUTES`（演示心跳，演示库默认 5 分钟、生产 0 不启动）、`MAINTENANCE_JOB_ENABLED`（周期养护自动工单，默认开启）、`MAINTENANCE_JOB_INTERVAL_MINUTES`（默认 60）
- 视频与孪生：`GB28181_WVP_URL/USERNAME/PASSWORD`、`GAUGE_SERVICE_URL`、`GAUGE_SERVICE_TIMEOUT_SECONDS`、`TWIN_FRAME_ORIGINS`
- 叫应通道：`ALARM_WEBHOOK_*`、`SMS_*`、`ALIYUN_SMS_*`、`VOICE_*`、`ALARM_NOTIFY_*`、`ALARM_ESCALATE_*`、`ALARM_EVAL_MAX_AGE_HOURS`
- 可观测与安全：`METRICS_TOKEN`、`ACCESS_LOG_JSON`、`ENABLE_API_DOCS`、`CORS_ORIGINS`
- 其他：`UPLOAD_DIR`、`MAX_UPLOAD_MB`、`LLM_*`、`PROVINCE_REPORT_*`
