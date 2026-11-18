# 项目协作约定

## 仓库定位与目录

- 主产品是 `platform/`：水库管理平台（FastAPI + React 控制台），可离线交付；根 `README.md` 是产品门面。
- `gauge/` 是独立水尺识别 Demo；`demos/reservoir-twin/` 是 TvT.js 三维插件；`demos/web-demo/` 是纯前端大屏；`demos/cesium-preview/` 是离线 Cesium 视觉预览与真实公开数据大屏（`make cesium-preview` 产物发布到 `platform/app/static/cesium-preview/`）；`docs/` 存方案、验收与市场调研；`ue-project/`、`ue-assets/`、`visual-pilot/` 是历史技术底稿。
- `platform/` 同时是 Docker 构建上下文、离线包、备份脚本和 CI 的工作目录；没有完整迁移验证前，不要把它铺平到仓库根目录。

## 常用命令

根 `Makefile` 是统一入口：

- `make setup` 安装依赖；`make dev` 启动平台（8796）；`make build` 构建控制台；`make twin` 构建三维孪生到 `platform/app/static/twin/`；`make typecheck`；`make test`；`make demo`（8795）；`make gauge`（8765）；`make backup`。
- Python 虚拟环境在根 `.venv`；后端测试等价于 `cd platform && ../.venv/bin/python -m pytest -q`。
- 前端脚本在 `platform/frontend/`：`npm run typecheck`、`npm run build`（含 `tsc --noEmit`）。
- CI 在 `.github/workflows/ci.yml`，含 unit、frontend、browser 三个 job；提交前至少跑 typecheck 与 pytest，改前端再跑 build。

## 平台后台前端

- 新后台使用 React + TypeScript + Vite + Ant Design 5 + ECharts + React Leaflet，源码位于 `platform/frontend/`；首屏不要引入 ECharts/ProComponents，总览使用零依赖 SVG 过程线。
- 构建产物发布到 `platform/app/static/console/`；登录后默认入口是 `/`，直接进全屏三维大屏 `#/twin-screen`，控制台首页是 `#/overview`（巡检员 `/inspection`）；没有可用水库或本包未带三维产物时 `/` 回退到控制台首页。旧 SPA 已移除。PWA 由 React 入口注册，离线壳预缓存 `/` 与 `/console/.vite/manifest.json` 清单里的全部构建产物（含懒加载页面；构建开 `manifest: true`，打包不要剔除该清单），带 hash 产物命中缓存即返回、不再后台刷新；业务数据始终走实时 API。断网冷启动依赖本地缓存的用户资料进入离线态（30 天有效，仅 `navigator.onLine === false` 时启用，401 仍退回登录页），并沿用上次选中的水库，否则巡检本机缓存取不到；巡检工作台查询用 `networkMode: 'offlineFirst'`，断网冷启动也能渲染缓存任务并填报进本地队列。service worker 的缓存匹配必须 `ignoreVary`：静态响应带 `Vary: Origin`，不忽略就命不中、断网刷新会白屏。
- 页面组件按 `layouts/`、`pages/`、`components/`、`api/`、`auth/`、`sites/`、`types/` 和 `theme/` 分层；业务页面不得直接拼接全局 HTML 或复用旧式 `innerHTML` 渲染器。
- 所有业务数据必须通过 FastAPI API 获取；不得在 React 页面伪造实时水情、预警或监测数据。未接入、示意、无数据和请求失败必须分别表达。
- 保留现有 JWT Bearer、`ros_upload` HttpOnly 附件 Cookie、水库可见范围、RBAC、Asia/Shanghai 业务时间和 `/api` 错误语义。401 清理 React 会话，站点切换必须清理站点级查询缓存。
- 三维孪生使用同源 `/twin-app/`（`make twin` 产物，含 `twin-assets/` 合成底板）和 scoped token；继续使用 `ros:twin-ready`/`ros:auth`/`ros:focus`/`ros:view`/`ros:twin-state`/`ros:exit-screen` postMessage 协议，以及场景内换库 `ros:request-site`、带画面问数 `ros:open-assistant`，不能把完整登录 token 放进 iframe URL 或存入 iframe 存储。顶栏常驻大屏入口 `#/twin-screen`、平台内嵌页 `#/twin`、独立全屏页 `/twin-app/` 三个入口，以及深链 `#/twin?station=`、`#/twin-screen?station=` 和一张图三维定位都不要退化。
- 巡检照片、扫码、定位、离线队列和 `client_uuid` 幂等必须保留；迁移时兼容 `ros_inspection_queue_v1` 与 `ros_inspection_cache_v1`，不得丢弃未同步记录。
- 页面不展示免责/演示/模拟/回放来源标注（2026-11-10 决策，d96c53f）；预报为简化模型的口径写在文档「边界与数据诚实」。省市上报、短信和企微未配置时只能显示未配置/未发送，不能伪造成功。
- 不引入 CDN、远程字体、远程图标或运行时外链；静态资源必须能随离线包交付并符合 CSP。API 和附件使用同源绝对路径。
- Vite 使用 `/console/` base 和 HashRouter，避免当前 FastAPI 静态服务没有 history fallback 的问题。构建必须经过类型检查；浏览器验收需覆盖桌面和 `390×844` 移动视口。

## 平台后端与数据

- 默认 SQLite（`platform/platform.db`），生产 `DATABASE_URL` 指向 PostgreSQL；不要提交数据库、uploads、backups、dist、.env。
- 演示数据由 `SEED_DEMO=1` 默认生成，默认账号 `admin/admin123` 仅本地演示；生产必须 `SEED_DEMO=0` 并修改密码与 `JWT_SECRET`。
- 真实 RTU、视频、短信/企微、省市上报未配置时只能显示“未接入/未配置”，不得返回假数据或伪造发送成功。
- 单机性能基线不等于生产容量承诺；涉及并发、连接池、时序分区的改动先看 `docs/tech/PERFORMANCE.md`。

## 已知技术债（2026-10 复核，改相关模块前先确认是否已修）

- 访问令牌已改为内存 + HttpOnly 刷新 Cookie；`ros_upload` 为作用域附件 Cookie，不要再改回 localStorage。
- 真实 RTU/视频/短信/企微/省市字段映射仍需现场或伙伴联调；未接入前不得对外承诺。
- 视频水尺离线样例页与通用语音网关代码已完成；PostgreSQL 4×50、1 年×100 站与 10 万要素短时基准已完成。真实 GB28181/WVP 直播、运营商语音实拨、30 天统计、72h 浸泡、真实 RTU/省报/等保仍需外部配合，详见 `docs/tech/2026-10-28-剩余工作清单.md`。
- 设备全生命周期、考证表、通信费/资料库、游标分页、报表拆分和首屏优化已完成；首屏总览 407.2KB gzip（2026-10-30 复测），不要再把 ECharts 或 ProComponents 引入首屏。
- 演示库数据会过期：演示前执行 `make demo-data` 重建最近 30 天观测、在线状态，补齐值班/巡检/工单过程记录与督查、白蚁、入侵上报、溃坝下游对象等专题数据（考核评价、月报按整月口径）；该命令只用于演示库，`--no-history` 可退回只刷 24 小时。

## 文档与验收

- 动手前先读：`README.md`、`platform/README.md`、`docs/tech/IMPLEMENTATION-STATUS.md`、`docs/tech/PERFORMANCE.md`、`platform/docs/tech/DEPLOYMENT.md`。
- 演示与销售口径：`docs/tech/2026-10-27-演示版功能补齐清单.md`、`docs/market/2026-10-27-产品价值主张与销售话术.md`。
- `docs/market/attachments/` 是含第三方与联系人信息的原始招投标附件，保持本地且已被 gitignore；`reference/` 同理，不要提交或外传。
- 视觉验收必须在真实浏览器完成，覆盖桌面与 `390×844`；静态检查和尺寸模拟不能代替观感，不捏造根因。
- 回复保持中文。
- Docker 使用 Colima，socket 为 `~/.colima/default/docker.sock`。
- 完成后直接提交/合入 `main`，不停在功能分支；**push 需明确授权**。
