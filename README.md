# 水库管理平台

面向水利局、水库管理单位的一体化运行管理平台。主产品在 [`platform/`](platform/)，覆盖雨水情、安全监测、预警叫应、智能巡检、风险防控、堤防运管、管护运维、档案鉴定、预报预演、调度运用、兴利调度、值班交接、值班一页纸、应急响应、多库总览、报表整编、运行管理矩阵与省市上报。

产品定位不是“管多少座库”的省级监管大屏，而是**把一座库管到位**：值班能一眼看清风险，预警能追到谁确认，巡检断网也能用，检查时拿得出台账和过程线。

> 当前处于原型验证与商用化打磨阶段。真实设备、视频、短信/企微、省市上报接口未配置时，界面明确标注“未接入”，不伪造数据；预报预演为简化模型，边界见下文「边界与数据诚实」。

## 核心能力

| 域 | 能力 |
|---|---|
| 监测 | 雨水情、多站面雨量（算术平均/泰森多边形/降雨分布/降雨量级）、首屏结论条与当前蓄量蓄满率及 24 小时变化、实测出库流量、时段观测导出、闸门运行（多闸孔开度/荷重/启闭状态、开度过程线、工情体检、按月运行台账与单票打印）、闸门几何台账与单孔流量（立面/开度高程/实测分摊或孔口公式）、启闭操作票、安全监测（测压管水位与多断面浸润线、渗压—库水位相关）、量水堰（堰型台账与堰流公式）、GNSS 变形监测网（三分量、合位移、阈值与报表）、测站在线状态与到报率、数据质量（缺测/突跳/人工剔除）、视频水尺与视频水位入链；白蚁危害监测与入侵检测告警已提供台账、人工记录/上报与闭环处置（设备自动采集未接入时明确标注）；墒情/蒸发/地下水为待接入栏目，气象页展示 Open-Meteo 联调源 |
| 预警 | 阈值/变化率/趋势/外推/复合五类规则、短信/Webhook/语音网关叫应、升级、通知重试、声音提醒 |
| 巡检 | 任务/路线/点位配置、扫码、定位、照片、离线队列、三步填报、隐患登记与销号 |
| 调度与值班 | 调度计划（年度/汛期/兴利/应急与特征水位）、调度指令按拟令→下达→回令→关闭/取消留痕并可关联闸门操作票（先批准后执行）、值班交接、值班一页纸、叫应台账与叫应率（人工应答口径）；兴利调度含年度供水计划、人工放水台账与生态流量核定 |
| 工程管理 | 风险防控六项机制、堤防分段、资产全生命周期审批与二维码、通信费/资料库、管护工单、备件合同、档案与安全鉴定 |
| 应急响应 | 预案/演练资料汇总与原件核对、未上传原件列为应急准备缺口；响应事件按启动→更新措施→结束→复盘全程留痕；平台不自动判断响应条件、不自动启停响应 |
| 决策支持 | 一张图、数字孪生（24h 水位回放与告警点定位）、库容曲线与纳雨能力、库容分层剖面（死/兴利/防洪/调洪）与派生量小时快照、入库反推与目标水位反推、历史相似过程匹配、简化预报预演、运行管理矩阵、多库总览 |
| 协同 | 值班一页纸（HTML/Word/打印）、水情月报（HTML/Word）、运行台账（调度/闸门/放水/应急 Excel）、专题台账（督查/病险/降等/白蚁/入侵/下游对象 Excel）、报表整编（DOCX/XLSX/HTML）、单对象/多对象时间轴报告与 GNSS 变形报表、省市上报适配、知识库与 AI 助手 |
| 系统管理 | 用户与水库范围、修改密码、测站与仪器履历、放水曲线、审计日志、系统状态 |

## 快速开始

```bash
make setup     # 安装后端与前端依赖（首次）
make dev       # 启动平台，默认 http://127.0.0.1:8796
```

- 平台入口：<http://127.0.0.1:8796/>（登录后直接进三维大屏）
- 本地演示默认账号 `admin / admin123`（`SEED_DEMO=1` 时创建）；生产部署前必须在 `.env` 修改密码与 `JWT_SECRET`

登录后默认落在全屏三维大屏；控制台首页是 `#/overview`（巡检员为 `#/inspection`），从大屏的「返回后台」或顶栏「数字孪生」入口进出。没有可用水库、或本包没带三维产物时，默认入口回退到控制台首页。旧 SPA 已移除。PWA 由 React 入口注册，离线时优先读缓存壳，业务数据仍走实时 API。

## 常用命令

演示前先执行 `make demo-data`，把演示库刷到当前时刻；该命令会清空并重建最近 30 天观测，补齐值班、巡检、工单过程记录，以及督查、病险、降等、白蚁、入侵、溃坝下游对象等专题数据（考核评价和月报按整月口径），只能用于演示库。需要演示县市多库场景时，先执行 `make demo-multi-site` 增加 2 座演示水库；管理员可在“多库总览”看到全部演示水库。

| 命令 | 作用 |
|---|---|
| `make setup` | 安装 Python 与前端依赖 |
| `make dev` | 启动平台（8796） |
| `make build` | 构建 React 控制台到 `platform/app/static/console/` |
| `make twin` | 构建数字孪生产物到 `platform/app/static/twin/`（`/twin-app/` 入口） |
| `make cesium-preview` | 构建 Cesium 三维大屏（`/cesium-preview/real.html` 瑞士公开数据、`/cesium-preview/` 合成场景；均无实时业务数据） |
| `make typecheck` | 前端 TypeScript 检查 |
| `make lint` | 前端 ESLint |
| `make test` | 运行后端 pytest（401 项，覆盖率 85%） |
| `make test-frontend` | 运行前端 Vitest |
| `make demo-data` | 重建演示库最近 30 天观测、运行记录与专题演示数据（仅演示库） |
| `make demo-multi-site` | 增加 2 座演示水库，用于县市多库总览（仅演示库） |
| `make demo` | 启动网页三维演示（8795） |
| `make gauge` | 启动水尺识别 Demo（8765） |
| `make backup` | 备份数据库与附件，默认清理 14 天前旧包 |
| `make prune` | 按保留策略演练清理日志（默认不删观测数据） |
| `make lock-deps` | 生成 `platform/requirements.lock` |
| `make check-external` | 检查语音/GB28181/证据窗口配置是否就绪（不联网） |

## 技术架构

- **后端**：FastAPI + SQLAlchemy 2 + Pydantic v2 + Alembic；默认 SQLite，生产可切 PostgreSQL。
- **控制台**：React 18 + TypeScript + Vite + Ant Design 5 + TanStack Query + ECharts（按路由懒加载）+ React Leaflet；总览用零依赖 SVG 过程线控制首屏体积。
- **三维**：TvT.js（Three.js/Vue3）iframe 插件，使用 5 分钟 scoped token 与 `ros:twin-ready`/`ros:auth` 消息协议，不把登录 token 放进 iframe。
- **交付**：Dockerfile / docker-compose / nginx、离线安装包、数据库与附件备份恢复脚本；不依赖 CDN、远程字体或在线地图。
- **安全**：访问令牌只存内存、刷新令牌走 HttpOnly Cookie、RBAC、水库可见范围、审计日志、登录失败锁定与密码策略；生产默认关闭 API 文档，指标端点需令牌。
- **部署**：Compose 四服务（Web、PostgreSQL、SL651 TCP、每日备份）、离线包、数据保留脚本。

## 仓库结构

| 路径 | 内容 |
|---|---|
| `platform/` | **主产品**：后端、React 控制台、迁移、部署、测试与离线包，见 [`platform/README.md`](platform/README.md) |
| `docs/` | 产品方案、能力差距、指标基线、验收状态、招投标与竞品分析 |
| `gauge/` | 水尺识别算法 Demo，见 [`gauge/README.md`](gauge/README.md) |
| `demos/reservoir-twin/` | 水库数字孪生 Lite（TvT.js 插件），见 [`demos/reservoir-twin/README.md`](demos/reservoir-twin/README.md) |
| `demos/web-demo/` | Three.js + Spark 独立网页演示，见 [`demos/web-demo/README.md`](demos/web-demo/README.md) |
| `reference/README.md` | 开源参考项目清单、来源与许可注意事项；各仓库副本不纳入版本库 |
| `ue-project/`、`ue-assets/`、`visual-pilot/` | UE 与视觉样片的历史技术底稿，见 [`visual-pilot/VISUAL-BRIEF.md`](visual-pilot/VISUAL-BRIEF.md) |

## 文档

| 文档 | 用途 |
|---|---|
| [`platform/README.md`](platform/README.md) | 主产品功能、配置、部署与运维 |
| [`docs/tech/IMPLEMENTATION-STATUS.md`](docs/tech/IMPLEMENTATION-STATUS.md) | 42 项能力逐项状态与已验证证据 |
| [`docs/tech/PERFORMANCE.md`](docs/tech/PERFORMANCE.md) | 单机接入性能基线与限制 |
| [`docs/tech/2026-10-28-PostgreSQL与大规模数据性能报告.md`](docs/tech/2026-10-28-PostgreSQL与大规模数据性能报告.md) | PostgreSQL 4×50、1 年×100 站报表、10 万要素容量 |
| [`docs/tech/2026-10-28-剩余工作清单.md`](docs/tech/2026-10-28-剩余工作清单.md) | 已完成/未完成/外部依赖的收口清单 |
| [`docs/tech/2026-10-28-外部接入与证据资料清单.md`](docs/tech/2026-10-28-外部接入与证据资料清单.md) | 语音、GB28181、误报统计、浸泡与压测所需资料和交付方式 |
| [`platform/docs/tech/DEPLOYMENT.md`](platform/docs/tech/DEPLOYMENT.md) | 生产部署与安全加固 |
| [`docs/tech/2026-10-27-演示版功能补齐清单.md`](docs/tech/2026-10-27-演示版功能补齐清单.md) | 演示版功能与两周排期 |
| [`docs/market/2026-10-27-产品价值主张与销售话术.md`](docs/market/2026-10-27-产品价值主张与销售话术.md) | 销售口径、六问框架与演示脚本 |
| [`docs/market/2026-10-27-四川水库管理系统竞品分析.md`](docs/market/2026-10-27-四川水库管理系统竞品分析.md) | 竞品对照与视觉差距 |

## 边界与数据诚实

- 真实水位计、雨量计、渗压计、GB28181 视频、短信/企微通道、省级平台字段规范属于外部依赖；未接入时只显示“未接入”，不返回 0 或假数据。
- 预报预演为水量平衡 + 水位流量曲线的简化模型，**不是专业洪水预报**，不得作为调度依据。
- 性能数据来自单机 SQLite 短时基线，不构成生产容量承诺；生产建议 PostgreSQL 并单独压测。
- 平台面向单库/少库的深度管理；总览支持县/市多库横向比较，但不做省级监管大屏。

## 其他技术资产

- 水尺识别：`gauge/`，独立 FastAPI Demo，算法细节与准确率边界见 [`gauge/README.md`](gauge/README.md)。
- 浏览器三维：`demos/reservoir-twin/`，TvT.js 插件，演示数据非真实测值。
- 网页演示：`demos/web-demo/`，纯前端大屏，四种场景与 SL651 报文模拟。
- UE 与视觉样片：`ue-project/`、`visual-pilot/`，历史验证工程，需要自备 UE 引擎；部分脚本仍含本机绝对路径。

## 许可

项目包含第三方组件和样例资产，仍受各自许可约束。参见 `reference/README.md` 与各素材来源记录；本仓库未为第三方内容另行授予许可。
