# Cesium 三维 GIS 视觉预览

本项目提供两个互相独立的页面：

| 页面 | 地址 | 内容 |
|---|---|---|
| 真实公开数据版 | `/cesium-preview/real.html` | 瑞士罗桑大坝，真实 swissALTI3D 0.5 m 高程 + SWISSIMAGE 10 cm 影像 |
| 合成场景样例 | `/cesium-preview/` | 程序化生成的虚构水库，用于对比与回归 |

两个页面共用同一套 Cesium 运行时与离线资源，但资产、数据来源与交互对象完全分开。

## 真实公开数据版（real.html）

这是用于判断“真实数据能达到什么观感”的页面，不是中国水库的成果，也不含任何实时遥测。

- 站点：瑞士弗里堡州 **罗桑大坝**（Barrage de Rossens），拦蓄**格吕耶尔湖**（Lac de la Gruyère），位于萨林河上。范围约 2.2 km × 2.2 km。
- 地形：**swissALTI3D** 0.5 米（瑞士联邦测绘局），经 geo.admin.ch 的 STAC 目录按 1 km² 瓦片下载，拼成 1024×1024 提交网格（2.15 米）。
- 影像：**SWISSIMAGE** 10 厘米（同源 WMS，EPSG:2056 分 4×4 瓦片请求），提交 8192×8192（0.27 米/像素）。比此前美国 NAIP 方案的 0.69 米细 2.5 倍，而 NAIP 本身原生只有 0.6 米。
- 许可：两者均为瑞士官方开放数据，要求署名；页面左下角常驻署名。仅用于演示，不再以数据集形式转售。
- 水面：以高程中记录的水面 674.3 米为最大连通水体，按水面高程裁剪三角网；坝轴下游侧按资产记录的**上游方向**做半平面裁剪（该处河谷并非南北走向，固定水平线会切错）。
- 浅水颜色：由库面到岸线的距离场驱动，不使用不存在的测深数据。
- 水位推演：只能从记录水面**向上**抬升，上限取坝顶道路最低点减 0.3 m（674.3→677.8 m），超过就会在未模拟泄流的情况下出现“水漫坝顶”。官方 DTM 记录的是平坦水面而不是水下地形，降低水位在数学上等于抽干整个库。
- 坝面处理：正射影像对垂直面几乎没有信息，直接贴到坝面会把坝顶道路拉成竖条纹。构建时把坝面走廊内的陡峭三角网拆成独立的混凝土色网格（几何仍来自 DTM），并把影像里最亮的坝顶道路中心线检测出来、在场景里重绘成 6 m 宽的简化带状面。自然崖壁保留航拍纹理，不再大面积刷灰。
- 纹理降级：启动时读取 GPU 的 `MAX_TEXTURE_SIZE`，装不下 8192² 时自动降到 4096/2048；也可用 `?tex=2048` 手动指定。8192² RGBA 约占 256 MB 显存。
- 对象锚点：主坝、溢洪道、厂房、开关站、取水口、观景台，由坝体坐标、上游方向与高程自动推导，页面统一标注“位置判读”，不是测绘控制点。点选对象后镜头按对象方位取景并显示定位圈。
- 边界：地形为有侧壁的三维地形块，边缘即公开数据覆盖范围；没有向范围外虚构地形。

重新抓取（需要网络，构建不需要）：

```bash
cd demos/cesium-preview
npm run fetch-real      # 瑞士站点（当前使用）
npm run fetch-real-us   # 美国 Fontana 备选站点：USGS 3DEP + NAIP
npm run check
```

原始下载（10 厘米影像瓦片、0.5 米高程瓦片）落在 `.cache/`，已 gitignore；提交的只有压缩后的 8192² 影像、1024² 高程与岸线距离场。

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
- 左键绕目标旋转、滚轮缩放、右键/中键拖动平移、双击聚焦地面或对象；帮助按钮提供操作说明。Cesium 默认的 3D 旋转是绕地球中心，在 1–2 km 场景里等于平移，所以相机改为本地轨道控制。
- 合成场景的水位范围 131–153 m、坝顶 177 m 均为局部相对标高；真实数据页的水位是 674.3–677.8 m，按记录水面与坝顶道路控制。库面用地形三角形与水位平面求交裁剪，坝前边界按上游坡面收束。
- 图层开关控制地形、库面、对象标注；真实数据页的标注默认打开，合成场景默认关闭。`Esc` 关闭浮层与详情。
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
- `requestRenderMode` 降低静止画面的重绘开销；有效像素倍率默认 `min(DPR, 2)`（`?dpr=1.25` 可用于弱机或验收），关闭 FXAA（MSAA 已开）；水面为静态材质，不做逐帧动画；没有业务轮询、服务工作线程或后台在线请求。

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
