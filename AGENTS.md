# 项目协作约定

## 仓库定位与目录

- 主产品是 `platform/`：水库管理平台（FastAPI + React 控制台），可离线交付；根 `README.md` 是产品门面。
- `gauge/` 是独立水尺识别 Demo；`demos/reservoir-twin/` 是 TvT.js 三维插件；`demos/web-demo/` 是纯前端大屏；`docs/` 存方案、验收与市场调研；`ue-project/`、`ue-assets/`、`visual-pilot/` 是历史技术底稿。
- `platform/` 同时是 Docker 构建上下文、离线包、备份脚本和 CI 的工作目录；没有完整迁移验证前，不要把它铺平到仓库根目录。

## 常用命令

根 `Makefile` 是统一入口：

- `make setup` 安装依赖；`make dev` 启动平台（8796）；`make build` 构建控制台；`make typecheck`；`make test`；`make demo`（8795）；`make gauge`（8765）；`make backup`。
- Python 虚拟环境在根 `.venv`；后端测试等价于 `cd platform && ../.venv/bin/python -m pytest -q`。
- 前端脚本在 `platform/frontend/`：`npm run typecheck`、`npm run build`（含 `tsc --noEmit`）。
- CI 在 `.github/workflows/ci.yml`，含 unit、frontend、browser 三个 job；提交前至少跑 typecheck 与 pytest，改前端再跑 build。

## 平台后台前端

- 新后台使用 React + TypeScript + Vite + Ant Design ProComponents + ECharts + React Leaflet，源码位于 `platform/frontend/`。
- 构建产物发布到 `platform/app/static/console/`；React 控制台已转正为 `/`，旧 SPA 归档在 `/legacy/`。在 React 巡检补齐扫码、定位、离线照片前，`/legacy/`、旧离线队列、GIS、三维孪生和 PWA 不得物理删除。
- 页面组件按 `layouts/`、`pages/`、`components/`、`api/`、`auth/`、`sites/`、`types/` 和 `theme/` 分层；业务页面不得直接拼接全局 HTML 或复用旧 SPA 的 `innerHTML` 渲染器。
- 所有业务数据必须通过 FastAPI API 获取；不得在 React 页面伪造实时水情、预警或监测数据。未接入、示意、无数据和请求失败必须分别表达。
- 保留现有 JWT Bearer、`ros_upload` HttpOnly 附件 Cookie、水库可见范围、RBAC、Asia/Shanghai 业务时间和 `/api` 错误语义。401 清理 React 会话，站点切换必须清理站点级查询缓存。
- 三维孪生继续使用 scoped token 和 `ros:twin-ready`/`ros:auth` postMessage 协议，不能把完整登录 token 放进 iframe URL 或存入 iframe 存储。
- 巡检照片、扫码、定位、离线队列和 `client_uuid` 幂等必须保留；迁移时兼容 `ros_inspection_queue_v1` 与 `ros_inspection_cache_v1`，不得丢弃未同步记录。
- 预报页面必须明确标注“非专业洪水预报、不得作为调度依据”；省市上报、短信和企微未配置时只能显示未配置/未发送，不能伪造成功。
- 不引入 CDN、远程字体、远程图标或运行时外链；静态资源必须能随离线包交付并符合 CSP。API 和附件使用同源绝对路径。
- Vite 使用 `/console/` base 和 HashRouter，避免当前 FastAPI 静态服务没有 history fallback 的问题。构建必须经过类型检查；浏览器验收需覆盖桌面和 `390×844` 移动视口。

## 平台后端与数据

- 默认 SQLite（`platform/platform.db`），生产 `DATABASE_URL` 指向 PostgreSQL；不要提交数据库、uploads、backups、dist、.env。
- 演示数据由 `SEED_DEMO=1` 默认生成，默认账号 `admin/admin123` 仅本地演示；生产必须 `SEED_DEMO=0` 并修改密码与 `JWT_SECRET`。
- 真实 RTU、视频、短信/企微、省市上报未配置时只能显示“未接入/未配置”，不得返回假数据或伪造发送成功。
- 单机性能基线不等于生产容量承诺；涉及并发、连接池、时序分区的改动先看 `docs/tech/PERFORMANCE.md`。

## 已知技术债（2026-10 复核，改相关模块前先确认是否已修）

- `platform/app/services/ingest.py` 接入仍是先查后插，无 `ON CONFLICT`；真实 RTU 重传可能 500。
- `platform/app/api/twin.py` 逐站查询（N+1）；`platform/app/db.py` 未配 PostgreSQL 连接池。
- JWT 仍存 `localStorage`（`platform/frontend/src/auth/AuthProvider.tsx`）。
- React 巡检页仍缺扫码、定位、离线照片与 `create_hazard` 绑定；旧 SPA 有，删旧入口前必须逐项补齐。
- 孪生 iframe 在 1600×900 下约 630px，会触发 `max-height:640px` 手机断点。
- 这些是待修项，不要当成已实现能力对外承诺。

## 文档与验收

- 动手前先读：`README.md`、`platform/README.md`、`docs/tech/IMPLEMENTATION-STATUS.md`、`docs/tech/PERFORMANCE.md`、`platform/docs/tech/DEPLOYMENT.md`。
- 演示与销售口径：`docs/tech/2026-10-27-演示版功能补齐清单.md`、`docs/market/2026-10-27-产品价值主张与销售话术.md`。
- `docs/market/attachments/` 是含第三方与联系人信息的原始招投标附件，保持本地且已被 gitignore；`reference/` 同理，不要提交或外传。
- 视觉验收必须在真实浏览器完成，覆盖桌面与 `390×844`；静态检查和尺寸模拟不能代替观感，不捏造根因。
- 回复保持中文。
- Docker 使用 Colima，socket 为 `~/.colima/default/docker.sock`。
- 完成后直接提交/合入 `main`，不停在功能分支；**push 需明确授权**。
