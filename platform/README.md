# 水库管理平台

面向水利局/水库管理单位的水库管理平台，覆盖**雨水情、安全监测、预警叫应、智能巡检、堤防运管、六项机制、物业化管护、档案鉴定、水情预报与预演、调度运用、值班交接、应急响应、报表整编、知识库问答、省市上报**。

当前版本 **0.3.0**：功能级已可运行、可演示、可部署、可迁移、可备份，并补了单机接入性能基线与 `/metrics` 运行指标；真实设备/摄像头/短信/省市接口未配置时明确标注“未接入”，不伪造数据。完整能力状态见 [`docs/tech/IMPLEMENTATION-STATUS.md`](../docs/tech/IMPLEMENTATION-STATUS.md)，性能条件与限制见 [`docs/tech/PERFORMANCE.md`](../docs/tech/PERFORMANCE.md)，部署与安全加固见 [`docs/tech/DEPLOYMENT.md`](docs/tech/DEPLOYMENT.md)。

## 快速开始

```bash
cd platform
python3 -m venv ../.venv
../.venv/bin/pip install -r requirements.txt
cp .env.example .env
../.venv/bin/python -m alembic upgrade head
../.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8796
```

打开 <http://127.0.0.1:8796> 即为 React 控制台。

React 控制台源码位于 `frontend/`，已覆盖总览、雨水情、安全监测、视频识别复核、气象监测、数据质量、预警、巡检、风险、堤防、管护、预报、调度运用、值班交接、应急响应、报表、矩阵、一张图、孪生、知识库与助手；巡检含扫码、定位、离线照片与队列同步。构建与发布：

```bash
scripts/build_console.sh
```

构建产物写入 `app/static/console/`，会随 FastAPI 和离线包交付；旧 SPA 已移除。
| 账号 | 密码 | 角色 |
|---|---|---|
| admin | admin123 | 管理员：全部权限 |
| manager | manager123 | 水库管理员：业务写操作、验收、上报 |
| inspector | inspector123 | 巡查员：巡检记录、隐患、处置 |
| viewer | viewer123 | 只读 |

生产必须修改 `JWT_SECRET`、`INGEST_API_KEY` 与演示密码，并设 `SEED_DEMO=0`；参考 `.env.example`。

## 功能地图

### 感知与数据

- **SL651 接入**：HTTP + TCP 长连接，CRC-16/MODBUS、转义、粘包/断包切分、重复时间戳去重；要素值与观测时间按 BCD 编解码，支持 `FF` 负值与全 F 缺测。
- **批量接入**：批量端点按测站分组、预取去重键、一次 flush；单批上限 5000 点；`(station_id, metric, ts)` 唯一索引兜底，重复批次不重复入库。
- **一库一钥（可选）**：`INGEST_SITE_KEYS` 按水库编码/ID 配置独立密钥，按库密钥只能写自己水库；未配置时回落全局 `INGEST_API_KEY`，测站编码在多个水库重复时失败关闭（409），不会把数据写到另一座水库。
- **断网续传**：设备按 `batch_id` 补传，批次幂等；按测站采样间隔检查完整性、缺口与超采样。
- **多要素测站**：同一测站可上报水位/雨量/渗压/位移/闸门开度等，单位随指标切换。
- **大坝安全分析**：安全监测断面（坝轴线桩号、坝顶高程、设计/校核工况浸润线折点）与测点归属（沿断面位置 + 测点高程）；**浸润线剖面**按“测点高程 + 压力水头（kPa ÷ 9.80665）”计算测压管水位并连线，叠加设计浸润线、库水位与坝顶基准，逐测点给出与设计的差值，测压管登记管口/管底高程后给出管深、水深与按预警阈值换算的预警高程，支持多断面切换（演示库含 DM-0+120/DM-0+240 两个断面）；**渗压—库水位相关图**按小时配对库水位与渗压，给出 Pearson 相关系数与回归斜率。测点不足 2 个、缺高程或近 24 小时无观测时明确说明原因，不用推算值补位。
- **GNSS 变形监测网**：按“基准站 + 监测站”组网（演示库 2 基点 + 3 监测点），测点上报东/北/垂三分量位移并自洽计算合位移，超阈值（演示 10 mm）进入统一预警；安全监测页变形监测分区给出网点表与过程线，三维端有基准墩/监测墩、位移矢量与指北针，并可导出 GNSS 变形监测报表（`/api/reports/deformation.docx`：网点、三分量统计、合位移过程线、阈值判定）。
- **量水堰**：堰体台账（v90/矩形/梯形堰、堰顶高程、堰口参数、率定状态）绑定堰上水位站，按标准堰流公式由堰上水头计算渗流量，阈值复用统一 `AlarmRule`；参数未登记时显示未配置，不按经验硬算。
- **工情与流量**：多闸孔开度/启闭机荷重/启闭状态/限位/备用电源测点与开度过程线、工情体检（数据停更、票超时、登记与遥测对账、资产检查、汛前试运行）、按月运行操作台账与单票打印；启闭操作票（申请/批准/执行/取消，含监护人、操作历时、上下游水位与流态、设备状况、异常与措施、检查清单、签字，执行结果由执行人填写）、工程资产台账、设备全生命周期（入库/出库/回收/送修/报废申请与审批）、通信费/物联网卡/资料库；坝前水位-出库流量曲线推算（未率定曲线明确警告）。闸门几何台账（坎高程、门高、单孔净宽、最大开高）支持开度→开高与开度高程换算；单孔流量有实测总出库时按开度分摊、无实测时按孔口公式估算，孔口参数缺失只给总出水量与各孔开度并说明原因（`/api/ops/gate`、`/api/twin/gate`）。
- **测点台账**：CSV 批量导入（校验/新增/更新/错误行号）、仪器履历、检定证书 PDF/图片上传、到期状态；测站考证表在线编辑与打印。
- **数据质量**：量程越界、突跳、连续不变扫描；人工标可疑/剔除；图表与报表只使用 ok 数据，整编报告含异常值处理附录。
- **到报率与数据可信度**：按测站登记间隔计算应有/实际/缺报/完整率；水情监测页把最新跳变点从“最新值”和过程线剔除并提示，数据超时明确告警，视频水尺/视频监控不计入遥测到报率。
- **多站面雨量与降雨分布**：支持 1/3/24 小时面雨量按算术平均或格网近似泰森多边形计算，展示站点权重与反距离加权插值分布图；无有效观测的站点不计入均值，站点不足时明确回退算术平均并提示方法边界。站点累计与样本数严格按页面所选时段统计（选 6 小时就只算 6 小时，不会用装载到的 24 小时数据冒充），所选时段无观测时面雨量为空并保留 1/3/24 小时窗口累计对照，插值图只用该时段内有观测的站点。
- **实测出库流量**：有 `flow` 测站时优先用实测出库参与入库反推和水位预报，页面展示实测与水位—流量曲线的均值差异；实测缺失或过旧时回退曲线并明确标注。
- **水情监测首屏**：一句话结论条（当前水位与距汛限、24 小时面雨量及量级、本页测站离线数、待复核条数），当前水位/蓄量/蓄满率/剩余调蓄/24 小时水位与蓄量变化/出库流量四组指标（`/api/dashboard/storage`，蓄量按库容曲线插值并标注已率定/未率定，出库标明实测或曲线推算）；缺曲线或缺水位时只报原因并提供录入入口。工具条显示**最新观测时间与滞龄**（超过 120 分钟标红），不用窗口结束时间冒充数据时效；所选时段全无观测时给出最近观测时间与“切回 24 小时查看”出口。全站同屏含水位、流量与雨量，水位卡标“距汛限/超限”，可切换按风险排序；无有效观测的测站折叠成一行标签而不是各占一张空卡片。监测项目覆盖按水位/雨量/在线测流/闸门/墒情/蒸发/地下水列出测点数，未接入项显示“未接入”；24 小时面雨量按 GB/T 28592—2012 对照降雨量级，仅作雨情描述。
- **单站分析与导出**：时间范围 6 小时/24 小时/3 天/7 天；单站分析给出涨落量、涨落率与汛限参考线（汛限在纵轴范围外时明确说明，不强行拉伸纵轴压平过程线），雨量站改为时段累计；整站时段观测可导出 CSV（保留可疑/剔除等质量标记，超上限时通过 `X-Export-Truncated` 告知），到报率表也可直接导出。
- **预报面雨量与水情预报**：支持导入外部预报面雨量（省/市平台、气象服务或人工整理，按站点+来源+发布时间幂等替换）；按预报雨量计算库水位涨势、预计超汛限/坝顶时间，并可生成、更新或关闭“预报雨量预警”，进入统一预警列表并留痕；无预报源时明确显示未接入，演示库使用标注清楚的演示预报。省报包（`version=1.1`）新增面雨量、降雨预报、预报结论、误差和纳雨能力块，全部带 available/source 标记。
- **气象预报联调源**：演示库默认启用 Open-Meteo 免费源，服务端按水库坐标拉取未来 72 小时逐小时降水（30 分钟缓存），拉取失败明确报错、不回退演示数据；生产默认关闭（`WEATHER_PROVIDER=none`），open-meteo 为境外免费源、仅限联调/演示，商用必须替换为气象部门或授权服务。
- **库容曲线与入库反推**：水位—库容曲线录入/更新（未录入时回退到库面面积），水量平衡、纳雨能力、入库流量反推和“目标水位→平均出库”反向推演共用同一套曲线；泄流曲线可录入并标注率定状态，观测跳变会从入库统计中剔除并单独标记。
- **演示数据全量补齐与保活**：`make demo-data` 默认刷新全部演示水库（青山 + 两座兄弟水库），补齐断面、渗压/位移/闸门/出库测点、预警规则、泄流曲线、值班叫应、巡检隐患、调度、兴利、应急、危险源、堤防、资产工单、知识库、管理台账、病险/降等、白蚁、入侵、溃坝对象、督查与考核快照；演示模式下 `DEMO_HEARTBEAT_MINUTES` 心跳按采样间隔补齐观测并刷新 `last_seen_at`，避免启动约 20 分钟后全部被判离线。生产 `SEED_DEMO=0` 时不启动心跳。
- **预报留痕与误差**：每次预报可留痕，按预见期与随后实测对比统计 MAE/RMSE/偏差；没有留痕或尚无到期实测时明确显示，不生成虚假精度。
- **联合研判与历史相似**：监测预报预警页把实况预警、预报预警和叫应记录放在一起研判；水情预报页支持按累计雨量/时长匹配历史相似过程；库容曲线支持 CSV 导入。
- **水情月报与值班一页纸**：水情月报（HTML/Word）汇总雨情、水情、预报留痕与 MAE/RMSE/偏差、纳雨能力和预警；值班一页纸汇总当前水情、雨情、预报结论、纳雨能力、值班叫应、调度指令、应急响应、预警和巡检隐患，可直接打印/另存 PDF 或下载 HTML 归档。
- **离线一张图**：Leaflet + 库区离线矢量底图（OpenStreetMap 裁剪，ODbL，随离线包分发）与 Natural Earth 区域参考两条路径；测点、堤防分段、危险源按坐标落图；测距/测面/框选/全屏、统一搜索与深链、24h 过程线。**24 小时时间轴回放**（`/api/gis/state`）：播放/暂停/拖动/回到实时，回放取每站在该时刻之前最近一条有效观测，超出窗口如实标“该时刻没有有效观测”，回放读数与当前在线状态分开标注（地图水印 + 标签写“回放”）。
- **视频水尺值守**：4 个水尺点位、识别记录、读数诊断、人工复核与标定台账；识别由独立 gauge 服务完成（`make gauge`），平台只做同源代理和留痕；样图多帧合成演示视频与模拟演示图均标注来源，实时视频/云台/切片未接入时明确显示未接入。复核确认后按“基值 + 修正值”写入监测主链（`source=video`），每次复核结论与复核人写入审计留痕、可查看历史；样例/模拟演示与未率定标定标为可疑，不进入过程线。视频水位达到阈值时进入统一预警（规则“视频水位超汛限”）；视频通道支持新增、编辑、绑定测站与离线预览，页面显示视频平台配置状态；实时调阅/云台仍需 WVP/ZLMediaKit 与现场摄像头联调。
- **库容曲线与正反演**：水位—库容曲线可人工录入或使用明确标注的演示概化曲线；纳雨能力、入库流量反推、目标水位反推统一按曲线计算，未率定曲线标注“未率定”，回退到库面面积估算时说明口径；页面提供 CSV 导入、与特征水位/总库容校核，以及泄流曲线录入与出库流量试算。库容曲线页提供**特征水位剖面（示意）**：坝体断面 + 六级特征水位 + 当前水位，按曲线给出死/兴利/防洪/调洪区间库容与当前蓄量对正常蓄水位库容的差（`Site.flood_high_level` 与 `derived.capacity_layers`，特征水位未登记时对应区间显示未配置）；派生量小时快照（`derived_snapshots`，心跳每小时固化、`make demo-data` 回填 30 天）固化当时的蓄量/库容口径，`/api/derived/history`、`/api/derived/at` 供历史回放与报表取数，曲线修改后历史数字不漂移。
- **调度运用与值班交接**：按“监测→预报→预警→调度决策→闸门操作→记录复盘→报表”主线补齐中间环节。调度计划登记年度/汛期/兴利/应急计划与特征水位、最大下泄；调度指令按拟令→下达→回令→关闭/取消留痕，可关联闸门操作票；操作票从工情监测迁入调度运用，仍先批准后执行、执行结果人工填写。值班交接记录带班领导、值班人员、交接事项与下一班注意事项；叫应台账登记通知对象和是否应答，叫应率按人工应答口径计算，通知发送成功不计为应答。知识库和管理台账支持上传制度、预案、鉴定报告原件。
- **应急响应**：预案与演练资料从管理台账和知识库汇总，显示已登记数量和原件份数；已登记未上传原件的列为应急准备缺口。响应事件按启动→更新措施→结束→复盘留痕，进行中的响应数量进入总览值班结论；平台不自动判断是否达到响应条件、不自动启动或终止响应。
- **逐功能收口（2026-10-29）**：库容曲线超出范围时按端点斜率外推，不再把高水位拉回曲线顶点；在线率统一为“测站状态 + 最近上报不超过 2 倍采样间隔”；同一水库只能有一个在岗班次；放水完成率只统计五类供水、洪水弃水单列；隐患可登记整改责任人/期限/措施/凭证并转管护工单，销号前必须填写整改措施；调度计划生效必须有批准单位和日期并可上传批复文件；维护工单支持改派/取消且不能重复验收；值班应答记录方式和时间；风险源必填可能性/后果并支持经纬度、编辑与闭环；应急预案/演练状态与附件一致；系统状态页能力名称中文化；测站支持 CSV 批量导入；新增运行台账 Excel（调度指令/闸门操作/放水记录/应急响应）与预报人工修正（单点 ≤3 m、记录修正人）及雨量多方案对比；预警详情可直接登记叫应或启动应急响应。
- **兴利调度与多库总览**：年度供水计划按生活/灌溉/工业/生态/其他登记，放水记录人工登记并区分是否计量、计量方式（量水堰/水表/以电折水/流速仪/估算），可上传计量凭证；生态流量登记核定最小下泄流量、批复文号、批准日期并可上传批复文件，达标率按出库流量站实测值统计，没有流量站或数据时明确显示无法核定。多库总览按账号权限横向比较各库水位/汛限、雨量、预警、应急、调度、巡检、隐患和在线率，可一键切换当前水库；默认只种青山水库，县市场景执行 `make demo-multi-site` 增加 2 座演示水库。

### 预警与处置

- **五类规则**：阈值（gt/ge/lt/le/outside/inside）、变化率、趋势斜率、线性外推、阈值+变化率复合；窗口、趋势点数、预见期可配。
- 四级预警、冷却、同级/低级别抑制、自动恢复、确认/关闭、审计；未确认预警按规则或全局分钟数升级叫应。
- **叫应通道**：企业微信/钉钉/通用 Webhook；短信支持通用 HTTP 网关与阿里云短信；语音支持通用 HTTP 语音网关（`VOICE_*`）。未配置/失败时记 `skipped`/`failed`，不伪造成功。
- **外推边界**：外推只按当前线性趋势提示，不等同专业洪水预报、不得作为调度依据（口径见「当前边界」）。
- **六项机制**：危险源清单、L×C 风险分级、研判会商、防范措施、应急队伍/物资、处置闭环、责任到人。
- **堤防运管**：分段台账、桩号/长度/级别、风险等级、责任人、巡查计划与超期提醒、巡查点联动。
- **巡检轨迹**：移动端提交记录时采集坐标，页面还原轨迹、里程、时间跨度；无坐标时明确提示。

### 运行管理

- **运行管理矩阵**：四全/四制/四预/四管 + 六项机制，按实时数据生成 ok/partial/gap 与差距清单。
- **管理台账**：制度/培训/资金/预案/演练/研判会商登记，驱动矩阵状态。
- **物业化管护**：维修/保洁清淤/割草/值守/白蚁防治工单，开始、验收、评分、费用。
- **档案与安全鉴定**：注册登记、安全鉴定、安全认定、除险加固、档案。
- **运维体检**：资产检查超期、管护逾期、鉴定/证书/合同到期、测站离线、备件低库存、巡检逾期、隐患未闭环，输出 0–100 健康分；含备件库存、运维/SLA 合同、平台巡检计划与记录、SLA 响应达标率。
- **闸门情景预演**：按闸门开度与水情计算下泄与水位降幅（开度线性缩放的简化模型）。

### 移动与智能

- **PWA**：manifest + service worker 离线壳；预缓存入口与构建清单（`/console/.vite/manifest.json`）内的全部 JS/CSS（含懒加载页面），带 hash 产物命中缓存即返回；业务数据始终走实时 API。手机拍照 `capture`；HTTPS/localhost 可添加到主屏幕。
- **离线巡检**：任务/路线/点位本地缓存；查询按 `networkMode: 'offlineFirst'` 执行，断网冷启动也能渲染缓存任务并直接填报；断网提交暂存 localStorage，联网自动同步；`client_uuid` 幂等，重试不重复入库。
- **一张图增强**：测站/堤防/危险源图层开关、名称检索过滤、点击地图查询最近对象与直线距离。
- **二维码扫描**：支持 BarcodeDetector 自动识别，浏览器不支持时手动输入二维码内容/点位编码。
- **Agent 助手（全局抽屉）**：顶栏「Agent 助手」或 `Ctrl/⌘+K` 随时唤起；基于 [pydantic-ai](https://ai.pydantic.dev/) 的多轮对话 agent，9 个只读工具按需查询水位/雨量/预警/巡检/隐患/堤防/测站/管护/知识库，SSE 流式输出、工具步骤全程留痕、按用户与水库隔离；未配置 LLM 时降级为本地规则回答，不伪造模型结果。
- **技能包（Agent Skills）**：内置 SL651 报文速查、汛限与预警分级、值班交接清单 3 个演示技能（SKILL.md 渐进披露，按需加载）；`Agent 扩展` 页支持上传 zip/SKILL.md、启停与删除。
- **MCP 扩展**：`Agent 扩展` 页登记外部 MCP 服务（HTTP），先连通测试再启用；仅在服务端调用，浏览器不直连；管理端点仅 admin。
- **AI 助手 + RAG（旧接口保留）**：平台数据确定性回答 + 知识库（中文双字切分 + IDF）检索；配置 OpenAI 兼容 LLM 后把命中原文作为事实上下文，减少编造。
- **知识库**：规范/制度/预案/演练/手册登记与检索；演示文档不冒充正式规范。

### 报表与上报

- 水位月报、雨量月报、安全监测汇总 XLSX。
- **运行指标**：`/metrics` 暴露 HTTP 请求/延迟、接入点数、预警触发、通知发送、在线测站与未闭环预警；响应头带 `X-Request-ID` 与 `X-Process-Time-Ms`，可选 JSON 访问日志。
- 整编报告 HTML/DOCX：工程概况、监测概况、测站统计、测点考证表、水位/雨量月报、监测过程线、**安全监测专章**（断面与测点、本期渗压特征值与预警次数、月末浸润线快照含设计差值、渗压—库水位相关摘要）、预警巡检、附录 A 数据质量、附录 B 危险源与隐患、附录 C 堤防台账、附录 D 异常值处理记录、签署与盖章页；未登记断面时该章只输出说明而不编造数据。
- **对象报告与时间轴报告**：`GET /api/reports/object.docx`（单对象观测资料报告：基本信息、考证、统计、过程线、预警、质量与签署）、`GET /api/reports/combined.docx`（多对象时间轴报告：对象清单、统一时间轴采样表、逐对象章节，一次最多 12 个测站）、`GET /api/reports/deformation.docx`（GNSS 变形监测报表：网点、三分量统计、合位移过程线、阈值判定）；报告取数优先用派生量小时快照，避免曲线修改后历史数字漂移。
- **省市平台上报**：快照打包、HMAC-SHA256 签名、`X-Batch-Id` 幂等约定、失败重试、最近成功批次与本地最新观测对账；设置 `PROVINCE_REPORT_ENABLED=1` 后按间隔自动上报，也可在报表页手动推送/重试。

## 页面

侧边栏：值班台（总览、预警、值班交接、值班一页纸、巡检、巡检配置）、监测感知（水情监测、工情监测、安全监测、视频识别复核、气象监测、白蚁危害监测、入侵检测告警）、预报预警（水情预报、纳雨能力、监测预报预警、正反演分析、溃坝影响）、调度运用（调度工作台：计划、指令、闸门操作票；兴利调度：供水计划、放水台账、生态流量）、安全应急（应急响应、安全鉴定、病险水库、除险加固、降等报废、风险防控、堤防运管）、监督考核（运行管理督查、考核评价、运行管理矩阵）、档案与资料（一库一档、水库名录、库容曲线、管理台账、报表、知识库）、设备与管护（设备运行监控、测站管理、视频通道、数据接入、数据质量、管护运维）、综合展现（多库总览、一张图、数字孪生）、系统管理（系统设置、Agent 扩展、用户管理、操作日志、系统状态）；顶栏常驻「数字孪生」大屏入口与「Agent 助手」全局抽屉（Ctrl/⌘+K）。

专题模块（白蚁、入侵、病险、降等报废、督查、考核、溃坝影响）均有真实接口与页面：台账登记、人工上报/检查记录、整改销号与考核取数直连 API，**设备自动采集未接入时明确标注、不展示模拟数据**；有接口的模块（水情、工情、安全、气象、视频识别复核、数据质量、水库名录、库容曲线、安全鉴定、除险加固、设备、测站、视频通道、数据接入、纳雨能力、正反演、监测预报预警、调度运用、兴利调度、多库总览、值班交接、值班一页纸、应急响应、附件）同样直接读真实 API。

## SL651 设备模拟

```bash
# HTTP 单次（默认上游水位站 3120010001）
../.venv/bin/python scripts/sl651_simulator.py --once

# HTTP 每 5 秒；水位超过 185.6m 触发 1 级预警
../.venv/bin/python scripts/sl651_simulator.py --interval 5 --level-base 185.7

# TCP 监听
../.venv/bin/python -m app.sl651_server --port 9500
../.venv/bin/python scripts/sl651_tcp_client.py --once --level-base 185.7

# TCP 压测（10 连接 × 20 帧）
../.venv/bin/python scripts/sl651_tcp_stress.py --connections 10 --frames 20
```

协议编解码在 `app/services/sl651.py`。真实 RTU 上线前必须做一次字段偏移、时区与 CRC 比对。

## 断网续传

```bash
../.venv/bin/python scripts/backfill_simulator.py --hours 24 --interval 10 --replay
```

- `POST /api/ingest/backfill` 同一 `batch_id` 重复提交返回原结果。
- `GET /api/ingest/quality?station_id=&metric=&hours=24` 返回实际/应有样本、缺失、超采样、缺口段。
- 移动端巡检离线队列使用 `client_uuid` 幂等，断网重试不会重复写记录。

## 数字孪生

平台内嵌同源三维应用 `/twin-app/`，读数来自 `/api/twin/context`。登录后的默认入口就是全屏大屏 `#/twin-screen`；此外控制台顶栏常驻「数字孪生」按钮直接进同一块大屏，侧边栏「数字孪生」进平台内嵌页 `#/twin`，直接打开 `/twin-app/?site_id=1` 是独立全屏页。没有可用水库或本包未带三维产物时，`/` 自动回退到控制台首页，不会停在无法继续的提示页。三维产物随平台离线包交付，不再依赖独立的 `127.0.0.1:8100` 开发服务：

```bash
# 在仓库根目录构建；产物写入 platform/app/static/twin/
make twin
```

- 构建入口在 `demos/reservoir-twin/app/`，Vite 只打包 Vue 3 + Three.js + TresJS 和水库场景，主包约 1.2MB；3DGS 的 Spark 运行时单独成块并懒加载。`make twin` 还会用示意地形生成两份合成底板资产（`static/twin-assets/`：3DGS 点云与 16 块 3D Tiles 瓦片），均为本项目自生成、可随离线包分发。静态资源无 CDN/远程字体。
- 三维端可在“分析工具 → 底板”切换 3DGS / 3D Tiles / 示意地形，状态里写明“合成资产，非现场实景”；现场接入真实倾斜摄影/BIM 时只换配置。
- 平台页通过 `postMessage` 完成握手：三维应用发 `ros:twin-ready`，父窗口回 `ros:auth`（5 分钟 scoped token）；父窗口还可发 `ros:focus`（定位测点）和 `ros:view`（总览/上游水尺/下游水尺/巡航/复位），三维应用回 `ros:twin-state`（平台模式、站点、当前测点、巡航、数据时间、错误）；场景内换库时三维应用发 `ros:request-site`，「带画面问数」发 `ros:open-assistant`（父窗口带当前画面上下文打开 Agent 抽屉）；焦点在三维画布按 Esc 时发 `ros:exit-screen` 请求退出全屏大屏。
- 直接打开 `/twin-app/?site_id=1` 时，页面用 HttpOnly 刷新 Cookie 换取访问令牌，再换取 scoped token，自动进入平台实时模式，并显示“返回平台”；未登录时明确显示“演示数据”，不冒充实时。
- 平台内嵌页提供定位测点、场景视角、巡航/复位、全屏、新窗口和深链接 `#/twin?station=<三维测点>`；一张图测点卡可直接跳转到对应三维测点。
- 底部「水位过程」面板把历史实测（实线）、最近预报（虚线）和汛限参考线画在同一张过程线上，拖动曲线即定位时刻，可收起成一行。平台模式不提供场景布景面板：时间由时间轴帧驱动、天气跟随站址、画质按像素预算自动、曝光按昼夜自动；演示页 `/twin-app/` 仍保留时间/天气/画质/曝光设置。
- 焦点在三维画布时 Esc 由三维应用转出 `ros:exit-screen`，大屏仍可用 Esc 退出。
- 全屏大屏 `#/twin-screen` 只有三维画面：不加载控制台侧栏/顶栏，也没有额外的窗口标题栏。水库名、平台状态、时间与天气、「返回后台」都在场景自带的 HUD 头里（`?screen=1` 触发），Esc 同效；从控制台点进来时退出回原页，登录后默认落在这里时退出回控制台首页（巡检员 `/inspection`，其余 `/overview`）。定位测点用左侧测点列表，切库回后台操作，全屏用浏览器 F11。内嵌页的「大屏模式」按钮会带上当前测点跳转。两个入口共用 `pages/twin/useTwinSession.ts` 的 token 与握手逻辑。
- 三维地形/坝体/水尺为程序化示意，不是真实测绘成果；未接 DEM/倾斜摄影/BIM。
- **水库业务口径的三维表达（feedback-r2）**：详情卡分层库容梯图（死/兴利/防洪/调洪区间 + 当前水位与库容）；测压管画管体与水柱（按管口/管底高程与测压管水位定高），同断面水面连成浸润线、按断面分组不跨断面连线；闸门四片闸叶按 `gate_no` 逐孔驱动，面板给立面图（坎高程、门高、最大开高、当前开度与开度高程、单孔流量）；量水堰画堰槽/堰板与水位面，水面随堰上水头抬升（只表达水头变化）；GNSS 基准墩/监测墩、位移矢量与指北针（复用站址北偏角）。几何一律从台账字段换算，不在场景里写死第二份数据；参数缺失显示未配置。
- 新增两个只读推演接口：`GET /api/twin/flood`（简化运动波洪水演进：断面到达时间与峰值水深）与 `GET /api/twin/control/rehearse`（闸门控制沙盘：库容曲线 + 水位—流量曲线 + 比例积分控制）。沙盘固定返回 `simulated=true`、`dispatched=false`、`command_id=null`，不写库、不下发。
- 另有 `GET /api/twin/weir`（堰体参数、堰上水位、堰流公式流量与阈值）与 `GET /api/twin/gate`（逐孔开度、开高、坎高程与单孔计算流量），供三维端按需拉取。
- 视频来源走 `context.video_sources`：只有登记了同源回放文件的通道才可播，且固定标 `simulated=true`（演示回放，非现场实时）；没有回放文件的通道显示“未接入”。
- Cesium 三维大屏独立位于 `/cesium-preview/real.html`（瑞士罗桑大坝，swissALTI3D 0.5 m 高程 + SWISSIMAGE 10 cm 影像，瑞士官方开放数据，非中国水库；页面常驻署名，无实时遥测，水位只能从记录水面向上推演）与 `/cesium-preview/`（合成场景对照片），平台内嵌孪生页在预览产物存在时提供入口。根目录执行 `make cesium-preview` 安装锁定依赖并构建；资源与 Worker 全部同源，随离线包交付。此预览使用合成地形和示意土石坝，不绑定真实水库、不显示实时业务读数，水位滑杆仅用于视觉演示。原孪生入口与鉴权协议保持原样。详见 [`demos/cesium-preview/README.md`](../demos/cesium-preview/README.md)。
- 开发调试仍可在 TvT 基座运行 `npx cross-env FES_ENV=predev fes dev --port 8100`；修改 `demos/reservoir-twin/` 后执行 `make twin` 更新平台产物。

## 部署与安全

```bash
# 备份数据库 + uploads
scripts/backup.sh

# 恢复（覆盖当前数据，必须显式确认）
scripts/restore.sh backups/reservoir-os-*.tar.gz --yes

# 离线包（建议 WITH_WHEELS=1）
WITH_WHEELS=1 scripts/build_offline_package.sh

# Docker / Colima
docker compose -f deploy/docker-compose.yml up -d --build
```

已实现安全基线：访问令牌只存内存、刷新令牌 HttpOnly Cookie、JWT UTC、PBKDF2 60 万次、密码策略、登录失败锁定、四角色 RBAC、按水库隔离（空站点范围=无权，升级迁移自动回填旧用户）、管理员用户管理、写审计、CSP/安全响应头、附件下载鉴权（作用域 Cookie 或 Bearer）、上传校验去 EXIF、未配置叫应留痕。`SEED_DEMO=0` 生产模式检测到默认 JWT/设备密钥/管理员密码会拒绝启动；生产默认关闭 `/docs`，`/metrics` 未配置令牌时拒绝访问。

上线前仍需：HTTPS、CORS 白名单、默认密码替换、关闭演示数据、备份演练、日志轮转、等保测评、信创适配。详见 [`docs/tech/DEPLOYMENT.md`](docs/tech/DEPLOYMENT.md)。

## 数据库迁移

- 初始基线：`migrations/versions/e28aebe024e3_initial_schema.py`（16 表）
- 运管能力：`migrations/versions/9b2fc3db650d_operations_capabilities.py`（堤防/风险/资源/处置/资产/管护/档案/知识库/上报/流量曲线 + 新字段）
- 备件/SLA：`migrations/versions/3255afbdb46c_spare_parts_and_service_contracts.py`（备件库存、运维/SLA 合同）
- 测点台账/质量/平台巡检：`migrations/versions/82eaee10a565_station_instruments_quality_and_.py`
- 高级预警模型/唯一索引：`migrations/versions/a1b2c3d4e5f6_alarm_models_and_ingest_scale.py`
- 后台任务租约/用户站点范围回填：`migrations/versions/b2c3d4e5f6a7_service_leases_and_user_scope.py`
- 资产全生命周期/测站台账/资产文档：`migrations/versions/c3d4e5f6a7b8_asset_lifecycle_station_ledger_docs.py`
- Agent 会话/技能包/MCP 服务：`migrations/versions/d4e5f6a7b8c9_agent_conversations_skills_mcp.py`
- 视频水尺通道/标定/读数：`migrations/versions/cf1257bbbae6_video_gauge_channels_calibrations_.py`（含通道离线预览 `b7c1d2e3f4a5`）
- 降雨预报：`migrations/versions/d5e6f7a8b9c0_rainfall_forecasts.py`
- 库容曲线/预报运行：`migrations/versions/e6f7a8b9c0d1_capacity_curves_forecast_runs.py`
- 闸门启闭与视频测量关联：`migrations/versions/f8a9b0c1d2e3_gate_operations_measurement_link.py`
- 气象拉取状态：`migrations/versions/b2c3d4e5f6a8_weather_fetch_status.py`
- 调度指令/值班交接/档案附件：`migrations/versions/c9d0e1f2a3b4_dispatch_duty_attachments.py`
- 应急响应事件：`migrations/versions/d0e1f2a3b4c5_emergency_events.py`
- 预报参数与率定曲线：`migrations/versions/e1f2a3b4c5d6_forecast_parameters_rating.py`
- 兴利调度（供水计划/放水台账/生态流量）：`migrations/versions/f2a3b4c5d6e7_supply_ecological.py`
- 危险源/预警/预报证据收口：`migrations/versions/a3b4c5d6e7f8_hazard_alarm_forecast_evidence.py`
- 大坝安全断面：`migrations/versions/b4c5d6e7f8a9_dam_sections.py`
- 闸门运行记录：`migrations/versions/c1d2e3f4a5b6_gate_operation_record.py`
- 考核评价：`migrations/versions/b5c6d7e8f9a0_assessment_indicators_scores_runs.py`
- 督查/病险/降等/白蚁/入侵/溃坝专题：`migrations/versions/c6d7e8f9a0b1_supervision_defect_decommission_termite_intrusion.py`
- 白蚁装置状态拆分：`migrations/versions/d7e8f9a0b1c2_termite_device_status_split.py`
- 开闸下游通知对象：`migrations/versions/c2d3e4f5a6b7_dispatch_downstream_notice.py`
- 周期养护计划：`migrations/versions/d3e4f5a6b7c8_maintenance_plans.py`
- 巡检补录防伪标记：`migrations/versions/e4f5a6b7c8d9_inspection_backfill_flags.py`，当前共 31 个版本、69 张业务表

```bash
DATABASE_URL=postgresql+psycopg://user:pass@host/db ../.venv/bin/python -m alembic upgrade head
```

旧 SQLite 库升级前先备份；结构与基线一致时先 `alembic stamp e28aebe024e3` 再 `upgrade head`。生产可设 `USE_ALEMBIC=1` 启动自动升级。

## 测试

```bash
cd platform
../.venv/bin/python -m pytest -q --cov=app
# 401 passed，覆盖率 85%（2026-10-30 实测）

# 前端检查
cd frontend && npm run typecheck && npm run lint && npm run test

# 浏览器冒烟（自行启动临时库服务）
../.venv/bin/python scripts/e2e_smoke.py

# 接入基准（临时库，结束自动清理）
scripts/run_benchmark.sh --points 100000 --batch-size 500 --concurrency 4
```

覆盖：SL651 编解码/切帧、HTTP/TCP 入库、批量去重/唯一索引、补传/质量、阈值/变化率/趋势/外推/复合预警、抑制/升级叫应、巡检/照片/离线幂等、地图/孪生、矩阵、管理台账、堤防、六项机制、资产/管护/鉴定、流量、预报预演、库容曲线/降雨预报/气象拉取、调度指令/值班交接、应急响应、视频水尺复核、知识库/RAG、省市上报签名与重试、登录锁定/改密、报表/迁移、时区、`/metrics`。

## API 速览

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/login`、`/refresh`、`/change-password` | 登录、刷新会话、改密 |
| GET/POST/PATCH | `/api/auth/users` | 管理员账号、角色、水库范围、停用 |
| GET | `/api/sites`、`/stations`、`/dashboard/*` | 水库/测站/总览/时序/面雨量/多库概览/蓄量与调蓄（`/dashboard/storage`） |
| GET | `/api/monitoring/export`、`/api/monitoring/completeness` | 整站时段观测 CSV（含质量列、截断标记）、到报率 |
| GET | `/api/system/jobs` | 后台任务健康（租约续租状态与最近产出，分开报告） |
| PATCH | `/api/sites/{id}`、`/api/stations/{id}` | 特征水位/责任体系/测站参数 |
| GET | `/api/audit-logs`、`/api/health`、`/api/meta` | 审计、健康、版本与能力清单 |
| POST | `/api/ingest/*` | 观测、SL651、补传（`X-API-Key`） |
| GET/POST/PATCH | `/api/alarm-rules`、`/alarms`、`/notifications/*` | 五类规则、预警、叫应通道/短信测试/失败重试 |
| GET | `/metrics`、`/api/metrics` | Prometheus 文本指标（可设 `METRICS_TOKEN`） |
| GET/POST | `/api/inspection/*` | 点位/路线/任务/记录/照片/隐患/二维码 |
| GET | `/api/monitoring/completeness` | 按测站登记间隔的到报率/完整率 |
| GET/POST/PATCH | `/api/dispatch/*` | 调度计划、调度指令（拟令/下达/回令/关闭/取消）、闸门操作票、下游通知对象、汇总 |
| GET/POST | `/api/duty/*` | 值班安排、交接班、叫应台账与叫应率 |
| GET/POST/PATCH | `/api/emergency/*` | 应急响应事件（启动/更新措施/结束/复盘）、预案演练汇总 |
| GET/POST/PATCH | `/api/supply/*` | 年度供水计划、放水台账、生态流量核定与达标率 |
| GET/POST/PATCH | `/api/assessment/*` | 考核指标模板、自动取分与人工评分、多库排名、期间快照、CSV |
| GET/POST/PATCH | `/api/supervision/*` | 运行管理督查任务、问题清单、整改与销号 |
| GET/POST/PATCH | `/api/dam-condition/*` | 病险认定（含限制运用）、降等报废申请→批复→生效 |
| GET/POST | `/api/termite/*` | 白蚁监测桩/诱饵站台账、人工检查、转防治工单 |
| GET/POST | `/api/intrusion/*` | 入侵告警（设备密钥推送/人工上报）、知悉与关闭 |
| GET/POST | `/api/dam-break/*` | 溃坝下游对象台账与静态影响判读 |
| GET/POST | `/api/safety/*` | 大坝安全断面、浸润线剖面（多断面、测压管几何与预警高程）、渗压—库水位相关图、GNSS 变形网（`/deformation`） |
| GET/POST | `/api/manual-observations/*` | 人工观测录入（写入 measurements 主链；到报率与考核统计排除人工补数） |
| GET | `/api/gis/state` | 一张图 24 小时时间轴回放 |
| GET/POST/PATCH/PUT | `/api/video-gauge/*` | 视频通道、水尺标定、识别读数与人工复核、平台接入状态 |
| GET | `/api/twin/snapshot` | 孪生快照（scoped token） |
| GET | `/api/twin/weir`、`/api/twin/gate` | 量水堰、闸门逐孔开度与单孔流量（scoped token） |
| GET | `/api/derived/history`、`/api/derived/at` | 派生量小时快照：历史时段与指定时刻的蓄量/库容口径 |
| GET/POST/PATCH | `/api/management-records/*` | 管理台账登记与附件上传 |
| GET/POST | `/api/dike/*` | 堤防分段与汇总 |
| GET/POST | `/api/risk/*` | 危险源、风险分级、资源、处置、六项机制看板 |
| GET/POST | `/api/ops/*` | 资产与全生命周期审批、管护工单、档案鉴定、备件、SLA 合同、平台巡检、流量、闸门、运维体检 |
| GET/POST | `/api/stations/import`、`/api/instruments` | 测点 CSV 导入、仪器履历、检定证书 |
| POST/PATCH | `/api/quality/scan`、`/api/measurements/{id}/quality` | 异常值扫描、质量标记 |
| GET/POST/PUT | `/api/forecast/*` | 简化预报、闸门预演、库容/泄流曲线、降雨预报导入与拉取、入库反推、预报预警、历史相似过程、预报精度 |
| GET/POST | `/api/knowledge/*` | 知识库文档、检索与附件上传 |
| GET/POST | `/api/reporting/*` | 省市上报状态/推送/重试/日志 |
| GET | `/api/reports/*.xlsx`、`/integrity.*`、`/hydrology.*`、`/briefing.html`、`/object.docx`、`/combined.docx`、`/deformation.docx` | 报表、整编报告、水情月报、值班一页纸、单对象报告、多对象时间轴报告、GNSS 变形报表 |
| GET | `/api/matrix/overview`、`/api/assistant/ask` | 矩阵、助手（旧问答） |
| POST | `/api/assistant/chat` | Agent 助手 SSE 流式（事件：message_start/tool_call/tool_result/text_delta/message_end） |
| GET/DELETE | `/api/assistant/conversations*` | 会话列表、消息回放、删除 |
| GET | `/api/assistant/capabilities` | 工具/技能/MCP 能力清单 |
| GET/POST/PATCH/DELETE | `/api/assistant/skills`、`/api/assistant/mcp*` | 技能包与 MCP 服务管理（admin） |

OpenAPI：<http://127.0.0.1:8796/docs>

## 当前边界（必须向客户说明）

- **视频监控/GB28181**：平台侧已支持通道台账、离线样例预览、识别留痕与复核；实时视频、云台、切片仍需摄像头、WVP-GB28181-pro、ZLMediaKit 现场联调。视频水尺识别由独立 gauge 服务承担，真实画面与比测需现场样本。
- **真实 RTU**：SL651 已模拟验证，仍需现场联调字段偏移、时区、北斗链路。
- **洪水预报/联合调度**：当前为简化水量平衡外推，不是专业模型；不得作为调度依据。
- **短信/企微/省市上报**：代码与留痕已实现，需客户提供网关、密钥、接口字段。
- **等保/国密/信创/检测报告/软著**：未取得第三方测评或证书，需项目阶段投入。
- **大模型**：Agent 助手走 OpenAI 兼容接口（当前演示配置 DeepSeek）；未配置时降级为本地规则回答，只在站内明示。外部 MCP 服务结果标注来源，不冒充平台实测数据。
- **SQLite 单机**：开发机短时基准约 1.9 万点/秒（100k 点、批量 500），但这不是生产容量承诺；多库/市级部署请切 PostgreSQL，并补 72 小时浸泡、混合负载与故障注入后再谈 SLA。
- **数字孪生**：平台只向 iframe 传递 5 分钟有效、仅限 `/api/twin/*` 的 scoped token；三维应用默认同源 `/twin-app/`，CSP `frame-src 'self'`。如需外接其他三维地址，用 `TWIN_FRAME_ORIGINS` 配置来源并同步 `frame-src`，不要把完整登录 token 放进 URL 或 iframe 存储。
- **附件**：巡检照片/检定证书不再匿名可访问；浏览器登录后通过 HttpOnly Cookie 读取，API 客户端可用 Bearer。

## 目录

```
platform/
  app/
    api/          auth/core/ingest/alarms/inspections/reports/twin/matrix/
                  dike/risk/operations/forecast/knowledge/reporting/assistant/
                  quality/audit/stations/dispatch/duty/emergency/video_gauge
    services/     sl651/alarm_engine/notifications/rag/forecast/reporting/reports/observability
    static/       React 控制台、孪生产物、Leaflet 底图、PWA、视频水尺样例
    models.py     69 张业务表
  migrations/     Alembic 基线与增量（31 个版本）
  scripts/        模拟器、接入压测、浏览器 E2E、备份、恢复、离线包、数据保留
  deploy/         Dockerfile、compose（db/app/sl651/backup）、nginx、离线安装说明
  tests/          401 项 pytest
```
