# 真实数据 A/B：Three.js 管线原型（WIP）

同一份 swissALTI3D 高程与 SWISSIMAGE 正射，改用 Three.js 渲染，用来和 `demos/cesium-preview` 的真实数据页做并排对比。**当前是原型，未通过观感验收，也未接入平台入口。**

```bash
cd demos/three-real
npm install
npm run build     # 产物 platform/app/static/three-real/
# http://127.0.0.1:8825/three-real/index.html
```

已具备：读取 `terrain.f32`（1024²，默认降到 384 渲染）、正射贴图、侧壁、Sky 大气、太阳方向光、OrbitControls、6 个对象标签、时间滑块/天气/水位面板、雨雪粒子。

**已知问题（未解决，不要当成品）**：

1. **湖面裁剪不正确**：水面只在坝前小范围可见，库区大部分被 discard 掉，原因尚未定位（高度纹理映射与地形高程已核对，湖底 674.02 m、水位 674.29 m，条件应成立）。在这一项修好之前，不能用它评价 Three.js 路线的观感。
2. 曝光/材质仍在试，山体偏灰、湖色偏黑，需要重新标定 `toneMappingExposure` 与水位材质。
3. 无对象详情、水尺、画质档位；雨雪未做深度遮挡。
4. 构建产物 538 KB（gzip 137 KB），Three.js 全量打包，尚未按需拆分。

对比页只读，不改动现有 Cesium 页面与平台入口。
