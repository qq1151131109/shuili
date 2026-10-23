# 青山水库 · 数字孪生客户演示

基于 TvT.js 使用的 Vue 3 / TresJS / Three.js 技术栈，既能作为 TvT.js 插件，也能独立运行和打包。场景、纹理与植被在本地生成；运行时不请求外部模型、贴图、地图或账号服务。

这是可交互的水库展示样板：程序化地形和建筑不对应真实水库，全部监测数据及水量计算均为演示值。

## 独立启动（推荐）

从仓库根目录执行：

```bash
cd demos/reservoir-twin
npm ci
npm run dev
```

访问 <http://127.0.0.1:8102/>。首次安装依赖需要联网，安装完后运行无需外网。

## 静态交付

```bash
npm run build
npm run preview
```

`dist/` 即可部署的完整静态站点，资源引用使用相对路径，可部署在子目录。必须通过 HTTP 服务打开，不能双击 HTML 使用。已生成便于传送的压缩包位于 `deliverables/reservoir-demo-web.zip`（仓库根目录）。

```bash
python3 -m http.server 8102 --bind 127.0.0.1 --directory dist
```

使用上述命令前先停止占用 8102 的预览服务。第三方许可随静态交付包保留在 `THIRD_PARTY_NOTICES.txt`。

## 建议演示顺序（约 3 分钟）

1. **日常巡检**：先看总览。山林、库湾、消落带、沿岸道路、大坝与管理设施构成完整环境；水面有动态细波和山体倒影。
2. **点选测站**：选择“闸门开度”或“坝体渗压”，相机会定位到测点，右侧显示读数、阈值及本次演示过程线。默认只显示关键水位标注，选中后才展开其他标注。
3. **暴雨预警**：一键载入 185.90 m / 雨量 13.2 mm/h / 来水 760 m³/s，展示阈值告警。预置以暂停快照载入，可反复复现。
4. **开闸泄洪**：载入 187.00 m / 开度 65%，查看四股泄槽水流、闸叶升降、消力池和下泄计算。选择闸门测点可查看近景。
5. **展开参数并播放**：设定起始水位、开度、来水量，再点击“播放推演”。每个实际秒推进 1 分钟情景时间，以净入库量反算水位；暂停后读数保持。
6. **恢复基准**：即时重置水位、开度、来水、雨量、历史、告警及视角。场景巡航可自动切换五个机位，选择测点会停止巡航并定位。

演示时可以说明“可替换为客户的 DEM/CAD/无人机模型并接入现有监测平台”；不要将本场景或简化出流公式称为实测成果或调度仿真。

## 本次视觉重做

- 不规则长形库湾、两岸山林、远山空气透视，替代原先的盆状地形。
- 地形采样纹理裁剪水面，随水位变化形成岸线；512×512 反射目标与本地细波法线。
- 约 3200 棵实例化树木，沿岸道路、岸石与消落带建立尺度感。
- 四孔重力坝含贯通交通桥、路标与栏杆、闸门加劲结构、启闭平台、贴坡检修阶梯、排水设施、两层管理楼及支墩平台。
- 混凝土细颗粒、雨痕与施工缝，静态几何按材质合批；四股泄槽水幕共用材质。
- 克制深蓝/青绿界面；六站全可见，详情按需展开，参数默认折叠；兼容 1280×720 和 1440×900 桌面布局。

## 验证

```bash
node checks/simulation.mjs
npm run build
```

验收记录见 [ACCEPTANCE.md](ACCEPTANCE.md)，包含浏览器实际操作及截图对应的覆盖范围。构建通过只证明产物可生成，不能代替视觉验收。

新版自动化内嵌浏览器存在 rAF 节流，无法据此给出可靠连续帧率；旧版“59 FPS”不适用于新版。默认 DPR=1、反射分辨率512、实例化植被及坝体合批用于控制开销。诊断句柄 `window.__rtWorld` 包含 `getRenderer()`、`stats`、`getCamera()` 和场景对象，仅用于本地排查，不代表性能承诺。

## 工程结构与真实项目替换

| 路径 | 改造入口 |
|---|---|
| `common/terrain.js` | 高度场、统一高度采样纹理、场景高程基准；真实 DEM 替换这里 |
| `common/water.js` | 水面反射/法线、岸线遮罩、四股水幕与水花 |
| `common/landscape.js` | 实例化树木、岸石、沿岸道路 |
| `common/dam.js` | 坝型、桥面、闸室、控制楼与消力池；可替换为 CAD 导出的 glTF |
| `data/stations.js` | 测站名称/编号/单位/阈值、世界坐标、定位及巡航机位 |
| `data/simulation.js` | 简化库容与出流公式，接实测曲线前不可用于业务决策 |
| `pages/reservoir.vue` | 演示状态与定时器；真实数据接入应独立实现 WebSocket/MQTT/接口适配 |
| `components/hud/` | 页面组件与统一 `reservoir.css` |

高程映射 `y=(H−168)×1.6`；汛限185m、坝顶188m。示意库容为 `80+5.7×max(0,H−168)^1.8` 万m³。低于182m闸底时闸孔出流为零；水位高于185.6m时有独立的简化溢流分量。该溢流口径只为展示状态联动，须用真实闸坝规则替换。

## 安装到 TvT.js

在 TvT.js 目录执行（替换源码路径）：

```bash
mkdir -p src/plugins/reservoir public/plugins/reservoir/preview
cp -R /path/to/shuili/demos/reservoir-twin/common src/plugins/reservoir/
cp -R /path/to/shuili/demos/reservoir-twin/components src/plugins/reservoir/
cp -R /path/to/shuili/demos/reservoir-twin/data src/plugins/reservoir/
cp -R /path/to/shuili/demos/reservoir-twin/pages src/plugins/reservoir/
cp /path/to/shuili/demos/reservoir-twin/config.js src/plugins/reservoir/
cp /path/to/shuili/demos/reservoir-twin/preview/reservoir.png public/plugins/reservoir/preview/
npx cross-env FES_ENV=predev fes dev --port 8100
```

访问 <http://127.0.0.1:8100/#/plugins/reservoir/reservoir>。不要把 `node_modules/`、`dist/` 或独立启动入口整体复制进插件目录。

## 范围

桌面浏览器、示意场景、模拟数据与交互流程适合产品能力展示。尚未接入真实测站、真实地形或校准工程模型；未承诺低端机器的固定帧率，也未做移动设备实机性能验收。
