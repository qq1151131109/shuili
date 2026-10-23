# 水利数字孪生 · 开源参考项目清单

来源:2026-10 开源生态调研两轮(第一轮「平台层空白 + 模型层成熟 + 工程层靠拼装」,第二轮补齐遥感解译/国标视频/3DGS/大模型四条业务线)。
克隆日期:**2026-10-14**(两批共 51 仓),全部为 `--depth 1` 浅克隆快照,每仓提交号见下表。

## 目录总览

| 分层 | 目录 | 内容 | 适配结论 |
|---|---|---|---|
| 行业专用层 | `01-industry/` | 国内水利行业罕见真开源平台 + 研究级仿真 | 平台层空白,没有免费竞品;rmatrix/hydroMap 是最接近的国内同行 |
| 专业模型层 | `02-models/` | 真数字孪生的「核」:水力/地下水/调度/预报/需水模型 | 协议宽松,可商用嵌入,升级内核随便用 |
| 接入层 | `03-iot/` | SL651 水文规约解析 + IoT 平台 | 做「接现有监测平台」直接改 SL651 库,不用从零写 |
| 前端/可视化 | `04-frontend3d/` | three.js / Cesium / 大屏拼装 | demo 底座 + 县域 lite 版交付的工具链 |
| 摄影测量/图生3D | `05-photogrammetry/` | 无人机照片 → 实景三维 → 3D Tiles | 无人机航拍重建零成本链路 |
| 时序存储 | `06-storage/` | TimescaleDB | 时序库选型(注意 InfluxDB 3 开源版只留 72h 数据,已排除) |
| 遥感解译层 | `07-remote-sensing/` | SAM2/Grounded-SAM + 遥感专用工具链 | 首选业务线(图斑解译)的算法底座 |
| 国标视频层 | `08-video/` | GB28181 平台 + 流媒体 + NVR + 轻量 OCR | 河道保洁取证/四乱监控的完整 MIT 栈 |
| 3DGS 实景层 | `09-gaussian-splatting/` | 训练/编辑/three.js 渲染 | 无人机照片→实景三维的升级路线 |
| 大模型应用层 | `10-llm/` | RAG + 多模态 + ASR | 县域「防汛大模型」交付全家桶 |

---

## 01-industry · 行业专用层

| 目录 | 项目 | 上游 | 协议 | 快照 |
|---|---|---|---|---|
| `qiantong-rmatrix` | 千桐智水·现代化水库运行管理矩阵平台(四全/四制/四预/四管大屏) | gitee.com/qiantong-smartwater/rmatrix | Apache-2.0 | d0931a6 (2026-07-31, develop) |
| `qiantong-hydroMap` | 千桐智水·水利一张图平台(GIS+大屏可视化,demo: hydro-map-demo.qiantong.tech) | gitee.com/qiantong-smartwater/hydroMap | Apache-2.0 | c743dbf (2026-07-31, develop) |
| `hydromodel` | 新安江等水文模型 Python 实现(264★) | github.com/OuyangWenyu/hydromodel | **GPL-3.0(传染,注意)** | 89d7a8e (2026-08-18) |
| `DHALSIM` | 供水管网数字孪生仿真(研究级,68★) | github.com/Critical-Infrastructure-Systems-Lab/DHALSIM | MIT | 51a5e00 (2025-09-18) |

> rmatrix / hydroMap 是国内厂商真开源的孤例(Apache-2.0,2026-10 仍在更新),既是参考实现也是潜在竞品情报。

## 02-models · 专业模型层(往真数字孪生升级的内核)

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `pyswmm` | pyswmm | 雨洪/管网水力模拟(SWMM 的 Python 封装) | BSD-2 | 97cb36f (2026-10-01) |
| `flopy` | flopy | 地下水模拟(MODFLOW 6 前处理) | **公有领域(CC0/USGS)** | f29652c (2026-10-09) |
| `pywr` | pywr | 水库/水资源调度优化 | **GPL-3.0(传染,注意)** | 28cfe05 (2026-06-08) |
| `neuralhydrology` | NeuralHydrology | LSTM 来水/径流预报 | BSD-3 | 9528d1d (2026-10-10) |
| `hydromt` | HydroMT | 自动准备模型底板数据(DEM/土地利用) | MIT | 53aa0af (2026-09-29) |
| `aquacrop-ospy` | AquaCrop-OSPy(Python 版) | 灌区作物需水 | Apache-2.0 | b0560c4 (2026-09-23) |
| `aquacrop-os-matlab` | AquaCrop-OS 原版(Matlab) | 同上,原版内核 | Apache-2.0 | d4d2e8c (2022-08-01) |
| `pysteps` | pysteps | 雷达回波外推降水临近预报(清华 NowcastNet 无官方开源,这是可落地的那个) | BSD-3 | f4ebd1d (2026-10-08) |

## 03-iot · 接入层(SL651 规约 + IoT 平台)

| 目录 | 项目 | 说明 | 协议 | 快照 |
|---|---|---|---|---|
| `sl651-python` | wainshine/SL651 | SL651-2014 Python 解析,自带设备模拟器方便联调 | Apache-2.0 | 5b02471 (2026-09-14) |
| `sl651-java-kukpt` | kukpt/hydrological | Java/Netty,覆盖 M1/M2/M4 报文、定时上报、链路维持 | MIT | 3896d27 (2026-09-16) |
| `sl651-java-wei` | handsomestWei/sl651-2014 | Java/Netty 另一实现(47★) | Apache-2.0 | 72442d5 (2024-12-18) |
| `jetlinks-community` | JetLinks Community | 国产 IoT 平台(6.6k★,中文文档) | Apache-2.0 | d81b571 (2026-08-28) |
| `thingspanel-go` | ThingsPanel 后端(Go) | 国产 IoT 平台 | Apache-2.0 | e20707f (2026-10-13) |
| `thingspanel-frontend` | ThingsPanel 前端(Vue) | 同上 | Apache-2.0 | ef1eb7e (2026-10-13) |
| `dgiot` | DGIoT | 国产 IoT 平台(Erlang) | Apache-2.0 | 25058b4 (2026-09-09) ⚠ blobless |
| `thingsboard` | ThingsBoard **锁定 v3.9.1** | 4.4+ CE 转 BSL,3.x 末版才是干净 Apache-2.0 | Apache-2.0 | 2582981 (2025-02-14, tag v3.9.1) ⚠ blobless |
| `node-red` | Node-RED(IBM,23.7k★) | 低代码数据流:SL651→MQTT→库的胶水层,现场调试神器 | Apache-2.0 | cd7d82a (2026-10-13) |

## 04-frontend3d · 前端/可视化底座

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `three.js` | three.js(116k★) | demo 现用底座,离线商用零风险 | MIT | 286e2d8 (2026-10-13) |
| `cesium` | CesiumJS | 大范围灌区/影像底图地理承载;不用 Cesium ion 也能完全离线(自建切片) | Apache-2.0 | fa536f8 (2026-10-13) ⚠ blobless |
| `3d-tiles-tools` | 3D Tiles Tools | mesh → 3D Tiles 转换工具链一环 | Apache-2.0 | 4ca692e (2026-07-24) |
| `go-view` | GoView | 大屏低代码拼装 | MIT | 7d88704 (2025-12-25) |
| `DataRoom` | DataRoom | 大屏低代码拼装(国产,gitee) | Apache-2.0 | 2b40c6a (2026-09-29) |
| `maplibre-gl-js` | MapLibre GL JS(11.9k★) | 免费的 Mapbox GL 替代,矢量瓦片地图 | BSD-2 风格 | a49fea4 (2026-10-14) |
| `PMTiles` | PMTiles(protomaps) | **单文件瓦片包——内网/离线交付杀器**,规范本身 CC0 | BSD-3 | aec8fa1 (2026-09-16) |
| `tippecanoe` | tippecanoe(Mapbox) | GeoJSON → 矢量瓦片 | BSD-2 | b70a678 (2026-06-29) |

### 浏览器三维底座二批(2026-10-23 本机克隆+实测,Mac 无独显)

> 背景:放弃 UE5 路线后(无显卡),转向纯浏览器三维数字孪生底座。原 51 仓克隆在另一台 Linux 机器上,本机为第二批精选。

| 目录 | 项目 | 说明 | 协议 | 快照 |
|---|---|---|---|---|
| `three-vue-tres` | TvT.js(ICEGL,2.4k★) | **首选底座**:Vue3+TresJS+Three.js 插件化生态,341 个现成内容(水体 45/GIS 26/工业场景 12/数字孪生应用 3/场景编辑器),带插件市场与源码导出链路 | Apache-2.0 | a1de582 (2026-10-16) |
| `Meteor3DEditor` | Meteor3D Pro(177★) | Three.js+Vue3 三维场景低代码编辑器(场景/资产/AI 场景三包,中文界面,新建/保存/层级/属性面板完整) | MIT | 3fe2570 (2026-10-16) |
| `onetwin-open` | OneTwin(444★) | 低代码数字孪生大屏平台(Vue2+element-ui,老栈未实测,与 GoView 定位重叠) | MIT-0 | 68bbaa0 (2026-07-08) |
| `threejs-learning` | threejs 园区示例(377★) | threejs+vue3 数字孪生园区展示(教程向,2024 停更) | MIT | 1330060 (2024-06-17) |
| `hydroMap` | 千桐智水·水利一张图 | 行业最对口:水系分区/对象检索/监测告警/水情等专题(GIS 一张图非三维;开源版仅前端;demo: hydro-map-demo.qiantong.tech,hydromap/hydromap123) | Apache-2.0 | f7e6cbe (2026-10-20) |

**首个落地产物**:基于 TvT.js 的水库数字孪生 Lite 插件已完成并实测(程序化地形/坝体/水面/站点,约 59 FPS),成品在 `demos/reservoir-twin/`。

**实测结论(2026-10-23,macOS 无独显,Chromium WebGL)**:
- TvT.js:`yarn install` 后 `npx cross-env FES_ENV=predev fes dev --port 8100` 起样例中心,341 个示例可点开,WebGL 实测 ~120fps,带 FPS/内存 HUD 与代码面板。样例源码都在 `src/plugins/<插件>/pages/*.vue`,单文件可拷。
- Meteor3DEditor:`pnpm install` 后 `pnpm --filter @meteor3d/scene-editor dev --port 8101`(vite 只绑 localhost),场景编辑器完整可用。
- 组合建议:**TvT.js 做底座**(插件化+样例多+Apache-2.0 免费商用),Meteor3D 当场景编辑工具,hydroMap 抄水利业务语义(专题页结构/图层分类/告警文案)。

## 05-photogrammetry · 无人机照片 → 实景三维 → 图生 3D

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `colmap` | COLMAP | SfM/MVS 三维重建(SfM 步骤) | BSD-3 | 6db3867 (2026-10-13) |
| `meshroom` | Meshroom | MVS 重建 GUI 管线(配 COLMAP) | MPL-2.0 | 7401abc (2026-10-12) |
| `trellis` | TRELLIS(微软) | 图生 3D,补闸门/机组等小品(需 16G+ 显存) | MIT | 442aa1e (2025-11-05) |
| `potree` | Potree(5.6k★) | 大规模点云 web 渲染(LiDAR/密集匹配点云) | BSD 风格(免费商用) | 5636cd4 (2026-01-08) |

> 链路:COLMAP(SfM) → Meshroom(MVS mesh) → `3d-tiles-tools` 转 3D Tiles → 进 Cesium/three.js。

## 06-storage · 时序存储

| 目录 | 项目 | 说明 | 协议 | 快照 |
|---|---|---|---|---|
| `timescaledb` | TimescaleDB | 水文时序库首选 | Apache-2.0(部分文件有专项条款) | 94c8214 (2026-10-13) |
| `iotdb` | Apache IoTDB(6.4k★) | 国产 Apache 顶级时序库——AGPL 的 TDengine 的干净替代,与 TimescaleDB 按生态二选一 | Apache-2.0 | 0a79a49 (2026-10-14) |

## 07-remote-sensing · 遥感图斑解译线(首选业务线的算法底座)

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `sam2` | Segment Anything 2(Meta,20k★) | 可提示分割底座模型,影像/视频通用 | Apache-2.0 | 2b90b9f (2024-12-15) |
| `grounded-sam` | Grounded-Segment-Anything(IDEA,17.8k★) | Grounding DINO + SAM:**文本提示分割**,零样本做「四乱」图斑 demo 的最快路径 | Apache-2.0 | 126abe6 (2024-09-05) |
| `segment-geospatial` | SAMGeo(吴秋生,4.2k★) | 卫星影像 + SAM 封装好的 Python 包 | MIT | 0d7a4ac (2026-09-20) |
| `torchgeo` | TorchGeo(微软,4.2k★) | 遥感数据集/预训练模型/采样器全家桶 | MIT | 6d3b845 (2026-10-13) |
| `open-cd` | Open-CD | 变化检测框架:两期影像对比找新增乱建/堆占 | Apache-2.0 | 790a197 (2026-06-15) |

> 检测头选型:YOLO 用 **YOLOX(10.7k★,Apache-2.0)**,别用 Ultralytics 全家(AGPL-3.0 红线);遥感基础模型微调可再补 terratorch(未克隆)。

## 08-video · 国标视频监控线(河道保洁取证/四乱,全 MIT 栈)

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `wvp-GB28181-pro` | WVP-GB28181-pro(7.4k★) | **GB28181-2016/部标 808/1078 国标视频平台**,接海康/大华/宇视,政府摄像头刚需 | MIT | b16439a (2026-10-08) |
| `ZLMediaKit` | ZLMediaKit(17.6k★) | 流媒体核心(RTSP/RTMP/WebRTC/HLS/FLV),wvp 的标配后端 | MIT | 08329b3 (2026-10-12) |
| `frigate` | Frigate(36.6k★) | NVR + 实时目标检测,给 IP 摄像头加 AI | MIT | b79e043 (2026-10-13) |
| `go2rtc` | go2rtc(14.4k★) | 万能取流/转码,各协议互转 | MIT | c245815 (2026-07-13) |
| `RapidOCR` | RapidOCR(8.1k★) | 轻量 OCR:台账数字化、报告自动生成 | Apache-2.0 | 7cfd3d9 (2026-10-13) |

## 09-gaussian-splatting · 3DGS 实景三维线(无人机照片→可交互实景)

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `gsplat` | gsplat(nerfstudio,5.8k★) | 3DGS 训练引擎(**替代非商用的 INRIA 原版**) | Apache-2.0 | 512d366 (2026-09-19) |
| `spark` | Spark(3.7k★) | **three.js 的 3DGS 渲染器,可直接嵌现有 demo 大屏** | MIT | 753fc48 (2026-10-12) |
| `supersplat` | SuperSplat(PlayCanvas,10.4k★) | 浏览器内的 3DGS 场景编辑/裁剪/压缩 | MIT | f2a1b49 (2026-10-05) |

> 链路:无人机航拍 → COLMAP 位姿(`05-photogrammetry/colmap`)→ gsplat 训练 → SuperSplat 修整压缩 → spark 在 three.js 大屏渲染。⚠️ INRIA 原版 gaussian-splatting(24.2k★)非商用协议,刻意未克隆。

## 10-llm · 大模型应用线(县域「防汛大模型」交付全家桶,全宽松协议)

| 目录 | 项目 | 用途 | 协议 | 快照 |
|---|---|---|---|---|
| `ragflow` | RAGFlow(92.2k★) | RAG 引擎(国产,中文文档):政策/规范/预案知识库 | Apache-2.0 | 629938c (2026-10-14) |
| `Qwen3-VL` | Qwen3-VL(20.1k★) | 多模态大模型:照片判读/报告读图,可微调 | Apache-2.0 | 9658872 (2026-01-30) |
| `FunASR` | FunASR(阿里,20.7k★) | 语音识别:巡查人员语音上报转结构化记录 | MIT | f793eae (2026-10-13) |

> 部署配套(未克隆,按需 pip 拉取):vLLM(93.7k★,Apache-2.0)本地推理、Ollama(183k★,MIT)演示环境。避雷:MaxKB 是 GPL-3.0、Dify/FastGPT 是 Apache+附加条款,嵌入式交付选 RAGFlow。

---

## 使用注意

- **浅克隆**:全部 `--depth 1`,只含最新快照,不含历史。要完整历史:`git fetch --unshallow`。
- **blobless 仓库**(cesium / thingsboard / dgiot,标 ⚠):用了 `--filter=blob:none`,按需下载文件内容——翻看源码时首次打开某文件会联网取一下,离线浏览不完整。要补全:`git fetch --refetch` 去掉 filter 重拉。
- **子模块未初始化**(colmap / meshroom 依赖较多):`git submodule update --init --recursive` 按需补。
- **thingsboard 锁在 tag v3.9.1**:上游 4.4+ CE 已转 BSL,商用别追新。
- **共 51 仓、总大小约 5.9G**(2026-10-14 两批克隆):大头为 three.js 941M、flopy 654M、torchgeo 589M、rmatrix 556M、maplibre-gl-js 336M、hydroMap 331M。
- **目录通配注意**:`0*/` 匹配不到 `10-llm/`(以 1 开头),写脚本用 `[01][0-9]-*/`。

## 协议红线(调研结论,交付闭源产品前必看)

- **GPL-3.0 传染**:`hydromodel`、`pywr` —— 可独立进程调用/服务化,别把源码混进闭源交付物。
- **AGPL 传染,刻意未克隆**:Grafana、pyorc(LSPIV 测流)、OpenMVS、FIWARE。
- **免费但非开源,不可随产品分发**:HEC-RAS(未克隆)。
- **BSL/商业限制**:ThingsBoard 4.4+(已用 v3.9.1 规避)、EMQX 5.9+、Mars3D(水印版「免费非开源」,未克隆)。
- **InfluxDB 3 开源版只保留 72h 数据**:水文场景直接排除,故未克隆。

## 协议红线 · 二轮补充(2026-10-14 核实)

- **AGPL-3.0(传染最强)**:Ultralytics 全家(YOLOv5/v8/11,62.5k★)→ 检测用 YOLOX(Apache-2.0);OpenDroneMap(仅可当内部工具);TDengine(25.2k★)→ 时序库用 IoTDB。
- **GPL-3.0**:MaxKB(23k★,知识库→用 RAGFlow);pysheds/GeoSeg/SFINCS(DEM/水文分析→用 WhiteboxTools,MIT)。
- **非商用**:INRIA 原版 gaussian-splatting(24.2k★)→ 训练用 gsplat(Apache-2.0)。
- **Apache-2.0 + 附加条款(可商用、有限制)**:Dify(禁多租户 SaaS、须保留品牌)、FastGPT。
- 干净且能打的组合:A 线 SAM2/Grounded-SAM/YOLOX、B 线 gsplat/spark/SuperSplat/PMTiles 栈、C 线 wvp/ZLMediaKit/Frigate/go2rtc、D 线 RAGFlow/Qwen3-VL/vLLM/FunASR、E 线 IoTDB/Node-RED/Superset——每条业务线都有「全宽松协议」方案。
