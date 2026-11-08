# 青山水库 · 数字孪生演示插件

基于 TvT.js 的 Vue 3 / TresJS / Three.js 水库场景插件。正式源码在本目录；本机运行副本在 `reference/04-frontend3d/three-vue-tres/src/plugins/reservoir/`。保留插件形式，无独立应用或 ZIP 包。

场景、纹理与植被本地生成，不对应真实水库。全部测站与水量计算为模拟数据；天气和视频按配置单独接入。默认没有外部天气请求、真实视频或地图服务。

## 底板默认值与 3DGS 闪烁（2026-11-08）

默认底板改为 `tiles`（3D Tiles 地形），不再默认使用 3DGS splat。实测同机位连续两帧差异：3DGS 底板约 74% 像素变化，tiles 底板约 2.8%（水面与粒子），说明闪屏来自 splat 每帧排序与混合，不是平台或相机。3DGS 仍可在场景设置里选择，用于演示“有三维重建”能力，但**不作为默认观感**；修复需要给 splat 加时间累积或降低排序频率，属后续工作。

同轮把默认观感从“死白”收敛回参考状态：雾起点 680→1400（终点 2400→5200），曝光 0.98→0.82，半球光与太阳强度下调。场景区平均亮度 145→105、平均饱和度 19.8%，与仓库参考图（104 / 19.5%）一致。天空地平线色由 `#d9e2df` 收到 `#93b7c9`、天顶 `#3f7ba0`，渐变指数 0.78→0.45，实测天空取样从近白 (217,226,223) 变为 (136,165,178)。

## 平台同源集成（推荐）

平台交付使用同源静态产物 `/twin-app/`，不需要单独启动 8100 开发服务：

```bash
# 仓库根目录；先按示意地形生成合成底板资产，再打包到 platform/app/static/twin/
make twin
# 等价于
node demos/reservoir-twin/scripts/build-splat.mjs
node demos/reservoir-twin/scripts/build-tiles.mjs
node demos/reservoir-twin/scripts/build-app.mjs
```

- 构建入口是 `app/index.html` + `app/main.js` + `app/vite.config.mjs`，只打包 Vue 3、Three.js、TresJS 和本插件源码；主包约 1.2MB，3DGS 的 Spark 运行时单独成块（约 2.4MB，只在选 3DGS 底板时加载），无 CDN、远程字体或运行时外链。
- 合成底板资产写入 `platform/app/static/twin-assets/`：`synthetic-valley.splat`（约 2.1MB，68,636 个高斯点）与 `synthetic-terrain/`（16 个 GLB 瓦片 + `tileset.json`，约 2.5MB）。生成脚本只用 `common/terrainField.js` 的确定性地形场，同一份地形永远得到同一个文件。
- 依赖解析顺序：`TVT_NODE_MODULES` → `demos/reservoir-twin/app/node_modules` → 本机 TvT 基座 `reference/04-frontend3d/three-vue-tres/node_modules`。干净环境可在 `app/` 执行 `npm install`（`package.json` 已锁定版本）后再构建。
- 平台内嵌地址是 `/twin-app/?embed=1`：隐藏插件页头和重复平台标识，使用平台工具栏的测点定位、场景视角、巡航/复位/全屏/新窗口，回放条压缩为底部紧凑条。
- 直接打开 `/twin-app/?site_id=1` 时，页面用 HttpOnly 刷新 Cookie 换取访问令牌，再换取 5 分钟 scoped token，自动进入平台实时模式并显示“返回平台”；未登录时显示“演示数据”，不伪造实时。
- postMessage 协议：
  - 三维 → 平台：`ros:twin-ready`（场景就绪）、`ros:twin-state`（mode/siteId/siteName/selected/updatedAt/cruise/error）、`ros:switch-layer`（layer: real/sim，当前图层变了）、`ros:exit-screen`（返回后台）。孪生页 → 实景 iframe 另有一条：`ros:scene-ready`（实景场景就绪，父窗口据此补发巡航状态）、`ros:cruise`（on: false，实景里拖了一下自己停了巡航）。
  - 平台 → 三维：`ros:auth`（platformUrl/token/siteId）、`ros:focus`（stationId）、`ros:view`（overview/level/tailwater/cruise/cruise-off/reset）、`ros:set-layer`（layer: real/sim，URL 变了，让场景跟上）。
  - `ros:view` 在实景层由 `embed-real.js` 映射到实景自己的机位：`level → gauge`（库内示意水尺）、`tailwater → tailwater`（坝下尾水河段）、`cruise/cruise-off → 实景慢速环绕`，其余是 `reset/overview → overview`。两个图层的 HUD 按钮、副标题、时钟完全一致，只有场景区的模型不同。
  - token 只走 postMessage 或内存，不写入 URL、localStorage 或 iframe 存储。
- 平台大屏 `#/twin-screen` 有两个图层，切换时不换界面：`sim` 是本插件自己的程序化场景，`real` 把场景区换成 `/cesium-preview/real.html?bare=1`（瑞士罗桑大坝真实公开数据，页面外壳全部隐藏）。HUD 头、测点列表、右侧面板、水位过程都是同一套，只有模型变了。当前图层以 URL `?layer=real` 为准，刷新/深链都能直达；只有 `/api/meta` 的 `cesium_preview` 为真时，大屏 iframe 才带 `?screen=1&real=1`，HUD 头才出现「实景模型」入口。
- 平台页面：`platform/frontend/src/pages/twin/TwinPage.tsx`；一张图测点卡通过 `#/twin?station=<id>` 深链进入对应三维测点。

## 运行与安装（TvT 开发基座）

在已有 TvT.js 基座目录安装插件（替换源码路径）：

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

插件地址：<http://127.0.0.1:8100/#/plugins/reservoir/reservoir>。第三方许可见 `THIRD_PARTY_NOTICES.txt`。项目规则要求未经明确验证授权不自动启动服务、构建或浏览器调试；以上仅为运行说明。

## 演示顺序

1. **日常巡检**：观察库湾、山林、岸线、交通桥、闸门与尾水。九项原测点及下游尾水位站支持列表定位，详情显示具体部位、阈值与本次过程线。
2. **上下游读尺**：页头分别进入“上游水尺”“下游水尺”。上游坝面水尺每0.2m一小格、量程168–190m，188m以上红区表示超坝顶危险演示范围；下游尺固定在消力池末端侧墙内面，量程166–168.5m、0.1m一小格。两处水面、橙线与读数分别使用同一高程映射，尺体固定。九个原测点加尾水位站，共十项。
3. **定位仪器**：雨量筒位于左岸高地；左右坝顶四分点和中部马道分别设置位移桩；渗压为坝内埋点，外侧采集箱及虚线表示示意剖面；坝后渗流单列 L/s 及量水堰，与 kPa 渗压分开。所有位置均为程序化示意，不能作为工程布点设计。
4. **降雨涨水／开闸退水／完整演示**：三个按钮直接启动连续过程，从当前水位、雨量、闸门续接。默认完整演示约75秒：雨强渐增、延迟来水、水位上涨、45秒起渐开闸、净出库后退水，完成自动暂停。不会切换成另一个水位快照。读尺视角持续保留，可在上下游之间切换，启动下一段保留当前读尺侧；需要时点击“看闸门”。
5. **暂停与恢复起点**：暂停冻结情景时间、累计雨量和水位；继续不补算暂停时长。恢复起点回184.20m、闸门0%、来水320m³/s、雨强0、累计0并清过程线。手动参数会退出自动情景并暂停，继续后按净入库量计算。水文演示每实际秒推进5情景分钟，与太阳时间轴分别控制。
6. **时间与环境**：默认跟随站址当前时间；拖动24小时时间轴按分钟观察清晨、正午、日落、暮光与夜晚，或加速播放一天（1实际秒=10演示分钟，约144秒播放24小时后自动暂停）。太阳方向、阴影、天空、水面和设施照明连续联动。晴阴雨雪独立设置；不模拟积雪，水文部分仅提供未校准的简化汇流演示。
7. **现场视频**：默认显示未接入；配置后点击才加载，打开弹窗手动播放，用于人工对照水尺。目前没有视频识别或现场／模型一致性自动校验。

## 上下游水尺连续涨退水

目前提供上下游两把水尺。下游尾水从基准167.3125m起，按下泄流量的简化Q–H目标关系和1800情景秒的一阶延迟响应变化，上限168.3125m以保留示意池壁余量。开闸时通常可看到上游回落、下游抬升；关闸后下游逐渐回落。该关系未经过现场标定，不代表真实河道演算或调度规则。消力池、河道水面与尾水尺水线统一更新高程，泡沫保持水面上的微小偏移；尺体、背板和锚固件保持固定。

`common/hydroDemo.js` 的纯状态模型按既有库容曲线与净入库积分反算水位，最多5情景秒一步；不直接插值水位。示例降雨通过两级简化汇流延迟影响入库，参数仅用于产品讲解，不是流域产汇流校准模型。雨强单位mm/h，累计降水单位mm，只在推演进行时积分；停雨后累计不下降。默认完整段模拟约6.25小时，所以75实际秒结束累计约206.7mm，这是压缩后的情景累计，不是现实75秒降雨。

从默认184.20m开始的离线数值：降雨30秒结束约185.174m；独立退水40秒结束约183.358m（开闸初期可能先涨）；完整75秒峰值约185.604m、结束约184.553m。当前趋势在播放时以净流量正负判定，暂停或结束显示平稳，与“较起点”累计涨落分开。切换段不清累计或峰值；重复当前段按钮不重置，暂停后点继续；完成后可选择新段或恢复起点。

情景启动时会临时以模拟雨强控制雨天特效，面板明确标模拟；手动选择环境天气可独立覆盖特效，不改水文雨强/累计。真实天气请求不参与本地水量计算。过程线按约1实际秒取点，最多120点，完整演示可保留上涨和回落；切段继续保留，恢复起点或手动重设水位才重置。

## 手机清晰度与画质

移除固定 DPR=1，保留抗锯齿。画质由“环境设置”统一控制，尺寸、屏幕方向和档位变化后更新，不按瞬时帧率反复切换分辨率。

| 档位 | 渲染 DPR | 水面反射 |
|---|---|---|
| 自适应 | 设备 DPR，最高2；按场景面积约600万像素预算、最低1 | 768，约66ms更新间隔 |
| 流畅 | 最高1.5，受设备DPR限制 | 512，约120ms；关闭太阳阴影 |
| 高清 | 最高2，受设备DPR限制 | 1024，约33ms |

反射更新间隔仅用于静止视角；相机、投影或水面高度变化时立即重绘，使反射图像与投影保持一致。手机及短横屏采用滚动布局，页头不覆盖场景，选测点会回到三维区域。无独显设备可先试流畅档。尚无移动设备实机验收，不承诺固定帧率；浏览器缩放、视频压缩或设备GPU限制仍可能影响观感。

## 连续太阳时间与现场光线

`common/solar.js` 采用 NOAA 常用近似公式，按 Unix 时间、站址经纬度计算太阳几何高度与真北方位。时间轴使用站址 IANA 时区，处理跨日、夏令时和极昼夜；不会把浏览器所在地当成水库所在地。拖动会暂停并进入演示时间，“回到当前”恢复实时时间。太阳模型不需要联网。

真实站址未配置时，仅使用 `SITE_CONFIG.solarFallback` 中明确标识的演示点（纬度30°、经度120°、Asia/Shanghai），不向天气接口发送这个演示坐标。配置真实 `coordinates/timezone` 后自动改用站址；`northOffsetDeg` 指模型北向从 -Z 向 +X 旋转的角度，默认 +X东、+Y上、+Z南，现场交付前需按模型方向校准。

光照是太阳位置与天气条件驱动的视觉近似，不是现场照度测量。模型不含大气折射、真实地平线与遮挡校准；并不保证现场每朵云造成的瞬时明暗一致。进一步贴近实景需接现场照度或太阳辐射数据，并结合实景标定。摄像头自动曝光会改变画面亮度，不能直接将像素亮度当照度。

时间与天气模式独立。手动时间配“跟随天气”时沿用最近一次有效天气条件，不代表所选时刻的历史或预报；模拟雨量站、水量推演和本地采集更新时间不受环境时间轴改写。

## 天气接入

唯一站址配置入口为 `data/site.js` 的 `SITE_CONFIG`。默认经纬度 `null`、天气关闭，不自动定位或猜测站址。`Asia/Shanghai` 只是演示时区，接入前需替换为真实站址信息。

商用接入示例：

```js
coordinates: { lat: /* 真实纬度 */, lon: /* 真实经度 */ },
timezone: 'Asia/Shanghai',
weather: {
    enabled: true,
    provider: 'proxy',
    proxyUrl: '/api/weather',
    proxySourceLabel: '客户授权天气服务',
}
```

后端代理须使用有适用商用授权的数据源，密钥留在服务端。配置地址不含查询参数、账号密码或密钥；前端附加 latitude、longitude、timezone、current、timeformat=unixtime、wind_speed_unit=ms 等参数。响应须符合 `data/weather.js` 中 `current/current_units` 字段与单位约定，包括 `weather_code/is_day/cloud_cover/rain/snowfall/wind_speed_10m/temperature_2m/time`。`time` 为 Unix 秒或含明确时区的 ISO；风速 m/s、雨 mm、雪 cm、温度 °C。

非商用开发评估可设 `provider:'open-meteo'` 并显式设 `openMeteoNonCommercial:true`。免费接口有非商用限制，接入前核对其[条款](https://open-meteo.com/en/terms)与[价格](https://open-meteo.com/en/pricing)；配置后仍需点击“跟随天气”才联网。

每15分钟刷新、12秒超时、30分钟判过期。失败保留上次环境并标过期，拒绝未来、陈旧及倒退响应；手动切换和卸载会中止请求。天气降水只改变环境，不写入模拟雨量站或水量推演。

## 摄像头接入

在 `SITE_CONFIG.cameras` 配置：

```js
[{ id: 'gauge-camera', label: '上游水尺摄像机',
   url: 'https://customer.example/gauge.m3u8', type: 'hls',
   sourceLabel: '客户视频网关' }]
```

可选 `observedAt` 只填真实采集元数据时间，不以本地时钟冒充。支持 HTTP(S) MP4/WebM 和浏览器原生 HLS（例如 Safari）；RTSP 需网关转换，WebRTC 需另接专用播放器。类型支持不代表编码、权限、跨域或源服务已验证。点击打开才附加视频源，不自动播放；关闭、切换或卸载时停止并清除源。同源相对地址（如 `/video-gauge/demo-camera.mp4`）按当前页面解析。

平台模式还会把 `/api/twin/context.video_sources` 合并进来：

- 通道登记了 `preview_video_path` 才会给出可播地址，并固定标 `simulated=true`、`url_kind=demo-replay`；面板写“模拟/回放源 · 同源演示回放，不是本站实时监控画面”，视频墙对应通道显示“演示回放”。
- 没有回放文件的通道显示“未接入”，点击只提示不播放，不拿回放冒充直播。
- 坝面视频投影用的是同一份来源；未配置时“视频融合”按钮禁用。

## 平台水位过程、分带与业务对象

平台模式通过 `ros:auth` 获取 token 后，以 `/api/twin/context?hours=48&points=240` 单请求拿到：测站最新值与过程线、48 小时历史窗口、最近一次预报留痕、特征水位与派生量、可上图业务对象。底部是一块“水位过程”面板：x 轴是时间，历史段实线、预报段虚线，汛限画成横向参考线，拖动曲线即定位时刻，另有播放/暂停、1×/2×/4×/8× 和“回到实时”。

- 历史帧只使用平台实际返回的有效点，不插值、不补造缺测；预报段只取落在最后一次实测之后的 `ForecastRun.predicted` 点，历史期预报点不进入未来段。
- 每帧同时驱动水位、尾水、雨强、闸门开度、渗压、位移、测点读数、告警色调**和场景光照**：拖到历史/预报时刻，太阳方位与昼夜随帧变化。
- 面板头部给出当前位置、距汛限与距坝顶，曲线下方是蓄水量、库容占比、可纳雨、剩余调蓄；三维里用半透明高程面标出汛限与坝顶层位（只是层位示意，不是淹没范围）。汛限线只在离过程线足够近时进入纵轴，不为了凑参考线把曲线压平。
- 面板可收起成一行（水位、距汛限、迷你趋势、时间、展开），状态记在 `localStorage`；演示讲整体面貌时收起，坝体和泄洪设施完整露出。
- 视图曝光并入“场景”抽屉，与场景画质同组，不再单独浮层；平台模式整体隐藏这个抽屉（时间由时间轴驱动、天气跟随站址、画质与曝光自动），演示模式仍可用。
- 时间、昼夜与天气只在大屏 HUD 头右角显示一次（`白昼 · 晴天 / 11:43:00`）；右下角面板只剩设置入口，避免同一屏出现三处时间。
- 巡检点、危险源、堤防分段、视频通道按台站经纬度经 `data/site.js` 的 `geoAnchor` 配准落到场景；标签按屏幕空间去重，点击标记打开业务对象卡片。坐标只做示意配准，不是测绘成果。
- 数据陈旧（超过 2 倍上报间隔）与质量回退（最新样本可疑/剔除）会写进测点的来源说明，不把旧值当实时。
- `context.alarms` 映射到三维测点，右侧“平台预警”列表点击即定位相机并打开详情；无法映射的告警不伪造位置。

浏览器验收需在平台 `/twin` 或 `#/twin-screen` 完成：过程线帧数与跨度、拖动曲线到历史/预报时刻后读数与光照变化、回到实时、收起/展开、派生量、业务对象点击卡片、告警定位，以及控制台 0 错误、0 外部请求。

## 全部平台测站上图

三维不再只画每类指标的第一个测站，平台里有多少测站就画多少：

- **主测点**（每类按平台返回顺序的第一条）仍用固定锚点：上游水尺、尾水尺、溢洪道闸门、左岸雨量、坝内渗压、位移桩、出流断面。
- **其余测站**按类型放到同类实体附近的固定空位：多孔闸门沿溢洪道展开，渗压计沿下游坝坡分层，库区/下游雨量站落在两岸地形上，水位类跟随水面高度，视频点位落在坝顶。
- 每个测站用自己的平台站名、站码和读数；同一指标下的多个测站不再合并成一个，也不会因为无坐标被丢弃。
- 数据陈旧或离线的测站显示灰态“数据 X 前”，预警等级优先于灰态；详情卡列出平台站码、数据状态和“位置按测站类型示意布点，非实测坐标”。
- 列表“更多”分组列出全部非关键测站，点击任一测站即定位到该点位。额外测站没有专门机位，统一用外推近景，不按高程猜测机位。
- 平台测站是随 `/api/twin/context` 分批到达的，场景按 id 增量建标记、刷新读数、删除换库后不存在的测站；不会出现“列表有点位、三维里没有”。

位置仍是示意布点，不是测绘坐标；接入 DEM 或倾斜摄影后应改用真实投影参数。判定位置是否重叠、是否贴地、是否落在坝坡上由 `checks/station-layout.mjs` 覆盖。

## 静态检查与验证范围

从主仓库根目录执行：

```bash
node demos/reservoir-twin/checks/simulation.mjs
node demos/reservoir-twin/checks/weather.mjs
node demos/reservoir-twin/checks/quality.mjs
node demos/reservoir-twin/checks/integration.mjs
node demos/reservoir-twin/checks/solar.mjs
node demos/reservoir-twin/checks/world.mjs
node demos/reservoir-twin/checks/daylight-ui.mjs
node demos/reservoir-twin/checks/hydro-demo.mjs
node demos/reservoir-twin/checks/hydro-page.mjs
node demos/reservoir-twin/checks/hydro-ui.mjs
node demos/reservoir-twin/checks/timeline.mjs
node demos/reservoir-twin/checks/base-layer.mjs
node demos/reservoir-twin/checks/station-layout.mjs
node demos/reservoir-twin/checks/generated-assets.mjs
node demos/reservoir-twin/checks/twin-capabilities.mjs
```

`generated-assets` 校验 `.splat` 的 32 字节结构、高斯点是否贴合地形与 GLB 瓦片的 accessor/索引/包围体；`twin-capabilities` 核对模拟视频源、合成底板、洪水演进与控制沙盘的接线，以及“非现场/不下发/不写库”的标注。合成资产已入库，跑检查前不需要先构建；改地形场后要重新执行 `node scripts/build-splat.mjs` 与 `node scripts/build-tiles.mjs`。

`simulation`、`weather`、`timeline` 为独立 Node 检查；涉及 SFC/Three 的检查使用已有 TvT 基座依赖，不安装包或启动应用。几何检查使用Canvas桩，不代替渲染验收。已完成本轮桌面、390×844竖屏和844×390横屏浏览器复测，连续光照、水尺无遮挡、手机完整坝体、雨天雾色及夜灯证据见 `preview/continuous-daylight-2026-10-23/`。完整覆盖与限制见 [ACCEPTANCE.md](ACCEPTANCE.md)。`preview/field-test-2026-10-23/` 保留修复前问题，根目录旧图属于更早版本；尚无手机真机或真实天气／视频源验收。

2026-10-30 凌晨在真实 Chromium（SwiftShader WebGL、1440×900）补了 3DGS/3D Tiles 底板切换、洪水演进、控制沙盘和模拟视频弹窗的截图验收：页面无报错，3DGS 面板显示 69k 高斯点、3D Tiles 显示 16 块瓦片，沙盘与演进数据均来自平台接口。

## 工程替换入口

| 路径 | 用途 |
|---|---|
| `common/terrain.js`、`landscape.js` | 高度场、岸线采样、实例化树木、道路与岸石 |
| `common/dam.js`、`instruments.js` | 坝体、闸门、消力池、水尺和实体仪器 |
| `common/water.js` | 分档反射、法线、岸线裁剪、水幕 |
| `common/environment.js` | 连续天空、天气雾色、雨雪粒子与照明参数 |
| `common/solar.js`、`useDaylight.js` | 太阳位置、时区转换、24小时时间控制 |
| `components/world/camera.js`、`labels.js` | 包围盒取景、飞行惯性、标签像素限界与避让 |
| `common/quality.js` | DPR预算和档位 |
| `data/site.js`、`weather.js`、`common/useWeather.js` | 站址配置、天气适配与请求生命周期 |
| `data/stations.js` | 十项测点、阈值、实体锚点、标签偏移、定位机位 |
| `common/hydroDemo.js`、`components/hud/HydroGaugeOverlay.vue` | 连续降雨／退水阶段、累计雨量、读尺趋势与峰值 |
| `common/timeline.js`、`components/hud/WaterLevelPanel.vue` | 历史+预报帧序列、水位过程线（时间轴 + 阈值线 + 派生量）、业务时区解析 |
| `common/geo.js`、`data/site.js` | 经纬度→场景配准、业务对象上图 |
| `common/platformAdapter.js` | 平台上下文映射、数据可信度与派生量、洪水演进/控制沙盘取数 |
| `common/terrainField.js` | 纯函数地形场（无 three 依赖），浏览器与资产脚本共用 |
| `common/baseLayer.js`、`vendor/spark.module.js` | 底板选择（GLB/3D Tiles/3DGS）、瓦片细化、Spark 渲染入口 |
| `common/stationLayout.js` | 平台测站按指标布点、贴地与坝坡吸附 |
| `scripts/build-splat.mjs`、`scripts/build-tiles.mjs` | 从地形场生成合成 3DGS 与 3D Tiles 资产 |
| `components/hud/FloodPanel.vue`、`SandboxPanel.vue` | 洪水演进与闸门控制沙盘面板 |
| `data/simulation.js` | 简化库容／出流、水量平衡积分与模拟测值 |
| `pages/reservoir.vue`、`components/hud/` | 页面状态、面板与视频入口 |

高程映射 `y=(H−168)×1.6`，汛限185m、坝顶188m；示意库容 `80+5.7×max(0,H−168)^1.8` 万m³。低于182m闸底时闸孔出流为零，185.6m以上有独立简化溢流分量。尚未接入真实测站、DEM、校准库容或闸坝规则，不用于调度决策。

## 视频水尺、视频墙与多站融合

平台模式下右侧新增三块面板，数据都来自 `/api/twin/context` 的同一次请求：

- **视频水尺对照**：把 `video_gauge` 的识别读数与测站传感器读数并排显示“视频 / 传感器 / 差值”。只有标定状态为已配置/已比测时才把尺面读数换算成水位；未标定或样例数据标“不可比”，不硬算差值。差值超过 0.1 m 标黄、0.2 m 标红，只供人工对照，不写入监测主链。
- **视频墙**：列出平台视频通道台账与在线状态。没有配置流地址的通道显示“未接入”，点击只给出提示，不播放替代画面；配置了 `SITE_CONFIG.cameras` 的通道才走原来的单路播放弹窗。
- **多站融合**：按数据时效加权给出水位/雨量/渗压的一致值、参与站数、最大离散和置信度。文案明确“简化加权融合，不是专业数据同化，不替换单站观测”。

## 调度预演与分析工具

- **调度预演**：显示已批准方案与在途指令（开度/目标水位）。点“回放推演”后，从当前水位和开度起按简化水量平衡推进到指令开度，画面水位、闸门与尾水同步变化。推演期间暂停平台轮询，停止或结束后回到实时；全程标注“不生成指令、不自动执行闸门”。
- **剖切**：沿 z 方向整体裁剪，用滑块看坝体内部结构。
- **量测**：在场景里点两个位置，给出水平距离、高差和斜距；可清除。
- **高程查询**：光标移动时读取地形/坝体/水面的世界高度并换算为高程。
- **淹没推演**：用程序化地形的高程纹理做掩码水面，滑块调水位，“演进播放”从当前水位抬到坝顶。明确标注“按示意地形判定，非实测淹没边界”。
- **渗流剖面**：把渗压测站按 z 排到下游坝坡上做插值虚线，标注“示意剖面，非实测渗流场”。
- **泄流粒子**：闸门开度大于 0 时在下游泄槽出现流动粒子，仅作视觉表达。
- **视频融合**：只有站址配置了视频流地址（含平台回放源）才可开启，投影面位置需现场标定；未配置时按钮禁用并说明原因。
- **洪水演进**：`GET /api/twin/flood` 按当前泄流能力（或手工填写泄量）给出坝下 12 个断面的到达时间与峰值水深，三维用断面水深与本地高程求交，按到达时间推进洪峰前沿，面板同步列出里程、到达分钟和峰值水深。模型是简化运动波，断面参数为示意默认值，明确“不用于转移安置、预警发布或调度决策”。
- **闸门控制沙盘**：`GET /api/twin/control/rehearse` 用库容曲线 + 水位—流量曲线 + 比例积分控制器逐分钟推演；可选目标水位、时长、闭环/定开度与入库流量，面板给出当前帧、推演峰值、入库/最大泄流、达标时刻和“开度已到 100% 仍涨水”一类饱和结论。服务端固定返回 `simulated=true / dispatched=false / command_id=null`，不写库、不下发，画面恢复实时后不保留推演值。

## 多库切换与实景底板

- 平台账号可见多个水库时，HUD 头出现“水库”下拉框：内嵌页把选择发给父窗口换库并重新授权；独立页带 `?site_id=` 重载。不可见的水库不会出现在列表里。
- `data/site.js` 的 `baseLayer.options` 声明可选底板，`selected` 决定当前用哪一份；空串表示回到程序化示意地形。分析工具里有“底板”下拉框，可现场切换 3DGS / 3D Tiles / 示意地形。
- 仓库自带两份合成底板，均标注 `simulated: true`：`synthetic-valley.splat`（合成 3DGS，非航拍重建）与 `synthetic-terrain/tileset.json`（合成 3D Tiles，非测绘）。它们来自同一张示意地形，切换只换“表面表达”，不改任何测值。
- 3DGS 用 Spark 渲染：`common/baseLayer.js` 懒加载 `vendor/spark.module.js`，`ReservoirWorld` 负责把 `SparkRenderer` 挂到场景；合成底板会替代程序化地形显示，避免两套几何叠着闪面。Spark 的排序在 Blob Worker 与 WebAssembly 里跑，因此平台 CSP 增加 `script-src 'wasm-unsafe-eval'` 与 `worker-src 'self' blob:`；没有放开 `unsafe-eval`，也没有新增远程源。
- 3D Tiles 1.1：`url` 指向 `tileset.json`（或 `kind: 'tileset'`），按瓦片包围体中心到相机的距离与 `geometricError × SSE` 逐块细化，支持 b3dm/i3dm/glb；点云 `pnts` 跳过并在状态里说明。`levels` 仍支持多级 GLB 按距离换层。
- 现场接入真实倾斜摄影/BIM/3DGS 时，把 `options` 换成自己的地址并去掉 `simulated`，其余链路不变；位置仍需现场标定，加载成功不代表测绘精度。

## 大屏讲解

HUD 头“讲解”按钮启动场景巡航，并在画面上方显示四段字幕：水库概况、当前水位与距汛限、测站与工具、预警/隐患/预演边界。字幕每 7 秒轮换，数据取自当前画面；点任一测站或再按“结束讲解”即退出并停止巡航。

## 场景内 AI 问数

HUD 头“问数”按钮只在平台内嵌/大屏模式出现（独立页没有平台会话，不显示）。点击后由三维端把当前画面压缩成一段文字（水库、水位/汛限/开度、选中测点与读数、时间轴帧、测站数、预警数、融合水位与置信度）发给父窗口，打开控制台助手抽屉；助手把它作为本轮“当前三维场景”提示，不写入对话记录。
