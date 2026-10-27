# 水库管理平台

面向水利局、水库管理单位的水库运行管理平台。主产品在 [`platform/`](platform/)，覆盖雨水情、安全监测、预警叫应、智能巡检、风险防控、堤防运管、管护运维、预报预演、报表整编、运行管理矩阵与省市上报。

后端 FastAPI + SQLite/PostgreSQL，控制台 React + Ant Design + ECharts + Leaflet；交付形态是可离线部署的软件包，不依赖外部云、CDN 或在线地图。

> 当前处于原型验证与商用化打磨阶段。真实设备、视频、短信/企微、省市上报接口未配置时，界面明确标注“未接入”，不伪造数据；预报预演为简化模型，标注“非专业洪水预报、不得作为调度依据”。

## 快速开始

```bash
make setup     # 安装后端与前端依赖（首次）
make dev       # 启动平台，默认 http://127.0.0.1:8796
```

- React 控制台：<http://127.0.0.1:8796/console/>
- 旧原生控制台：<http://127.0.0.1:8796/>（迁移验收前保留，与 `/console/` 并行）
- 全部命令：`make help`

## 常用命令

| 命令 | 作用 |
|---|---|
| `make setup` | 安装 Python 与前端依赖 |
| `make dev` | 启动 FastAPI + 已构建的 React 控制台（8796） |
| `make build` | 构建 React 控制台到 `platform/app/static/console/` |
| `make typecheck` | 前端 TypeScript 检查 |
| `make test` | 运行后端 pytest |
| `make demo` | 启动 `demos/web-demo` 网页演示（8795） |
| `make gauge` | 启动水尺识别 Demo（8765） |
| `make backup` | 备份平台数据库与上传附件 |

## 目录

| 路径 | 内容 |
|---|---|
| `platform/` | **主产品：水库管理平台**。FastAPI 后端、React 控制台、迁移、部署、测试与离线包，见 [`platform/README.md`](platform/README.md) |
| `gauge/` | 水尺全自动识别 Demo（OCR 刻度识别 + 水线检测，FastAPI 服务），见下方[水尺识别](#水尺全自动识别-demo)章节 |
| `demos/reservoir-twin/` | **水库数字孪生 Lite**：TvT.js（Three.js/Vue3）插件，程序化水库场景 + 监测站点 + 情景推演 |
| `demos/web-demo/` | Three.js + Spark 的独立网页演示，含本地运行所需的库与示例场景 |
| `docs/` | 产品方案、能力差距、指标基线、招投标与竞品分析 |
| `reference/README.md` | 开源参考项目清单、来源与许可注意事项；各仓库副本不纳入版本库 |
| `ue-project/ReservoirDemo/` | UE 5.8 C++ 项目描述、配置和相机交互源码 |
| `ue-project/scripts/` | 初始 UE 资产导入与关卡调整脚本 |
| `ue-assets/scripts/` | 旧演示模型生成脚本，作为技术底稿保留 |
| `visual-pilot/` | 独立视觉样片的资产来源清单、生成/导入/验证脚本及验收记录 |

## 平台能力与边界

- **已闭环**：雨水情/安全监测接入与过程线、预警规则与叫应、离线巡检（扫码/定位/照片/轨迹）、风险防控六项机制、堤防运管、管护运维、档案鉴定、简化预报预演、报表整编、省市上报适配、运行管理矩阵、知识库与助手。
- **外部依赖**：真实水位/雨量/渗压设备、GB28181 视频、短信/企微通道、省级平台字段规范、专业洪水模型；未配置时只显示状态，不返回假数据。
- **已知限制**：单机短时性能基线为 SQLite 实测，不构成生产容量承诺；详细验收口径见 [`docs/tech/IMPLEMENTATION-STATUS.md`](docs/tech/IMPLEMENTATION-STATUS.md) 与 [`docs/tech/PERFORMANCE.md`](docs/tech/PERFORMANCE.md)。

## 运行网页原型

```bash
make demo
```

浏览器访问 <http://127.0.0.1:8795/>。详细说明见 [demos/web-demo/README.md](demos/web-demo/README.md)。

## UE 与视觉验证

UE 引擎需自行按 Epic 的许可取得，仓库不包含引擎源码或二进制。UE 项目生成的 `Content`、构建缓存及打包程序也不在本次源码快照中；通过资产脚本重建的部分与剩余限制见 [视觉样片设计](visual-pilot/VISUAL-BRIEF.md)、[资产研究](visual-pilot/ASSET-RESEARCH.md)和[执行记录](visual-pilot/PROGRESS.md)。

现有自动化脚本有本机绝对路径 `/home/shenglin/Desktop/wave`，迁移到其他机器时需相应修改；本仓库暂不承诺新机器上一键复现完整 UE 场景。

可重新下载基础 CC0 评估素材：

```bash
python3 visual-pilot/scripts/fetch_evaluation_assets.py
```

来源、许可和逐文件校验信息见 `visual-pilot/manifest.json`。树木、外部模型等额外下载资产不随本次提交上传。

## 水库数字孪生 Lite（浏览器三维）

面向县域水库的浏览器三维演示，基于 [TvT.js](https://github.com/hawk86104/three-vue-tres)（Apache-2.0）做成插件，不依赖 UE、不依赖独显、不依赖外部模型或贴图。

- 长形库湾、山林、消落带和沿岸道路；动态反射水面、四孔重力坝、连续桥面、检修台阶、控制楼及四股泄流
- 6 个监测站点，点击定位与本次演示过程线；默认只展开关键水位标注，减少遮挡
- 日常巡检／暴雨预警／开闸泄洪三个预置；手动水位、开度、来水量；播放后按简化净入库量联动水位
- 可暂停、立即恢复基准、自动巡航；1280×720 与 1440×900 桌面布局已查看
- 新版包含反射与山林，旧版 59FPS 不能沿用；自动化内嵌浏览器有后台节流，未作新版固定帧率承诺

通过 TvT.js 加载水库插件，访问 <http://127.0.0.1:8100/#/plugins/reservoir/reservoir>。正式插件源码在 `demos/reservoir-twin/`，不单独维护应用启动入口或网页交付包。安装说明及三分钟演示流程见 [demos/reservoir-twin/README.md](demos/reservoir-twin/README.md)，证据记录见 [ACCEPTANCE.md](demos/reservoir-twin/ACCEPTANCE.md)。

> 演示数据，非真实测值；库容、泄流为简化公式估算，不可用于调度决策。

## 水尺全自动识别 Demo

无需自行训练模型、无需人工框选、无需手动标定。使用 RapidOCR 随包提供的 PP-OCRv4 预训练模型识别小数刻度，再自动关联刻线、估计水线位置并换算尺面水位。本地运行，不调用外部 AI API，也不上传图片；首次安装依赖需要联网。

### 启动

```bash
make gauge
```

打开 <http://127.0.0.1:8765>。选择内置样图或上传 JPG / PNG / WebP，点击“开始识别”。可以切换原图与标注图，修改阈值演示超限状态，下载 JSON。图片在内存中处理，上传接口不保存用户图片。

### 输出与当前能力

- 水尺区域、OCR 数字框、候选水线、尺面参考读数、耗时、阈值判断。
- 阈值规则为候选值严格大于阈值；无法读数时状态为 unknown，不返回“正常”。本 Demo 不发送通知，也没有连续帧确认。
- 优先支持竖直或轻微倾斜、清晰白底、标准小数 E 形水尺；至少需要三个一致的数字锚点。
- 按标准小数水尺以米解释。现场单位和水尺零点高程并不能从当前两张图片可靠核验；读数不等于绝对高程或河道水深。
- 水线检测当前使用白色尺面消失处的亮度变化，是单帧候选边界。脏污、阴影、尺面末端等也可能产生类似边界；尚未有训练过的水体分割模型或时序验证。
- 几何一致性及 OCR 分数不等于测量准确率，程序不会展示伪造的准确率或水位置信概率。
- 多柱整数水尺、分段高程关系、明显透视、夜间、雨雾、遮挡等尚不支持可靠测量。

已有摄像头样图输出约 0.36 m 的候选读数。多柱照片返回无法可靠读数，绝不将整数刻度直接解释为米。两张图片没有真值，不据此承诺厘米级精度。

### 验证

```bash
cd gauge && ../.venv/bin/python -m unittest discover -s tests -v
```

合成水尺使用独立指定的已知水线，验证水线变化时读数变化，以及空白图片、多柱整数样图的拒绝行为。合成图片用于软件测试，不能当作现场准确率验证。

#### 批量测试图片

`gauge/test_data/water_gauge/` 包含 68 张测试图片：40 张有真值合成图、8 张负例、用户两张实拍及增强共 14 张、6 张 Wikimedia 开放授权实拍。公开图来源、作者与授权元数据见 `public_sources.json`；公开图片的标注结果沿用各原图授权。`gen100/`、`camera_geometry/` 等可再生成的大体积数据不纳入版本库，用下方脚本重建。

```bash
cd gauge && ../.venv/bin/python scripts/generate_test_images.py
../.venv/bin/python scripts/evaluate_images.py
```

结果见 `gauge/test_data/water_gauge/results/report.md`、`results.csv` 和 `gallery.html`。图库展示标注图，点击查看原图，可以按类型和结果筛选。使用 `python3 -m http.server 8766 --bind 127.0.0.1 --directory gauge/test_data/water_gauge` 后访问 <http://127.0.0.1:8766/results/gallery.html>。

当前固定算法在 40 张有真值合成图上返回 27 张，均在 2 cm 内；其余 13 张无法读数。8 张负例中 2 张产生错误候选值（干尺末端、污渍）；6 张公开实拍均无法读数。这说明样式泛化与水线识别仍需改进，合成结果不能推导现场精度。算法快照随结果保留，测试没有训练或调整识别模型。

#### 摄像头角度与距离压力测试

`cd gauge && ../.venv/bin/python scripts/evaluate_camera_geometry.py` 对用户摄像头实拍做 5 种透视 × 5 档降采样，结果保存在 `gauge/test_data/water_gauge/camera_geometry/results/`。图库地址为 <http://127.0.0.1:8766/camera_geometry/results/gallery.html>。25 张中有 12 张输出；强侧向、俯视、组合透视分别仅 2/5、1/5、0/5 张输出。有输出样本较原图候选基线变化 0–1 cm，这不等于真实误差。

图像变换不等同于实地距离和角度，也未模拟三维遮挡，不能据此承诺安装范围。GPT-image 的近景、中景、远景、侧视、俯视、远景侧视提示词另存于 `gauge/test_data/water_gauge/gpt_image/camera_prompts.json`；当前尚未生成，需恢复图像生成访问后运行 `cd gauge && ../.venv/bin/python scripts/generate_gpt_test_images.py --camera`。

### 数据少时怎么办

先用现成模型验证整个识别链路，不从零训练。接下来从固定摄像头的连续视频中采集数据：按天气、昼夜、真实水位范围抽样，去掉近乎重复的帧，并保存失败案例。

几十张有代表性的人工核对图片可以开始定位问题，不能保证覆盖所有现场条件。人工核对水线位置和读数仅用于评估，不要求用户在运行时标定。刻度读错时优先调整裁剪和 OCR；水线定位持续失败时，再考虑预训练水体分割模型及现场微调。是否训练、需要多少标注，由实际失败类型和目标误差决定。

训练、调参、测试按不同时间段或天气划分；同一视频的相邻帧不能同时作为训练数据和独立测试数据。增强图片及合成刻度可补充训练和回归测试，但不能替代真实雨夜、反光和遮挡样本。

## 版本管理范围

保留源码、项目配置、文档与基础 Web 演示。排除下载工具、UE 引擎、参考仓库副本、大体积原始素材、构建/打包产物、日志及凭证。

项目包含第三方组件和样例资产，它们仍受各自许可约束。参见参考清单和素材来源记录；本仓库未为第三方内容另行授予许可。
