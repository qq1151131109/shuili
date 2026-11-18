# 端到端平台实施状态（0.3.0）

- **更新日期**：2026-11-18
- **目标**：把能力地图中的 42 项做到可交付水平；不依赖硬件的部分全部落地
- **当前结论**：**功能级已具备交付/演示/部署条件；安全会话、配置闭环与部署链路已复验**；真实设备、视频、等保、信创、专业洪水模型仍为外部依赖。本文件只记录已验证事实，不把计划当完成。

---

## 0. 2026-10-28 收口（迁移回退与交付缺口）

本轮把旧 SPA 退役时丢失的能力补回 React 控制台，并补上“后端已有、前端无入口”的配置闭环：

| 类别 | 已完成 | 证据 |
|---|---|---|
| 账号与安全 | 用户管理（建号/角色/水库范围/停用/重置密码）、修改密码、Refresh Cookie 会话 | `pages/admin/UsersPage.tsx`、`auth/ChangePasswordModal.tsx`、`api/auth.py`；`tests/test_session_and_admin.py` |
| 水库配置 | 特征水位、责任体系、集雨/水面面积、坐标、测站参数 | `pages/settings/SettingsPage.tsx`、`PATCH /api/sites/{id}`、`PATCH /api/stations/{id}` |
| 仪器与档案 | 仪器履历、检定证书上传、安全鉴定录入 | `/api/stations/{id}/instruments`、`/api/instruments/{id}/certificate`、工程档案页 |
| 运维闭环 | 备件库存、服务合同、放水曲线、平台巡检执行 | `pages/operations/OperationsPage.tsx` |
| 设备全生命周期 | 入库/出库/回收/送修/报废申请，批准/驳回/撤销，审批后自动改状态 | `asset_events`、迁移 `c3d4e5f6a7b8`、`tests/test_lifecycle_ledger_pagination.py` |
| 设备资料 | 月通信费、物联网卡号、到期日、资料/说明书链接 | `assets` 新字段与资产编辑表单 |
| 考证表 | 测站地址、设立时间、高程基面、管理单位、考证人、说明在线编辑与打印 | `SettingsPage` 考证表弹窗、`PATCH /api/stations/{id}` |
| 质量闭环 | 异常值人工标可疑/剔除/恢复、近 7 天批量标可疑 | `/api/measurements/{id}/quality`、`/api/quality/scan?apply=true` |
| 巡检配置 | 点位、路线、任务创建；点位/资产二维码 | `pages/inspection/InspectionSetupPage.tsx`、`components/QrModal.tsx` |
| 预警与通知 | 规则编辑/停用、批量确认/关闭、失败通知重试、声音提醒；通用语音网关（未配置/失败不伪造成功） | `pages/alarms/AlarmsPage.tsx`、`POST /api/notifications/{id}/retry`、`services/notifications.py` |
| Agent 助手 | 全局抽屉（顶栏 + Ctrl/⌘+K）；pydantic-ai 多轮 agent、9 只读工具、SSE 流式、ThoughtChain 步骤留痕、会话按用户/水库隔离；未配置 LLM 降级本地规则 | `services/agent/*`、`POST /api/assistant/chat`、`pages` 由 `src/assistant/AssistantDrawer.tsx` 替代独立页；`tests/test_agent.py`；迁移 `d4e5f6a7b8c9`（4 表） |
| 技能包与 MCP | 3 个内置演示技能（SKILL.md 渐进披露）；Agent 扩展页上传/启停/删除技能包、登记/测试/启用 MCP 服务（仅服务端调用） | `/api/assistant/skills*`、`/api/assistant/mcp*`、`pages/aiextensions/ExtensionCenterPage.tsx` |
| 管理与排障 | 用户、审计日志、系统状态、CSV 导出 | `/api/audit-logs`、`/api/health`、`/api/meta`、`/api/metrics` |
| 多库与面雨量 | 多库横向概览；多站面雨量算术平均/格网近似泰森多边形、1/3/24h 窗口、站点权重、IDW 降雨分布网格 | `app/services/areal.py`、`/api/dashboard/multi-site`、`/api/dashboard/areal-rainfall`、`pages/monitoring/RainfallGrid.tsx` |
| 孪生回放与定位 | 48h 历史 + 预报帧序列、播放/倍速/回到实时、平台告警点击定位三维测点 | `demos/reservoir-twin/common/timeline.js`、`WaterLevelPanel.vue`、`AlarmList.vue`；浏览器实测 + `checks/timeline.mjs` |
| 视频水尺值守（第 1 期） | 4 个水尺点位、识别记录、读数诊断、人工复核留痕、水尺标定台账、样图/上传识别（经独立 gauge 服务）；样图多帧合成演示视频与模拟演示图均明确标注；实时视频未接入时不展示直播画面 | `api/video_gauge.py`、`video_channels`/`gauge_calibrations`/`gauge_readings`、`pages/video-gauge/VideoGaugePage.tsx`、`gauge/scripts/make_demo_assets.py`；桌面 1280×720 实测；GB28181/云台/切片仍为外部依赖 |
| 视频与曲线收口（2026-10-28） | 视频水位超限接入统一预警（规则“视频水位超汛限”，仅质量正常的视频观测触发）；视频通道新增/编辑/绑定测站/离线预览；库容曲线 CSV 导入与特征水位校核；泄流曲线录入与出库流量试算 | `api/operations.py`、`api/video_gauge.py`、`pages/devices/DevicesPages.tsx`、`pages/registry/RegistryPages.tsx`；`tests/test_video_gauge.py`、`tests/test_video_sync.py`；浏览器实测 |
| 工情与库容（2026-10-28） | 闸门启闭操作票（申请/批准/执行/取消，执行结果人工填写，不按遥测补造）；水位—库容曲线录入与演示概化；纳雨能力、入库反推、目标水位反推使用库容曲线；视频复核确认后写入 `measurements`（`source=video`，样例/模拟与未率定标定标为可疑，不进入过程线） | `models.GateOperation`、`api/operations.py`、`api/video_gauge.py`、`pages/monitoring/ExtensionsPage.tsx`、`pages/registry/RegistryPages.tsx`、`pages/forecast/ForecastExtensions.tsx`；`tests/test_capacity.py`、`tests/test_gate_operations.py`、`tests/test_video_sync.py`；迁移 `f8a9b0c1d2e3` |
| 调度与值班闭环（2026-10-29） | 按“监测→预报→预警→调度决策→闸门操作→记录复盘→报表”补齐：调度计划（年度/汛期/兴利/应急、特征水位、最大下泄）、调度指令（拟令/下达/回令/关闭/取消，可关联操作票）、操作票迁入调度运用；值班安排、交接班、叫应台账与叫应率（按人工应答口径，发送成功不计应答）；知识库/管理台账附件上传 | `models.DispatchPlan/DispatchOrder/DutyShift/CalloutRecord`、`api/dispatch.py`、`api/duty.py`、`pages/dispatch/*`、`pages/duty/*`、迁移 `c9d0e1f2a3b4`；`tests/test_dispatch.py`、`tests/test_duty.py`、`tests/test_attachments.py`；桌面 1440×900 浏览器实测 |
| 闸门运行与运行记录（2026-10-29） | 按 SL/T 722—2020 与物业化考核口径补齐：多闸孔（`gate_no`）+ 启闭顺序提示；开度/荷重/启闭状态/限位/备用电源指标；启闭状态无传感器时按最近两次开度变化推算并标注来源；操作票新增票号、监护人、操作历时、上下游水位与流态、设备状况、异常与措施、检查清单、签字、执行时刻遥测开度对账（只展示不改写）；按月操作票台账、单票打印与月台账打印/CSV；工情体检（数据停更、票超时、对账偏差、资产检查、汛前试运行）；闸门接近全开与启闭机荷重超限两条阈值规则；不下发远程启闭控制 | `models.GateOperation`/`Station.gate_no`/`models.AlarmRule`、`services/gate_ops.py`、`api/operations.py`、`pages/monitoring/ExtensionsPage.tsx`、`pages/dispatch/GateOperationPanel.tsx`、`pages/dispatch/GatePrintSheet.tsx`、迁移 `c1d2e3f4a5b6`；`tests/test_gate_operations.py`、`pages/monitoring/gate-format.test.ts`；桌面 1280×900 浏览器实测 |
| 考核评价闭环（2026-10-29） | 「督查考核」组从只有矩阵和名录补齐到有考核出口：9 项平台内置指标（到报率、预警响应、预警闭环、巡检完成、隐患闭环、工单按时、值班交接、操作票合规、档案人工评分），权重可改、可停用、可新增人工指标；分项带样本量与依据，展开可追到缺报站点、未确认预警、逾期任务与工单；无样本项不计入总分并按已计权重折算，人工项必须填依据；多库排名只计数据覆盖 ≥70% 的水库，其余标「数据不足」且不给归一化总分；期间结果可存档留痕，不随后续数据变化；CSV 导出 | `models.AssessmentIndicator/AssessmentManualScore/AssessmentRun`、`services/assessment.py`、`api/assessment.py`、`pages/assessment/AssessmentPage.tsx`、迁移 `b5c6d7e8f9a0`；`tests/test_assessment.py`（11 项）；桌面 1440/1280 浏览器实测 |
| 专题模块收口（2026-10-29） | 「建设中」里最后一个分组全部落地：运行管理督查（任务＋问题清单＋整改＋销号，逾期提示）、病险水库（认定结论、限制运用措施、整改销号，认定必须写限制运用）、降等报废（申请→技术认定→批复→生效，批复必须有文号与日期；不改动水库名录）、白蚁危害监测（监测桩/诱饵站台账＋人工检查记录＋转防治工单，设备未接入明确标注）、入侵检测告警（视频平台按设备密钥推送 source=vms 或人工上报 source=manual，两者分开标注，平台不生成模拟告警）、溃坝影响（下游对象台账＋地坪高程与正常蓄水位静态比较，明确不计算淹没范围/水深/到达时间） | `models.SupervisionTask/SupervisionIssue/DamDefectRecord/DecommissionRequest/TermitePoint/TermiteCheck/IntrusionEvent/DamBreakTarget`、`api/supervision.py`、`api/dam_safety.py`、`api/termite.py`、`api/intrusion.py`、`api/dambreak.py`、`pages/supervision/`、`pages/dam-condition/`、`pages/termite/`、`pages/intrusion/`、`pages/dambreak/`、迁移 `c6d7e8f9a0b1`；`tests/test_appendix_modules.py`；桌面 1440 浏览器实测 |
| 演示数据与导航（2026-10-29） | `make demo-data` 追加专题演示数据（督查 2 次/问题 3 项含 1 项逾期、白蚁 6 点 3 条检查、入侵人工上报 1 条、溃坝下游对象 6 个；兄弟水库病险整改中与在办降等）；「建设中」分组与空壳页组件一并移除，6 个模块按业务并入安全与应急、预报预警、督查考核 | `scripts/seed_appendix_demo.py`、`Makefile`、`layouts/AppLayout.tsx`；组件 `components/ModulePlaceholder.tsx` 删除 |
| 应急响应闭环（2026-10-29） | 预案/演练资料从管理台账与知识库汇总并核对原件；响应事件启动、更新措施、结束与复盘留痕；进行中响应数进入总览值班结论；平台不自动启动或终止响应 | `models.EmergencyEvent`、`api/emergency.py`、`pages/emergency/EmergencyPage.tsx`、迁移 `d0e1f2a3b4c5`；`tests/test_emergency.py`；桌面 1440×900 浏览器实测 |
| 值班一页纸（2026-10-29） | 水情简报升级为值班一页纸：在原有水情、雨情、预报、纳雨能力、预警基础上，增加值班叫应与未应答名单、生效调度计划与执行中指令、应急响应与预案/演练原件缺口、巡检待办与未闭环隐患；页面移到值班台，旧 `/forecast/briefing` 深链保留；支持 Word 归档 | `services/reports/briefing.py`、`services/reports/templates.py`、`services/reports/briefing_docx.py`、`services/emergency.py`、`pages/forecast/BriefingPage.tsx`、`layouts/AppLayout.tsx`；`tests/test_hydrology_reporting.py`、`tests/test_emergency.py`；浏览器实测 9 个章节、A4 单页与 DOCX 导出 |
| 逐功能复核收口（2026-10-29） | 按主线逐项复核并修复：库容曲线范围外按端点斜率外推（不再把汛限以上水位拉回曲线顶点）、出库不虚构最小下泄、闸门开度缺失/过期提示；全平台在线率统一为“状态 + 最近上报 ≤ 2×采样间隔”；值班单站只能一个在岗班次；演示刷新按实测自动回收失效预警；放水完成率只统计五类供水、弃水单列，客户端时间统一按业务时区落库；预警关闭记录关闭人；调度计划生效必须有批准单位/日期并可上传批复；隐患可登记责任人/期限/整改措施/凭证并转管护工单，销号前必须填写整改措施；维护工单支持改派/取消并限制重复验收；纳雨能力与一页纸共用率定径流系数；应急预案/演练资料状态与附件一致；危险源必填可能性/后果并支持经纬度、编辑与闭环；新增运行台账 Excel（调度/闸门/放水/应急）、测站 CSV 批量导入、系统能力中文化、预报人工修正（≤3 m 且有修正人/时间）与雨量多方案对比；预警页可直接登记叫应/启动响应；资产检查不再自动把故障改回正常 | `services/station_status.py`、`services/capacity.py`、`services/rating.py`、`services/flow.py`、`services/reports/ledger.py`、`api/dispatch.py`、`api/inspections.py`、`api/operations.py`、`api/forecast.py`、`api/duty.py`、`api/supply.py`、`scripts/refresh_demo.py`、迁移 `a3b4c5d6e7f8`；`tests/test_review_closure.py`、`tests/test_migrations.py`；桌面 1440×900 浏览器实测 |
| 兴利与多库（2026-10-29） | 年度供水计划（生活/灌溉/工业/生态/其他）、人工放水台账（区分是否计量与计量方式，可上传计量凭证）、生态流量核定值/批复文号/批准日期/批复文件，按出库流量站实测统计达标率；多库总览横向比较水位/汛限、雨量、预警、应急、调度、巡检、隐患和在线率，可切换当前水库；`make demo-multi-site` 可增加 2 座演示水库 | `models.SupplyPlan/ReleaseRecord/EcologicalFlowSetting`、`api/supply.py`、`services/attachments.py`、`pages/supply/SupplyPage.tsx`、`pages/portfolio/PortfolioPage.tsx`、`scripts/seed_multi_site_demo.py`、迁移 `f2a3b4c5d6e7`；`tests/test_supply.py`、`tests/test_emergency.py`；桌面 1440×900 浏览器实测 |
| 信息架构（2026-10-28） | 按四川水库管理系统对齐一级模块；新增综合监测扩展、运行管理扩展、设备管理、预测预报扩展共 22 个页面：工情、气象、白蚁、入侵、数据质量、水库名录、库容曲线、安全鉴定、病险、除险加固、降等报废、督查、考核、设备监控、测站、视频通道、报送、拦截、纳雨、监测预警、正反演、溃坝影响；有接口的 13 个页面直连现有 API（工情、数据质量、水库名录、库容曲线、安全鉴定、除险加固、设备监控、测站、视频通道、报送、拦截、纳雨能力、正反演），其余 9 个只登记接入清单，不展示示意数据 | `layouts/AppLayout.tsx`、`pages/monitoring/ExtensionsPage.tsx`、`pages/registry/RegistryPages.tsx`、`pages/devices/DevicesPages.tsx`、`pages/forecast/ForecastExtensions.tsx`、`components/ModulePlaceholder.tsx`；浏览器逐页实测 + `scripts/e2e_smoke.py` |
| 体验 | 中文 locale、打印样式、演示数据角标、移动端全页 390×844 无横向溢出 | 浏览器实测（见 §2） |
| 交付 | Docker Compose 四服务（app/db/sl651/backup）、备份保留、离线包、数据保留脚本 | `deploy/docker-compose.yml`、`scripts/prune_data.py`、`scripts/backup.sh` |
| 分页与报表 | 预警/通知/审计游标分页；报表拆分为 `reports/{common,xlsx,templates,integrity,docx}.py` | `before_id` 查询参数；`services/reports/` |
| 演示数据全量补齐与保活（2026-10-29） | 演示库从"每个模块有几条"补到"每座水库都能演示"：`refresh_demo.py` 默认刷新全部演示水库并补齐库容曲线/预报参数；新增 `seed_demo_full.py` 为兄弟水库补断面、渗压/位移/闸门/出库测点、预警规则、泄流曲线、值班叫应、巡检隐患、调度指令、兴利计划、应急事件与物资、危险源、堤防、资产/工单/备件/合同/平台巡检、知识库、管理台账、病险/降等、白蚁、入侵、溃坝对象、督查与考核快照；青山补设备流转、接入批次与专题；新增 `services/demo_heartbeat.py`，演示模式下按采样间隔补齐观测并刷新 `last_seen_at`，解决"启动 20 分钟后全部判离线"。设备接入支持 `INGEST_SITE_KEYS` 一库一钥，测站编码跨库重复时失败关闭；省级上报与通用 Webhook 解析回执码，业务失败不再记成发送成功 | `services/demo_values.py`、`services/demo_heartbeat.py`、`scripts/refresh_demo.py`、`scripts/seed_demo_full.py`、`services/ingest.py`、`security.py`、`services/reporting.py`、`services/notifications.py`；`tests/test_demo_and_ingest_scope.py`（5 项）、401 项后端、137 项前端（2026-10-30 复测）；真实演示库 13 页截图 + 0 控制台错误 |
| 逐页数据表达与入口（2026-10-29） | 去掉三处"预填正常"（闸门操作票流态/设备/检查项、平台巡检结果、白蚁检查结论）；在线口径统一到 AI 助手、Agent 工具、数据质量与 `/metrics`，新建测站默认离线；补齐督查问题、白蚁点位、应急资源、服务合同、平台巡检计划、巡检历史、视频标定新建与历史、溃坝对象编辑、考核快照删除；`SiteProvider` 暴露水库/测站加载失败，总览与会商不再把失败显示成"全部在线"，12 个台账页补请求失败提示；通知通道 `sms:<provider>`、`sl651-tcp`、`slope`、水库规模档位统一中文化；报表中心新增专题台账 Excel（督查/病险/降等/白蚁/入侵/下游对象），值班、叫应、督查、白蚁、入侵台账补 CSV | `sites/SiteProvider.tsx`、`components/QueryState.tsx`、`services/reports/topics.py`、`api/reports.py`、`utils/display.ts`、各业务页；`npm run typecheck`、`npm run build`、`scripts/e2e_smoke.py` 36 视图 0 控制台错误 |
| 首屏 | 总览改零依赖 SVG 过程线，移除 ProComponents；登录 319.5KB、总览累计 407.2KB gzip（2026-10-30 复测：信息架构重排与考核/兴利/专题等全部新模块合入后，仍在 500KB 约束内） | 浏览器 Resource Timing + 本地 gzip 求和（临时库 + Chrome 实测） |
| PostgreSQL 与大数据 | 4 worker × 50 并发、100k 点/60 秒持续写入；1 年 × 100 站 876,100 点与 49 份报表；10 万要素 Leaflet 容量 | [性能报告](2026-10-28-PostgreSQL与大规模数据性能报告.md)、`evidence/performance/*.json` |
| 工程化 | 401 项后端测试、85% 覆盖率（2026-10-30 实测）、前端 137 项 Vitest、ESLint、依赖审计、构建产物一致性 | CI 配置与本地执行记录 |

仍未完成的是外部依赖：真实 RTU/GB28181 现场/省级字段映射、30 天误报统计、72h 浸泡、等保/密评/信创。它们不能靠改代码替代，已在剩余清单中单列。PostgreSQL 4×50、10 万要素容量与 1 年报表整编已完成短时基准，不等同生产 SLA。

---

## 1. 本轮新增（可复现）

代码位置：`platform/`

| 交付物 | 证据 |
|---|---|
| 堤防运管专题 | `app/api/dike.py`、前端「堤防运管」；分段台账、桩号/长度/级别、风险、责任人、巡查超期、巡查点联动；3 段/2.2 km 演示数据 |
| 六项机制全流程 | `app/api/risk.py`、前端「风险防控」；危险源清单、L×C 分级、研判会商、防范措施、队伍/物资、处置记录、责任台账 |
| 工程资产与工情 | `Asset`、`/api/ops/assets`；闸门/启闭机、供电、通信、防雷、视频、白蚁、土建分类；资产检查与超期 |
| 物业化管护 | `MaintenanceOrder`、`/api/ops/maintenance`；维修/保洁清淤/割草/值守/白蚁防治，开始/验收/评分/费用 |
| 档案与安全鉴定 | `SafetyAppraisal`、`/api/ops/appraisals`；注册登记、安全鉴定、安全认定、除险加固、档案 |
| 运维体检 | `GET /api/ops/summary`；资产/工单/鉴定/测站/巡检/隐患汇总，0–100 健康分与问题清单 |
| 专题模块 | 督查问题闭环、病险认定与限制运用、降等报废流程、白蚁监测与防治工单、入侵告警接入与处置、溃坝下游对象静态判读（见 `docs/tech/2026-10-29-专题模块收口与口径.md`） |
| 运行管理考核 | `app/services/assessment.py`、`/api/assessment/*`；指标模板与权重、自动取数与人工评分、多库排名、期间快照、CSV；页面 `/assessment` |
| 流量推算 | `DischargeCurve`、`/api/ops/discharge`；坝前水位-出库流量曲线，未率定明确警告 |
| 闸门开度 | 多闸孔测点 `QS-GATE-01/02/03`（metric=gate，`gate_no` 1/2/3）与 `QS-GATE-01-L`（metric=gate_load）；`/api/ops/gate`（多孔状态+新鲜度）、`/gate/sequence-hint`、`/gate/ledger`、`/gate/health`；闸门运行页与总览展示 |
| 简化洪水预报 | `app/services/forecast.py`、`/api/forecast/reservoir`；水量平衡 + 预报/情景面雨量 + 库容曲线；超汛限/坝顶警告；`/api/forecast/rainfall` 导入预报、`/rainfall/fetch` 拉取 Open-Meteo 免费源；`/weather` 返回气象模式当前要素；`/api/forecast/warning` 生成预报预警；有 `flow` 测站时优先用实测出库 |
| 库容曲线/入库反推 | `CapacityCurve`、`ForecastRun`；`/api/forecast/capacity-curve`、`/inflow`、`/reverse`、`/run`、`/accuracy`；曲库插值、纳雨能力、入库流量反推、预报留痕与 MAE/RMSE | 实测断面率定、专业模型 |
| 自动预报/到报率 | `forecast_jobs`、`/api/monitoring/completeness`；定时拉气象、算水位、留痕、同步预警；按测站间隔算应有/实际/缺报/完整率 | 授权气象源、现场网络 |
| 闸门情景预演 | `/api/forecast/rehearsal`；开度线性缩放出库流量，输出降幅/下泄量（线性缩放简化模型） |
| 省市平台上报 | `app/services/reporting.py`、`/api/reporting/*`；HMAC-SHA256、`X-Batch-Id`、失败重试、对账、日志 |
| 短信叫应 | `services/notifications.py`；通用 HTTP 网关 + 阿里云短信（RPC 签名）；未配置/未配接收人记 skipped |
| RAG 知识库 | `KnowledgeDoc`、`app/services/rag.py`、`/api/knowledge/*`；中文双字切分 + IDF，助手引用原文 |
| 离线巡检队列 | 前端 localStorage 队列 + `client_uuid` 幂等 + 照片 dataURL + 自动/手动同步；任务/路线/记录本地缓存 |
| 二维码扫描 | BarcodeDetector 自动识别 + 手动输入；`/api/inspection/points/qr/{token}` 定位并校验是否在当前路线 |
| 巡查轨迹 | 移动端提交时采集定位，页面按坐标绘制轨迹、里程、时间跨度、异常点；无坐标明确提示 |
| SL/T 551 附录附图 | DOCX/HTML 增加测点考证表、监测过程线 PNG、附录 A 数据质量、附录 B 危险源与隐患、附录 C 堤防台账、附录 D 异常值处理记录、签署与盖章页 |
| 测点台账 | CSV 批量导入（校验/新增/更新/错误行号）、仪器履历、检定证书 PDF/图片上传、到期状态 |
| 数据质量 | 量程越界/突跳/连续不变扫描；人工标可疑/剔除；质量标记留痕；总览/助手/省市上报/图表/报表统一只取 ok 数据 |
| 平台巡检与 SLA | 日/周/月巡检计划、检查项、巡检记录；工单响应时间、SLA 目标/达标率、逾期提醒 |
| 大坝安全分析 | 安全监测断面（桩号、坝顶高程、设计浸润线折点）与测点归属（沿断面位置+测点高程）；浸润线剖面（测压管水位 = 测点高程 + kPa/9.80665，叠加设计线、库水位、坝顶，逐点差值）；渗压—库水位相关图（小时配对、Pearson r、回归斜率）；测点不足或缺高程时说明原因 | `app/services/safety.py`、`api/safety.py`、`pages/monitoring/SafetyAnalysis.tsx`、迁移 `b4c5d6e7f8a9`；`tests/test_dam_section.py` |
| 一张图增强 | 地图优先布局；测点预警/关注/质量回退/离线/超时/无数据六态；视频点单列；库区离线底图；测点/危险源/隐患/堤防/巡查点/轨迹图层；统一搜索与深链接；测距/测面/框选/全屏；24h 过程线；24 小时时间轴回放（`/api/gis/state`，播放/暂停/回实时，回放读数与当前状态分开标注）；站名标注单行自适应宽度 |
| 数字孪生一体化 | 三维产物同源构建到 `/twin-app/`（主包约 1.2MB；2026-10-30 起含合成底板 `twin-assets/` 后静态目录约 3.5MB，随离线包交付）；`ros:twin-ready`/`ros:auth`/`ros:focus`/`ros:view`/`ros:twin-state`/`ros:exit-screen` 双向协议，另有场景内换库 `ros:request-site` 与带画面问数 `ros:open-assistant`；平台侧定位测点/场景视角/巡航/复位/全屏/新窗口；深链 `#/twin?station=`；直接打开 `/twin-app/` 用刷新 Cookie 自动进入平台实时模式 |
| 数字孪生时间轴 | `/api/twin/context` 单请求：48h 多指标历史 + 最近预报 + 特征水位 + 蓄水量/库容占比/可纳雨量 + 业务对象；历史实线与预报虚线的水位过程面板（拖曲线即定位、可收起成一行）逐帧驱动水面、闸门、雨强、渗压、位移与场景光照；3D 汛限/坝顶高程面；巡检点/危险源/堤防/视频按经纬度配准上图并支持点选；`gate`/`flow` 接入实时，陈旧数据与质量回退写入来源说明 |
| 数字孪生模拟数据补齐（2026-10-30） | 六项“缺硬件”能力里五项用合成数据落地并全程标注：模拟视频源（`context.video_sources`，`simulated=true` 演示回放，视频墙/弹窗/坝面投影同源）、合成 3DGS（`build-splat.mjs` 生成 68,636 点，Spark 懒加载，可切 3DGS/3D Tiles/示意地形）、合成 3D Tiles（`build-tiles.mjs` 导出 4×4 GLB + tileset 1.1，按逐瓦片包围体中心细化）、简化运动波洪水演进（`/api/twin/flood`，断面到达时间 + 地形求交）、闸门控制沙盘（`/api/twin/control/rehearse`，PI 控制，`dispatched=false` 不写库不下发）；云渲染明确不做。CSP 仅加 `wasm-unsafe-eval` 与 `worker-src 'self' blob:`，无远程源 | `demos/reservoir-twin/scripts/`、`common/baseLayer.js`、`components/hud/FloodPanel.vue`、`SandboxPanel.vue`、`app/services/flood.py`、`control_sandbox.py`、`api/twin.py`、`main.py`；`tests/test_twin_flood_control.py`、`checks/generated-assets.mjs`、`checks/twin-capabilities.mjs`；真实 Chromium 1440×900 截图验收 |
| Cesium 真实公开数据大屏 | 独立 `/cesium-preview/real.html`：瑞士罗桑大坝（Lac de la Gruyère），swissALTI3D 0.5 m 高程（提交 1024²，2.15 m）+ SWISSIMAGE 10 cm 影像（提交 8192²，0.27 m/px），真实地形块、按上游方向半平面裁剪的库面、岸线距离场浅水过渡、坝面走廊拆分为独立混凝土网格、按影像检测的坝顶道路简化带、6 个自动推导锚点可点选定位（镜头按对象方位取景并显示定位圈）；水位只允许从记录水面向上推演，上限取坝顶道路最低点。影像纹理按 GPU `MAX_TEXTURE_SIZE` 自动降级（可选 `?tex=`），水位网格 512 重建约 0.26 s。瑞士官方开放数据并常驻署名，明确非中国水库、无实时遥测。构建与运行不联网 | `demos/cesium-preview/real.html`、`src/scene-real.js`、`src/dashboard-real.js`、`scripts/fetch_swiss_data.py`（美国 Fontana 备选：`fetch_real_data.py`/`prepare_real_assets.py`）、`check-real-assets.mjs`；验收见 `docs/tech/2026-10-30-真实公开数据三维大屏.md` |
| 底特律大坝航拍视频重建 | 独立 `/detroit-preview/`：从 USACE Portland District 公开 4K 无人机航拍视频（Detroit Dam，公有领域）取 40–70 s 单镜头、2 fps 抽 60 帧，经 macOS Object Capture 本机重建带纹理网格（`medium` 5 万面 / 4096²，USDZ→GLB；`full` 实测噪声更大已弃用），three.js 加载实景网格 + 程序化地表 + 扫描边缘坡脚 + 天空/阴影 + OrbitControls，光照时间滑杆驱动太阳与天空；HUD 标注公开航拍视频重建/公有领域/非实时。验证了“航拍视频→三维模型→大屏”链路；边界：只覆盖视频拍到的范围、无像控、库区水面为拍摄时烘焙实景不可调，不是中国水库 | `demos/detroit-preview/`、`make detroit-preview`；验收见 `docs/tech/2026-10-31-USACE航拍视频重建底特律大坝.md` |
| 小型水库实景三维（Aukerman） | 独立 `/aukerman-preview/`：OpenDroneMap Aukerman 公开无人机数据（77 张、CC0）经 macOS Object Capture 重建公园/池塘实景网格（约 5 万面、约 5 cm 纹理），叠加 Blender 建模的 36 m 混凝土溢洪道小坝、水面着色器、渐变天空、方向光/阴影和轨道相机；HUD 标注公开无人机数据/建模示意/非实时，水位仅改模型水面。three.js 离线打包，零外链。边界：小池塘尺度，扫描水面被丢弃、坝体为简化建模，不是中国水库现场 | `demos/aukerman-preview/`、`make aukerman-preview`；验收见 `docs/tech/2026-10-31-公开无人机实景小水库.md` |
| Cesium 离线视觉预览 | 独立 `/cesium-preview/` 已增加 AI 正射风格地表纹理、贴地土石坝与马道/溢洪设施/道路/取水塔、近景实体树冠、水面波纹、对象真实拾取与列表定位、来源/详情面板；三镜头与演示水位/图层；无 Ion/在线底图，无实时业务读数。多视角仍有平面纹理与概化模型痕迹，不等同于航测实景质量 | `demos/cesium-preview/`、`make cesium-preview`；本轮真实浏览器1440×900与1280×720证据见 `docs/tech/2026-10-30-Cesium大屏场景制作与验证.md` |
| 数字孪生入口 | 登录后默认入口 `/` 直接进全屏大屏 `#/twin-screen`（无可用水库或本包未带三维产物时回退到控制台首页 `#/overview`，巡检员 `/inspection`）；顶栏常驻「数字孪生」按钮进同一块大屏：只有三维画面，没有控制台外壳也没有额外标题栏，水库名/平台状态/时间天气/「返回后台」都在场景 HUD 头里（`?screen=1`），Esc 与 `ros:exit-screen` 同效；侧栏「数字孪生」仍是平台内嵌页，新增「大屏模式」按钮带测点跳转；两入口共用 `useTwinSession` 的 token 与 `ros:auth` 握手，深链 `#/twin-screen?station=` 与 `#/twin?station=` 并存 |
| 批量接入与索引 | 按测站分组、预取去重键、一次 flush；`uq_measurement_station_metric_ts` 唯一索引；重复批次返回 duplicates |
| 客户第二轮反馈（feedback-r2，2026-11-12/17） | 主值换成水库人员口径并画几何关系：库容分层梯图与特征水位剖面（死/兴利/防洪/调洪区间，`Site.flood_high_level` + `derived.capacity_layers`）；测压管管口/管底高程、管深/水深/预警高程，详情以水位为主值、支持多断面（演示库 DM-0+120/DM-0+240）浸润线；闸门坎高程/门高/净宽/最大开高台账、开度高程换算与单孔流量（实测分摊或孔口公式，缺参数显示未配置）；量水堰台账（v90/矩形/梯形堰、堰上水位、标准堰流公式、阈值复用 `AlarmRule`）；GNSS 变形网（2 基点+3 监测点、东/北/垂三分量、合位移、10 mm 阈值、指北针）；派生量小时快照（`derived_snapshots` 心跳固化 + `make demo-data` 回填 30 天，报表取快照防曲线改后历史漂移）；单对象报告 `object.docx`、多对象时间轴报告 `combined.docx`（≤12 站）、GNSS 变形报表 `deformation.docx` | `app/services/weir.py`、`gate_flow.py`、`snapshot.py`、`derived.py`、`reports/object.py`、`reports/deformation.py`；`api/twin.py`（`/weir`、`/gate`）、`api/derived.py`（`/history`、`/at`）、`api/safety.py`（`/deformation`）、`api/reports.py`；迁移 `f9a0b1c2d3e4`/`b7c8d9e0f1a2`/`d8e9f0a1b2c3`/`e9f0a1b2c3d4`；`tests/test_customer_feedback_round2.py`；设计文档 `docs/market/2026-11-12-客户反馈第二轮需求整理与设计方案.md`（含逐项落地表） |
| 预警模型升级 | `rule_type`：阈值/变化率/趋势/外推/复合；窗口、趋势点数、预见期、变化率阈值可配；高级别抑制低级别 |
| 升级叫应 | 未确认预警按规则/全局分钟数升级，最多 N 次，通知文本带“升级叫应”，记录 `escalation_count` |
| 可观测性 | `/metrics`（Prometheus 文本）、请求延迟直方图、接入/预警/通知计数、`X-Request-ID`、可选 JSON 访问日志 |
| 压测与 CI/E2E | `scripts/load_test.py`、`run_benchmark.sh`；GitHub Actions 单测+迁移+前端语法+Playwright 冒烟；浏览器脚本自行起临时服务 |
| 登录安全 | 失败 5 次锁定 15 分钟、密码策略（≥10 位且字母+数字）、修改密码后旧令牌失效、失败/锁定审计；管理员用户管理（建号/角色/水库范围/重置密码） |
| 生产初始化 | `SEED_DEMO=0` 空库自动建管理员；可选 `BOOTSTRAP_SITE_*` 建首个水库；无水库时前端显示「首次使用：登记水库」 |
| 工程化交付 | `deploy/Dockerfile`、`docker-compose.yml`（PostgreSQL）、`nginx.conf`；`scripts/backup.sh`、`restore.sh`、`build_offline_package.sh`；`docs/tech/DEPLOYMENT.md` |
| 安全修复（本轮） | SL651 BCD 真实帧、跨库写入拦截、空站点范围=无权、报表 autoescape、附件下载鉴权、CSP、默认密钥拒绝启动、回填不改变当前报警、acked 恢复、孪生 5 分钟 scoped token |
| 后台任务租约 | `service_leases` 表 + `services/leases.py`；多实例部署时升级叫应/省报只有持租约实例执行；测站超时自动置 offline |
| 数据库迁移 | 31 个版本（初始 `e28aebe024e3` 至闸门流量系数 `e9f0a1b2c3d4`）；共 69 张业务表；SQLite/PostgreSQL 兼容 |

**测试结果：418 passed，覆盖率 85%**（`platform/` 下 `../.venv/bin/python -m pytest -q --cov=app`，2026-11-18 实测；`test_acceptance_storm_walkthrough` 偶发分钟碰撞 flake，单独重跑通过）；前端 `tsc --noEmit`、ESLint、Vitest 137 项通过。
**性能基线**：Apple M4 / SQLite 单进程，100k 点 5.25 s（19,043 点/秒）；启用四类高级规则后 50k 点 4.34 s（11,527 点/秒）；2 分钟持续写入 199 万点零错误，p95 约 245 ms。详见 `docs/tech/PERFORMANCE.md`，不构成生产容量承诺。
**迁移验证**：全新 SQLite 执行 `alembic upgrade head` 建 69 张业务表；`b5c6d7e8f9a0`、`c6d7e8f9a0b1`、`d7e8f9a0b1c2` 均已做 downgrade/upgrade 往返验证；`b2c3d4e5f6a7` 已做 downgrade/upgrade 往返验证。
**离线包验证**：`scripts/build_offline_package.sh` 打包整个 `platform/`（排除 venv/数据库/uploads/node_modules 等），含已构建静态产物（console 3.7MB、twin+twin-assets 3.5MB、cesium-preview 约 56MB），不含 wheels 时包体约 60MB 量级；`WITH_WHEELS=1` 需联网构建。
**备份验证**：`scripts/backup.sh` 生成数据库 + uploads 压缩包，内容含 `platform.db` 与巡检照片。

---

## 2. 浏览器与真实链路实测

- **风险防控**：6 项危险源（重大 1、较大 3）、2 支队伍、6 项物资（1 项短缺）、2 条处置记录；六项机制 3 项差距；登记处置弹窗可用。
- **堤防运管**：3 段/2.2 km、较大风险 1 段、巡查超期 1 段；状态按钮可改正常/观察/异常；关联巡查点 P-07/P-08。
- **管护运维**：健康分 72；闸门开度 32.0%、推算流量 6.55 m³/s；资产 7 项、工单 4 个（逾期 1）、档案 3 项（临近到期 1）、备件 4 项（低库存 1）、SLA 合同 2 项（临近到期 1）；曲线未率定警告可见。
- **水情预报**：演示预报 24h 66.8 mm，当前 184.20 m，24h 峰值 185.32 m、8 小时触及汛限；库容曲线 27 点，当前蓄水 1165.4 万m³、纳雨能力 34.0 mm；入库反推最新 5.36 m³/s、24h 32.4 万m³（剔除 1 个跳变）；Open-Meteo 真实拉取 50 个逐小时点、未来 72h 0.1 mm，第二次拉取命中缓存；自动任务已生成 system 留痕并同步预报预警；闸门 50% 预演 12h 降幅 0.011 m、下泄 0.48 万m³。
- **监测可信度**：水情监测页最新跳变从“最新值”和过程线剔除、数据超时提示、到报率表（7 个遥测站 100%，视频站单列）；首屏一句话结论条（水位与距汛限、24h 面雨量量级、本页离线站数、待复核条数）加当前水位/蓄量/蓄满率/剩余调蓄/24h 水位与蓄量变化/出库流量（`/api/dashboard/storage`，出库标明实测或曲线推算），全站同屏含实测出库流量站、水位卡标距汛限并可切换按风险排序、无观测站折叠成标签行；单站分析给出涨落量与涨落率、汛限参考线（超纵轴范围时说明而不拉伸）；时间范围含 6 小时；整站时段 CSV 导出保留质量标记（`/api/monitoring/export`）；24h 面雨量按 GB/T 28592—2012 标注降雨量级，墒情/蒸发/地下水未接入时显示“未接入”；监测预报预警页联合研判；历史相似过程返回 3 个历史窗口。
- **后台任务健康**：系统状态页新增“后台任务”，把租约续租与最近产出分开报告（`/api/system/jobs`）。实测发现在跑但产出落后：自动水情预报最近留痕 08:16、租约仍在续租，页面标“循环在跑但产出落后”并提示查任务日志；预警升级叫应与省市上报按 `ALARM_ESCALATE_MINUTES=0`、`PROVINCE_REPORT_ENABLED=0` 显示未启用及原因。
- **知识库**：检索“汛限水位怎么控制”返回 3 条，首条《青山水库调度规程（演示）》；助手回答只引用最相关 1 篇，不再把低相关文档塞进引用。
- **离线巡检**：浏览器注入网络失败后提交记录 → 队列 1 条、提示“网络中断已暂存”；恢复网络点“立即同步” → 队列 0、记录入库、提示“已同步 1 条”。同一 `client_uuid` 第二次提交返回原记录，不重复。
- **扫码定位**：手动输入 `P-07` → 解析为 `QS001-P-07`，自动选中“堤防 0+600”并提示定位成功；摄像头不可用时明确提示手动输入。
- **巡查轨迹**：补录 2 个带坐标的堤防巡查点 → 轨迹面板显示 2 点、0.21 km、8 分钟、异常 0；无坐标时显示说明而非空轨迹。
- **整编报告**：DOCX 含 6 张过程线图、附录 A/B/C、测点考证表、签署与盖章页；HTML 同样含附图与附录。
- **矩阵**：四全/四制/四预/四管 + 六项机制；预报显示“简化外推/部分”，差距 14 项动态生成；侧栏 16 个入口在 1280×720 全部可见，无溢出。
- **一张图**：地图优先布局（1280×720 首屏地图 632×363px）；青山湖库区离线矢量底图；26 个工程对象；测点分预警/关注/质量回退/离线/超时/无数据六态，视频点单列；测距/测面/框选/全屏；24h 过程线与汛限线；统一搜索与深链接；隐患/巡查轨迹图层；5 个短页签。
- **报表页**：省市上报通道状态、最近成功、滞后、批次状态、日志表；未配置时明确提示，不伪造成功。
- **预警页**：Webhook/短信通道卡片；未配置短信时测试按钮返回 409 并提示缺少参数。
- **用户管理**：管理员侧栏「用户管理」列出账号/角色/水库范围；界面创建 `uitest`（查看、青山水库）成功，重置密码后 API 登录 200；测试账号随后清理。
- **生产空库**：独立 8797 端口 + 临时库 + `SEED_DEMO=0` 启动，管理员登录成功，页面显示「首次使用：登记水库」；创建水库后进入总览，测站/预警为空，无演示数据。
- **逐页巡检**：16 个侧栏页面依次点击，无 JS 异常；数字孪生 iframe、一张图、矩阵、风险、堤防、管护、预报、知识库、台账、助手、雨水情、安全监测、预警、巡检、报表均渲染。
- **测点台账**：管护页显示 3 台仪器（水位计/渗压计/雨量计），雨量计检定已过期；CSV 导入 API 实测 dry-run 不落库、正式导入新增/更新、错误行返回行号；证书 PDF 上传成功并生成 URL。
- **数据质量**：雨水情页扫描近 7 天命中 1 条 `water_level=250 m` 越界异常（量程 180–189）；点“剔除”后图表不再包含 250，`/api/quality/issues` 显示 `bad` 与操作人。
- **平台巡检/SLA**：管护页显示 2 项巡检计划（逾期 1）、2 条巡检记录；合同 SLA 目标 4 小时，回填演示响应后平均 20 分钟、达标率 100%。
- **一张图增强（2026-10-28 第二轮）**：1280×720 首屏地图 632×363px、KPI 与地图全部可见；26 个对象不聚合，预警站常驻标注“上游水位站 185.12 m”；测点详情卡显示 23.5h 过程线、汛限 185.00m 与 3 条未闭环告警；搜索“视频”命中 1 条视频点并写入 `?kind=camera&id=7`；关闭视频点并筛选“预警关注”后可见对象 8→2，重置恢复 8；测距 992m、测面 1.49 公顷、框选 1 个对象、全屏成功；注入剔除样本后 KPI“数据异常 1·质量 1”，读数回退到 98.7kPa 并注明原因；注入未闭环隐患后 KPI/工具栏显示 1 项；已关闭危险源不计入未闭环（6/7）。390×844 无横向溢出，地图 339×400，页头说明收起、图例默认收起。
- **数字孪生一体化（2026-10-28）**：`make twin` 产出 `platform/app/static/twin/`（1.1MB，gzip JS 323KB），平台 `/twin` 改为同源 `/twin-app/?embed=1`，不再依赖 8100 开发服务。1280×720 场景 994×453px，平台工具栏完成测点定位/场景视角/巡航/复位/全屏/新窗口；深链 `#/twin?station=rain` 直接打开雨量站详情；一张图测点卡给出 `#/twin?station=level`；直接打开 `/twin-app/?site_id=1` 自动进入平台实时并显示“返回平台”；390×844 无横向溢出。Playwright 实测 0 控制台错误、0 外部请求；后端 166、前端 97、孪生页回归 15/15 通过。证据见 `docs/tech/evidence/twin/`。
- **考核评价（2026-10-29）**：演示库 30 天窗口总分 79.3（合格），9 项全部计入：到报率 98.0%、预警响应 20%（5 条中 1 条 60 分钟内确认）、预警闭环 100%、巡检完成 93.1%（29 个任务完成 27）、隐患闭环 100%、工单按时 62.5%（8 个完成 5）、值班交接 96.7%（30 天缺 1 天）、操作票合规 100%、档案人工评分 3.5/5；展开行可看到缺报站点与未确认预警；人工评分后总分随之变化；保存本期结果写入快照，后续数据变化不影响已存档；多库排名中两座演示水库计入权重不足 70%，标“数据不足”且不给分；导出 CSV 成功；1440/1280 无横向溢出、0 控制台错误。
- **浏览器 E2E（0.3.0）**：`scripts/e2e_smoke.py` 自行启动临时库服务，登录后依次打开总览/一张图/风险/堤防/管护/预报/预警/报表，全部出现预期内容；新增一条“变化率”规则成功并刷新列表；`/api/metrics` 返回 200 且含 HTTP 指标；控制台 0 错误（此前 favicon 404 已修复）。
- **预警规则页（0.3.0）**：开发库补 4 条高级规则后共 9 条；1280×720 下阈值/变化率/趋势/外推/复合五类正常展示，新增弹窗完整可见，表头“9 条”与“新增规则”按钮对齐，无横向溢出。
- **安全/移动端复测（修复后）**：16 页桌面巡检无脚本错误、无横向溢出；匿名访问 `/uploads/...` 返回 401，登录 Cookie 访问返回 200；断网刷新保留 token 并提示“登录状态已保留”；390×844 下账户按钮可见、卡片单列、预警表在面板内横向滚动；孪生 iframe 正常加载且 CSP 下无控制台错误。
- **接入基准（0.3.0）**：纯接入 100k 点 19,043 点/秒、p95 388 ms；启用四类高级规则 50k 点 11,527 点/秒；2 分钟持续写入 199 万点零错误。条件与限制见 `docs/tech/PERFORMANCE.md`。

**本轮浏览器实测发现并修复的缺陷**：
1. 预报出库流量误用下游水位站水位套曲线，流量被放大到 614 m³/s，24h 直接演到死水位；改为绑定坝前水位站，演示曲线改为 184.0 m 起算，流量约 6.5 m³/s。
2. 侧栏 16 项在 1280×720 下最后 2 项被底栏遮挡；压缩间距并修正 flex，全部可见。
3. 管护工单种子数据未设 `code`，表格首列为空；补 `WX-2026-00x` 并前端兜底 `#id`。
4. 知识库检索把低相关文档作为“另见”引用；增加相关度阈值与命中词要求，只引用强相关文档。
5. 演示文档曾让矩阵误判“水库调度规程部分具备”；矩阵仅采信非演示来源，演示文档不算正式归档。
6. 管理台账回填在已有库中只 flush 未 commit，重启后丢失；补 commit。
7. 预警页“新增规则”按钮继承全局 `button{width:100%}`，在 1280×720 下撑满表格并挤压标题；改为 `width:auto`，实测按钮 76×32 px。
8. 浏览器自动请求 `/favicon.ico` 返回 404 并进入控制台错误；补 `<link rel="icon">`，E2E 控制台恢复 0 错误。
9. 构建后浏览器仍使用旧 Service Worker 分包，页面显示旧一张图；入口/`sw.js` 补 `no-cache`，hashed 资源补 immutable，缓存版本升到 `ros-shell-v12`，旧控制器被接管时自动刷新一次。
10. 移动端侧栏折叠后在部分 WebView 仍占 220px，把主内容挤到 170px；改为折叠不占位、展开固定浮层，390×844 恢复 `scrollWidth=390`。

---

## 3. 能力地图逐项状态

状态口径：✅ 功能闭环、可演示/可测试；🟡 已有数据/接口/页面，但依赖外部设备、服务、模型或正式资料；❌ 未开始/依赖合作或测评。

| # | 能力 | 状态 | 本轮实现/证据 | 距商用还差 |
|---|---|---|---|---|
| 1 | 水位监测 | 🟡 | 接入/时序/预警/报表；水尺识别在 `gauge/recognizer.py` | 真实水位计、现场比测、检测报告 |
| 2 | 雨量监测 | 🟡 | 接入/月报/阈值 | 雨量计硬件、异常剔除 |
| 3 | 流量监测 | 🟡 | 坝前水位-流量曲线推算、未率定警告、工情页展示 | 流速仪/电磁/堰槽实测率定 |
| 4 | 渗流渗压 | 🟡 | 接入/预警/汇总报表 | 测压管/渗压计硬件、浸润线、相关图 |
| 5 | 变形监测 | 🟡 | 接入/预警/汇总报表；GNSS 变形网（2 基点+3 监测点、东/北/垂三分量、合位移、10 mm 阈值、指北针、控制台变形监测网表与 `deformation.docx` 报表，演示数据） | 真实 GNSS 设备接入、人工水准、精度评定 |
| 6 | 视频监控 | ❌ | 通道台账与离线预览；入侵告警具备接入通道（设备密钥推送＋人工上报）与处置，但视频智能分析与实时直播未接入 | WVP+ZLMediaKit、GB28181、云台、录像、智能分析 |
| 7 | 工情监测 | 🟡 | 多闸孔开度/荷重/启闭状态（无传感器时按开度变化推算并标注）、工情体检、按月运行操作台账与单票打印、启闭操作票含监护与签字、闸门越限与荷重超限规则、资产台账、流量推算 | 真实启闭机电气量、限位与备用电源传感器、闸门振动区参数、远程启闭控制（当前明确不做） |
| 8 | 白蚁等害堤动物 | 🟡 | 监测桩/诱饵站台账、装置状态（正常/离线/损坏）与危害等级分开记录、人工检查、转防治工单、未接入标注 | 监测桩/饵站硬件与自动采集、防治合作 |
| 9 | 供电/通信/防雷/土建 | 🟡 | 资产台账、检查计划、故障状态 | 真实监测与施工合作 |
| 10 | RTU/采集终端 | 🟡 | SL651 HTTP/TCP、切帧、去重、批量接入、唯一索引、100k 点短时基准 | 真实 RTU 联调、72h 浸泡、北斗链路 |
| 11 | 通信 | 🟡 | HTTP/TCP、设备补传、移动端离线队列 | 北斗短报文、专线、网关侧离线队列 |
| 12 | 协议对接 | 🟡 | SL651 子集 | GB/T28181、ONVIF、Modbus、SL427 |
| 13 | 省市平台汇聚 | 🟡 | 通用 HTTP + HMAC + 重试 + 对账 + 日志 | 省级字段映射、证书/专线、任务调度 |
| 14 | 测点考证/台账 | ✅ | CSV 批量导入（校验/新增/更新）、仪器履历、检定证书上传、DOCX 考证表 | Excel 导入、证书批量归档 |
| 15 | 数据整编 | ✅ | HTML/DOCX：考证表、过程线、附录 A/B/C/D、异常值扫描/人工标记/剔除、签署页 | 正式盖章与纸质归档线下完成 |
| 16 | 数据底板 | 🟡 | 三维同源产物 `/twin-app/` 接入平台实时数据；平台与三维双向定位/视角/巡航；一张图含堤防/危险源 | 真实 DEM/倾斜摄影/BIM/水下地形；真实视频源 |
| 17 | 等保/密码/信创 | ❌ | 已有 RBAC、审计、登录锁定、密码策略、安全头 | 等保测评、国密、麒麟/统信/达梦/金仓适配 |
| 18 | 一张图/驾驶舱 | ✅ | 单库工程一张图：地图优先、离线库区底图、六态与质量回退、视频点/隐患/巡查轨迹、测距测面框选全屏、统一搜索/深链、24h 过程线、24h 时间轴回放、结论卡 | 客户影像/测绘底图；实时视频；多库监管一张图 |
| 19 | 雨水情测报 | ✅ | 总览、测站、时序、多站面雨量/泰森多边形/降雨分布、实测出库流量对照、水位/雨量月报、水情月报（HTML/Word）、值班一页纸、页面 | 真实设备与比测、授权气象源 |
| 20 | 安全监测 | 🟡 | 渗压/位移接入、时序、预警、汇总 XLSX；安全监测断面与测点归属（沿断面位置+测点高程）、浸润线剖面（实测 vs 设计、库水位/坝顶基准、逐点差值，测压管水位=管底/测点高程+水头，支持多断面）、渗压—库水位相关图（小时配对、Pearson r、回归斜率）、量水堰（堰型台账、堰上水位、堰流公式流量与阈值）；整编报告新增安全监测专章（断面表、本期特征值与预警次数、月末浸润线快照、相关摘要） | 渗流量/环境量/白蚁设备接入、GNSS 精度评定 |
| 21 | 视频监控平台 | ❌ | 同 #6 | 同 #6 |
| 22 | 监测预警 | ✅ | 阈值/变化率/趋势/外推/复合；四级/冷却/抑制/自动恢复/确认关闭/审计；未确认升级叫应；Webhook + 短信留痕；`/metrics` 计数 | 短信实名模板报备、与现场预案联动 |
| 23 | 智能巡检 | ✅ | 点位/路线/任务/记录/照片/隐患/QR/离线队列/轨迹 | 真机现场验收、轨迹纠偏、考核 |
| 24 | 六项机制 | ✅ | 危险源/L×C/研判/防范/队伍物资/处置/责任；差距清单 | 与地方风险清单模板对齐 |
| 25 | 矩阵四专题 | ✅ | 四全/四制/四预/四管页面；台账/知识库驱动；预报预演有简化模型 | 正式预案/演练资料、专业模型 |
| 26 | 洪水预报/联合调度 | 🟡 | 简化水量平衡 + 库容曲线 + 预报面雨量导入/Open-Meteo 联调源 + 实测出库/入库反推 + 预报预警闭环 + 预报误差 + 反向推演 + 闸门预演 + 预报成果进月报/简报/省报包 | 专业模型合作、多库联合调度、淹没推演、授权气象源 |
| 27 | 移动端 | ✅ | PWA、离线壳、拍照、离线队列、扫码、轨迹 | 原生壳、真机弱网验收 |
| 28 | Agent 助手 | ✅ | Agent 助手：多轮 + 9 工具 + SSE + 留痕 + 技能包 + MCP 扩展；未配置降级本地 | 行业语料、评测集、私有化模型、真实 MCP 服务联调 |
| 29 | 堤防运管专题 | ✅ | 分段台账/风险/责任人/巡查/地图图层 | 真实堤防测绘与桩号坐标 |
| 30 | 档案/安全鉴定 | ✅ | 一库一档页：概况/责任/鉴定分组/缺口清单/完整打印；记录可编辑、附件链接、到期提醒 | 正式报告上传与扫描件归档、多库监管视图 |
| 31 | 物业化管护 | ✅ | 维修/保洁/割草/值守/白蚁工单、验收评分、费用 | 与物业单位结算/考核制度对接 |
| 32 | 运维服务 | ✅ | 健康分、资产检查、工单逾期、鉴定/证书/合同到期、备件低库存、平台巡检计划与记录、SLA 响应时长与达标率 | 真实 SLA 履约数据随合同运行积累 |
| 33 | 大坝安全鉴定 | ❌ | 仅登记鉴定结论 | 合作鉴定机构 |
| 34 | 白蚁防治 | 🟡 | 检查发现危害可一键生成防治工单，进入运维页闭环；用药记录随工单说明留痕 | 专业防治合作与药物合规 |
| 35 | 培训/预案/演练 | 🟡 | 管理台账 + 知识库可登记；矩阵统计 | 正式培训教材、演练脚本与记录 |
| 36 | 调度运用与值班交接 | ✅ | 调度计划、指令拟令→下达→回令→关闭/取消留痕、闸门操作票（先批准后执行）；值班安排/交接班、叫应台账与叫应率（人工应答口径）；见 §0 调度与值班闭环 | 与正式调度规程/上级调度指令单对接、闸门自动化联动 |
| 37 | 应急响应 | ✅ | 预案/演练资料汇总与原件核对、缺口清单；响应事件启动→更新措施→结束→复盘留痕；进行中响应进入总览值班结论；见 §0 应急响应闭环 | 正式预案/演练原件归档、与上级应急平台对接 |

| 38 | 运行管理考核评价 | ✅ | 9 项平台内置指标自动取分 + 人工评分 + 权重可配 + 分项下钻 + 多库排名 + 期间快照 | 本地考核办法细则与主管部门复核流程（可自行改模板） |

| 39 | 运行管理督查 | ✅ | 督查任务（上级/专项/自查/汛前）、问题清单（类别/等级/责任人/期限）、整改与销号留痕、逾期提示 | 与上级督查系统对接、正式通报文书模板 |
| 40 | 病险水库与降等报废 | ✅ | 病险认定（类别/病害类别/结论/认定单位与文号/限制运用/整改销号）；降等报废申请→批复→生效留痕 | 主管部门认定数据接口、名录自动变更（当前明确不做） |
| 41 | 入侵检测告警 | 🟡 | 事件接入（设备密钥推送）/人工上报、知悉与关闭、抓拍链接；未接入明确标注 | 视频智能分析算法与 WVP 联调 |
| 42 | 溃坝影响分析 | 🟡 | 下游对象台账（类型/距离/高程/人口）＋高程与正常蓄水位静态比较、距离分区、边界说明 | 溃坝洪水演进专业模型与实测地形 |

**统计**：功能闭环 ✅ 19 项；部分 🟡 18 项；未开始/外部依赖 ❌ 5 项（视频监控、视频平台、等保信创、大坝安全鉴定、白蚁防治）；专业洪水模型列为部分，需合作替换。
**商用判断**：软件功能、部署、迁移、备份、安全基线已具备交付条件；政府投标仍缺等保测评、信创适配、软著/ISO、第三方检测与真实案例，不能宣称“全部商用资质就绪”。

---

## 4. 里程碑

### M1 P0 底座（已完成）
M1 时 17 项测试；当前 401 项，覆盖率 85%。

### M2 感知与视频（软件完成，硬件待接）
- [x] SL651 HTTP/TCP、切帧、去重、压测
- [x] 断网续传、批次幂等、缺口检查
- [x] 数字孪生同源产物 `/twin-app/`、平台会话自动登录、双向定位/视角与全屏
- [x] 巡检照片、离线队列、二维码、轨迹
- [ ] 真实 RTU 联调与长时间稳定性压测（需设备）
- [ ] WVP-GB28181 + ZLMediaKit + 水尺叠加（需摄像头）

### M3 业务完整（已完成非硬件部分）
- [x] 矩阵四专题、管理台账、六项机制全流程
- [x] 堤防运管、资产/管护/档案
- [x] 预报预演（简化模型）
- [x] Word/HTML 整编报告附录、附图、签署页
- [x] PWA、离线巡检、扫码、轨迹
- [x] Webhook/短信叫应
- [x] RAG 知识库与助手引用
- [x] 省市上报签名/重试/对账/定时
- [x] 测点 CSV 批量导入、仪器履历、检定证书
- [x] 异常值扫描/人工标记/附录 D
- [x] 平台巡检计划、巡检记录、SLA 响应统计
- [x] 一张图地图优先布局、六态与质量回退、视频点/隐患/轨迹、测距测面框选全屏、统一搜索/深链、24h 过程线
- [x] 数字孪生平台一体化：`make twin`、同源 `/twin-app/`、平台/独立页双入口、定位测点/视角/巡航/复位/全屏/深链
- [ ] 真实短信模板报备、省级字段映射（需客户资料）

### M4 商用硬化（部分完成）
- [x] PostgreSQL 支持、Alembic 四段迁移
- [x] 备份/恢复脚本与演练路径
- [x] Docker/Compose/nginx 样例
- [x] 离线安装包构建
- [x] 登录锁定、密码策略、安全响应头、改密失效
- [ ] 等保二级测评与整改
- [ ] 信创适配（麒麟/统信、达梦/金仓、鲲鹏/飞腾）
- [x] 单机 100k 点短时基准、2 分钟持续写入（19k 点/秒；详见 PERFORMANCE.md）
- [x] `/metrics`、`X-Request-ID`、可选 JSON 访问日志、CI、Playwright E2E
- [ ] 72 小时浸泡、PostgreSQL 同口径压测、混合负载与故障注入
- [ ] 双机热备、监控告警规则、日志采集
- [ ] 软著/ISO/检测报告/案例证明

---

## 5. 当前风险

| 风险 | 影响 | 应对 |
|---|---|---|
| 真实 RTU 未联调 | 字段偏移/时区差异导致接入失败 | 首台设备到场即做帧比对与 24h 稳定性测试 |
| 视频未接 | 客户“功能不全面”的核心感知 | 明确列为硬件/流媒体平台依赖，不冒充已实现 |
| 简化预报被误用 | 调度决策风险 | 文档「边界与数据诚实」声明为简化模型、不得作为调度依据；页面免责标注已于 2026-11-10 按决策移除（d96c53f） |
| 短信/上报未配置 | 叫应/上报为空 | 页面显示未配置，日志记 skipped；交付时收集网关参数 |
| 等保/信创未测评 | 政府项目无法投标 | M4 启动测评与适配，预留 6–8 周 |
| 性能结论仅单机短时 | 被误当生产容量或 SLA 承诺 | 文档明确边界；下一步 PostgreSQL 同口径、72h 浸泡、混合负载与故障注入 |
| 单人+AI 交付 | 现场实施/售后压力 | 配 1 名实施伙伴，建立远程运维与备件机制 |

---

## 6. 复现命令

```bash
cd platform
../.venv/bin/pip install -r requirements.txt
../.venv/bin/python -m alembic upgrade head
../.venv/bin/python -m pytest -q
../.venv/bin/python -m uvicorn app.main:app --port 8796

# 设备模拟
../.venv/bin/python scripts/sl651_simulator.py --once --level-base 185.7
../.venv/bin/python -m app.sl651_server --port 9500
../.venv/bin/python scripts/sl651_tcp_stress.py --connections 10 --frames 20

# 性能与浏览器验收
scripts/run_benchmark.sh --points 100000 --batch-size 500 --concurrency 4
scripts/run_benchmark.sh --points 50000 --station-code QS-WL-UP --metric water_level --value-base 184 --value-span 0.01
../.venv/bin/python scripts/e2e_smoke.py
curl -s http://127.0.0.1:8796/metrics | head

# 运维
scripts/backup.sh
WITH_WHEELS=1 scripts/build_offline_package.sh
docker compose -f deploy/docker-compose.yml up -d --build
```

浏览器打开 <http://127.0.0.1:8796>，用 `admin/admin123` 登录；生产先改密码与密钥。
