# Cesium 三维 GIS 视觉预览

本项目提供两个互相独立的页面：

| 页面 | 地址 | 内容 |
|---|---|---|
| 真实公开数据版 | `/cesium-preview/real.html` | 美国 Fontana Dam，真实 USGS 3DEP 高程 + NAIP 影像 |
| 合成场景样例 | `/cesium-preview/` | 程序化生成的虚构水库，用于对比与回归 |

两个页面共用同一套 Cesium 运行时与离线资源，但资产、数据来源与交互对象完全分开。

## 真实公开数据版（real.html）

这是用于判断“真实数据能达到什么观感”的页面，不是中国水库的成果，也不含任何实时遥测。

- 站点：Fontana Dam，美国田纳西河谷管理局（TVA），北卡罗来纳州小田纳西河。范围约 2.5 km × 2.5 km。
- 地形：USGS 3DEP Elevation 服务导出的 32 位浮点高程，原始 2048×2048（约 1.2 m），提交为 1024×1024（2.44 m）；渲染网格默认同为 1024²，用几何细节补偿纹理分辨率。
- 影像：USGS NAIP 正射影像（The National Map，源约 0.3 m）。服务单次导出上限使端到端约 0.85 m/px；分块抓取会被服务对齐像素网格而产生接缝，因此采用整幅导出。提交前把 DEM 派生的制图晕渲（西北光照）与锐化烘焙进影像，渲染时地形不再二次打光。
- 许可：两者均为美国政府公开数据（3DEP 公有领域；NAIP Public Domain with Attribution）。页面左下角常驻署名。
- 水面：以高程中记录的水面 509.1 m 为种子做连通泛洪，再按水面高程裁剪三角网得到库面；坝轴下游方向做硬裁剪，避免绕过坝肩漏到下游。
- 浅水颜色：由库面到岸线的距离场（`shore-distance.png`）驱动，不使用不存在的测深数据。
- 水位推演：只能从记录水面**向上**抬升（509.1 → 521.1 m）。公开 DEM 记录的是平坦水面而不是水下地形，降低水位在数学上等于抽干整个库，因此不提供向下的假推演。
- 对象锚点：主坝、溢洪道、厂房、开关站、取水口、观景台共 6 个，均由 4096² 影像叠加 50 m 网格判读得到，页面统一标注“位置判读”，不是测绘控制点。
- 边界：地形为一个有侧壁的三维地形块，边缘即公开数据的覆盖范围；没有向范围外虚构地形。

重新抓取（需要网络，构建不需要）：

```bash
cd demos/cesium-preview
npm run fetch-real   # 下载原始数据并生成提交用资产
npm run check
```

原始 2048² 高程下载到 `public/scenery/real/terrain-source.f32`，已 gitignore；提交的是降采样后的 1024² 资产。

独立、离线交付的 CesiumJS / WebGL 2 场景。地表使用 GPT Image 2 生成的正射影像风格纹理，地形、蓝绿色库湾、分格护坡土石坝、坝顶道路、闸房与管理建筑使用真正的三维几何，页面常驻显示 **“虚构水库 · 合成场景 / 非现场实景”**，没有真实站名、影像、DEM、测绘配准或实时业务数据。水位滑杆仅改变模型示意水面，不计算洪水、库容或调度结果。

## 构建与入口

需要 Node.js 22.12+（建议 Node 22 LTS）及 npm，依赖固定为 Cesium 1.146.0、Vite 8.3.5，完整依赖及校验值在 `package-lock.json` 中。

```bash
cd demos/cesium-preview
npm ci
npm run check
npm run build
```

构建自动运行数值与资产检查，直接读取已生成并随源码保留的 `public/scenery/`；**日常构建不需要 Python、NumPy 或 Pillow**。产物写入 `platform/app/static/cesium-preview/`，沿用项目已跟踪静态资源的发布方式。产物不是临时 dist；可随 `platform/` Docker / 离线包一起分发。

平台启动后打开 `http://127.0.0.1:8796/cesium-preview/`。返回平台链接固定同源 `/#/twin`。也可在仓库根运行：

```bash
python3 -m http.server 8798 --directory platform/app/static --bind 127.0.0.1
# http://127.0.0.1:8798/cesium-preview/
```

独立静态服务未运行平台时，“返回平台”只能链接到该服务的根路径；正式部署保持平台同源。不要直接 `file://` 打开，需要 HTTP 服务以读取二进制地形、模块与 Cesium 运行资源。开发可 `npm run dev`，访问终端显示端口的 `/cesium-preview/`；`npm run preview` 用于预览构建产物。

## 场景和操作

- **全景 / 大坝 / 库湾** 三个预设镜头；键盘 `1` / `2` / `3` 同效。复位回到全景，遵循系统减少动态效果设置。
- 左键平移、滚轮或双指捏合缩放、中键或 `Ctrl + 左键` 旋转俯仰、右键缩放；帮助按钮提供操作说明。
- 水位范围 131–153 m，默认 141 m，均为局部模型相对标高。库面用地形三角形与水位平面求交裁剪，坝前边界按上游坡面收束；坝顶模型标高 177 m。
- 图层开关控制山体、库面、工程道路、近景树林和工程标注；标注默认关闭。`Esc` 关闭浮层。
- 场景对象列表与三维点选双向定位，支持坝体、闸房、水位站、视频、管理区及取水塔详情。未接入设备/视频保持未接入。
- 页面显示无实时数据，不调用平台 API，不接收或存储登录令牌，不绑定平台站点。

## 本地资产与离线机制

- `src/main.js` 使用真正的 `@cesium/engine`：`CesiumWidget` / `Primitive` / `MaterialAppearance` / `GeometryPipeline` 渲染，避免引入含动态求值初始化的 Widgets/Knockout 组件；不放宽平台 CSP。本地 ENU 坐标通过数学锚点转至 Cesium ECEF。锚点不是模型实际所在地，页面不展示其经纬度。
- `src/geometry.mjs` 共享地形采样、网格绕序与水面裁剪逻辑，检查与渲染使用相同函数。
- `public/scenery/terrain.f32`：385×449 的 Float32 小端高程，172,865 顶点、344,064 三角形；地形延展超出预设镜头视野。
- `ai-orthophoto.png` 是 GPT Image 2 经 dmxapi 编辑自有数学布局图所得的 2048² 正射风格图，不是测绘成果。`apply_ai_albedo.py` 去除烘焙水域/坝体并依据高程处理岸边，输出 4096² `valley-color.jpg`。放大不增加原始细节。近景改用批处理实体树冠，最多620棵，不再渲染交叉树卡片。
- 库面是独立的着色三角网，带细微颜色变化；水位滑杆重建裁剪网格，图层关闭状态保持。
- 未启用 globe、默认底图、Ion、在线 terrain、地理编码、天空盒或远程地图。设置空 Ion token；`CESIUM_BASE_URL` 固定 `/cesium-preview/cesium/`，页面无 CDN、远程字体或运行时外链。
- 构建复制 Cesium 的完整 `Workers/`、`Assets/`、`Widgets/`、`ThirdParty/`，不复制 SampleData、Apps、源码或未压缩示例；附带 Cesium 和依赖许可证以及第三方清单。
- `requestRenderMode` 降低静止画面的重绘开销；有效像素倍率上限 1.5，使用 FXAA；水面以8fps上限更新，隐藏页和减少动态偏好停止更新。没有业务轮询、服务工作线程或后台在线请求。

资产重生成仅在修改山谷或贴图算法时需要。使用 Python 3.11+，已验证 Pillow 13.0.0 / NumPy 2.4.3：

```bash
# 可使用仓库已有 .venv，或在本工程自建虚拟环境
python3 -m venv .venv
.venv/bin/pip install numpy==2.4.3 pillow==13.0.0
.venv/bin/python scripts/generate_assets.py
.venv/bin/python scripts/apply_ai_albedo.py
npm run check
npm run build
```

生成固定随机种子 `20261029`；`manifest.json` 记录生成参数及各资产 SHA-256。Python/图像库版本不同可能改变 JPEG/PNG 编码字节；高程/位置和纹理场规则保持确定性，重生成后 manifest 自动更新。仓库已生成资产可避免离线交付机器安装这些工具。

## 验证

`npm run check` 同时校验两个页面。真实数据版的检查覆盖：数据来源与许可字段、网格尺寸与高程有限性、高程范围一致性、库面比例、坝顶高于水面、6 个锚点落在图幅内且与高程一致、无在线服务、UV 压缩关闭、真实页与脚本存在。

合成场景版的检查覆盖：资产 SHA-256、文件尺寸、高程有限性、顶点/UV/索引有效性、全部地形与三个水位网格的三角形朝向与退化情况、岸线范围、两岸出水、坝顶余高，以及水位上升导致水域面积递增、本地资源路径、无在线地图调用。它不代替真实浏览器视觉验收。

初版验证结果：默认水域面积约 3.30 km²，低/高示意水位约 2.81 / 3.87 km²；这些数字仅用于生成器的几何自检，**不是实际水库参数**，页面不作为业务指标展示。独立构建通过，平台静态入口 HTTP 200。真实 Chromium 1440×900 验收已通过：三个镜头实际画面不同、水位改变岸线、图层切换、帮助与 Esc、无横向溢出、零页面异常、零失败请求、零外网请求。复测命令：

```bash
.venv/bin/python demos/cesium-preview/scripts/browser_smoke.py
# 可加 --chromium /path/to/chrome --output /tmp/cesium-acceptance
```

验收截图与边界见 `docs/tech/2026-10-30-Cesium视觉预览验收.md`（合成场景）与 `docs/tech/2026-10-30-真实公开数据三维大屏.md`（真实数据）。

真实数据版验收脚本：

```bash
.venv/bin/python demos/cesium-preview/scripts/browser_smoke_real.py
```

## 已知边界

这是着重桌面构图的可交付预览，尚不是现场三维成果或专业 GIS 编辑器。远景林冠是正射风格纹理，低角度及近距离仍有平面拉伸；近景树冠为简化几何；水面为示意材质，没有屏幕空间山体倒影、流体或波浪模拟；建筑与道路为概化模型。相机有地表高度约束，模型边界仍可触及，预设镜头用来恢复构图。弱 GPU / 软件 WebGL 可能加载较慢，需支持 WebGL 2 与硬件加速。页面初始化异常会明确显示错误和重载出口。

## 第三方许可

见 `THIRD-PARTY-NOTICES.txt`，构建后同名文件在入口目录。CesiumJS Apache-2.0 原文在 `cesium/LICENSE.md`，上游第三方清单在 `cesium/ThirdParty*.json`，依赖许可原文在 `cesium/licenses/`。Vite MIT，仅用于构建。所有场景资产由本工程生成，AI地表纹理来源已列在manifest及许可说明中，没有复制地图厂商影像、DEM、站址或第三方模型；本说明不为项目自有代码/资产另行授予许可。
