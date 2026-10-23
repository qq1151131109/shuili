# 水库数字孪生 Lite（TvT.js 插件）

青山水库演示场景：程序化河谷地形、库区水面、重力坝 + 4 孔溢洪道、6 个监测站点，以及水位/闸门/入库流量情景推演。纯 Three.js 程序化渲染，**不依赖任何外部模型、贴图或网络资源**，断网可跑。

> 演示数据，非真实测值。库容、泄流等按简化公式估算，用于交互演示，不可用于调度决策。

## 运行

本插件是 [TvT.js](https://github.com/hawk86104/three-vue-tres)（Apache-2.0）的插件，需先有基座工程：

```bash
# 1. 基座（已在本仓库 reference/04-frontend3d/three-vue-tres 克隆）
git clone --depth 1 https://github.com/hawk86104/three-vue-tres.git
cd three-vue-tres
yarn install          # 或 npm install --legacy-peer-deps

# 2. 放入插件
cp -R /path/to/demos/reservoir-twin   src/plugins/reservoir
mkdir -p public/plugins/reservoir/preview
cp src/plugins/reservoir/preview/reservoir.png public/plugins/reservoir/preview/

# 3. 启动样例中心（含本插件卡片）
npx cross-env FES_ENV=predev fes dev --port 8100
```

浏览器打开 <http://127.0.0.1:8100/#/plugins/reservoir/reservoir>。
样例中心首页（<http://127.0.0.1:8100/#/>）也会出现「水库数字孪生 Lite」卡片。

实测环境：macOS 无独显（集成显卡），Chromium 1280×720，约 59 FPS。

## 场景内容

| 要素 | 实现 |
|---|---|
| 地形 | `common/terrain.js`：解析高度场（河谷 + 库区盆地 + 上游库尾 + 下游河道 + 坝肩基岩），约 5 万顶点，顶点色按高程/坡度/植被斑块着色 |
| 库区水面 | `common/water.js`：自定义 ShaderMaterial。片元里用同一套高度场函数 `terrainH()` 裁剪水面（`discard`）+ 按水深混色，天然生成湖岸线与浅水带；含菲涅尔、太阳高光、近岸浪花 |
| 大坝 | `common/dam.js`：重力坝断面挤出（两翼 + 溢洪道缺口）、坝顶道路/护栏/防浪墙、上游面分缝与水位湿痕、坝前水位尺、4 孔闸门（门叶随开度升降）、启闭排架、控制楼、泄槽、消力池 |
| 监测站 | `components/world/stations.js`：6 个发光立柱 + Canvas 贴图标签（屏幕恒定大小）、拾取用透明圆柱、脉冲光环；点击后相机飞行并联动详情卡 |
| 水体联动 | 水质随时间波动；库水位超过堰顶自动溢流；闸门开度联动泄槽水幕与消力池水花透明度 |

## 交互

- **左键旋转 / 滚轮缩放 / 右键平移**（OrbitControls）
- **点击站点**（3D 标记或左侧列表）→ 相机飞行 + 右侧详情卡（近 30 次过程线、阈值、接口说明）
- **底部情景推演**：库水位设定（168–190 m）、闸门开度（0–100%）、入库流量（0–800 m³/s）
  - 水位平滑跟随设定值（约 0.25 m/s）
  - 超 185 m 汛限：黄色预警横幅 + 状态胶囊变黄
  - 超 187.2 m：红色预警 + 水面泛红 + 建议开闸
  - 超过堰顶 185.6 m 或开闸：泄槽水幕/消力池水花出现
- **领导模式**：5 个机位自动巡航（总览 → 坝前 → 闸室 → 库尾 → 左岸），每 6–7 s 切换
- **复位视角**：回到总览机位

## 数据与阈值（全部为演示口径）

- 高程映射：`世界 y = (高程 − 168) × 1.6`；坝顶 188 m、汛限 185 m、正常蓄水位 183.5 m、死水位 168 m、堰顶 185.6 m
- 库容：`V = 80 + 5.7 × (水位 − 168)^1.8`（万 m³）
- 闸孔出流：`Q = 0.62 × 52 × 开度 × √(2g × max(0.15, 水位 − 182.0))`
- 无闸控溢流：`Q = 1.7 × 52 × (水位 − 185.6)^1.5`
- 站点编码沿用 SL651 风格演示编号（ZB/PP/GT/DP/GP/ZQ 70800…），非真实测站
- 数据心跳 1 s，读数带小幅随机抖动；库水位、闸门开度、出库流量为联动量，其余为模拟量

## 文件结构

```
reservoir/
├── config.js                     # 插件注册 + 样例中心卡片
├── README.md
├── pages/reservoir.vue           # 页面：TresCanvas + HUD + 1s 数据心跳
├── components/
│   ├── world/ReservoirWorld.vue  # 场景装配、循环动画、相机飞行/巡航、拾取
│   ├── world/stations.js         # 站点标记 + Canvas 标签
│   └── hud/                      # 头部 / 站点列表 / 详情卡 / 推演面板 / 告警横幅
├── common/
│   ├── terrain.js                # 高度场与地形网格（SCENE 常量在这里）
│   ├── water.js                  # 水面 / 溢流水幕 / 消力池水花着色器
│   └── dam.js                    # 大坝与闸室几何
├── data/
│   ├── stations.js               # 站点定义、锚点、阈值、巡航机位
│   └── simulation.js             # 库容/泄流公式、读数生成、历史曲线
└── preview/reservoir.png         # 样例卡缩略图（复制到 public/）
```

## 换成真实项目时要改哪里

1. **地形**：`common/terrain.js` 的 `terrainHeight()` 换成真实 DEM（GeoTIFF/影像转高度图）；若用无人机倾斜摄影/3DGS 实景模型，直接替换地形 Mesh 即可，水面裁剪用的 `terrainH()` 需同步替换或在片元里改用深度纹理。
2. **水位映射**：`SCENE.elevationToY()` 与 `RESERVOIR` 常量（坝顶/汛限/正常/死水位）。
3. **站点**：`data/stations.js` 的 `STATION_DEFS`（名称/编码/单位/阈值）与 `STATION_ANCHORS`（世界坐标）；接入真实数据时把 `pages/reservoir.vue` 里 `tick()` 生成的读数换成 WebSocket/MQTT/SL651 解析结果，历史曲线换成真实序列。
4. **泄流公式**：`data/simulation.js` 里按实际闸孔尺寸、堰型、库容曲线替换。
5. **大坝几何**：`common/dam.js` 的断面轮廓与闸孔数；如果有 CAD/BIM，可用 glTF 替换整组几何。
6. **UI 文案**：`components/hud/*` 与页面头部的水库名/标题。

调试：开发模式暴露 `window.__rtWorld`（包含 `root / scene / lakeMesh / terrain / getCamera() / getControls() / THREE`），便于在控制台调整机位或排查对象。

## 已知限制

- 地形与坝体是程序化示意，不是测绘成果；比例、坝型、闸孔尺寸均为演示设定。
- 水面裁剪依赖 GPU 片元计算的地形函数，地形换成真实网格后需要重新实现裁剪（例如用 depth texture 或预生成水面遮罩）。
- 阴影只开了一盏平行光；未做后期（Bloom/SSAO），HUD 为纯 HTML/CSS。
- 移动端未适配（HUD 有基础媒体查询，但触摸操作未专门优化）。
