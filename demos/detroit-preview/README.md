# 底特律大坝实景三维（USACE 航拍视频重建）

从 **USACE Portland District** 的公开 4K 无人机航拍视频 `Aerial Drone footage of Detroit Dam in Detroit Oregon`（美国政府作品，公有领域）出发，抽帧 → **Apple Object Capture** 重建 → 带纹理网格 → three.js 场景，验证“航拍视频 → 三维模型 → 大屏”的完整链路。

> 公开视频重建的展示模型，不是中国水库现场成果，也不含实时遥测。

## 数据与处理

- 视频：USACE Portland District，YouTube `OFzoPvAyOpQ`，3840×2160 / 30 fps / 193.7 s，美国政府作品（公有领域）。
- 取 **40–70 s 下游坝面/溢洪道连续镜头**，2 fps 抽 60 帧。
- 重建：macOS **Object Capture / PhotogrammetrySession**，输出 USDZ；Blender 转 GLB。
- 场景：three.js；实景网格 + 库区水面着色器 + 渐变天空 + 方向光/阴影 + OrbitControls；HUD 标注“公开航拍视频重建 / 非实时”。
- 水位：模型水面滑杆只改水面平面，不改变扫描地形。

## 构建与入口

```bash
cd demos/detroit-preview
npm ci
npm run build          # -> platform/app/static/detroit-preview/
```

平台启动后 `/detroit-preview/`；静态服务
`python3 -m http.server 8798 --directory platform/app/static` 后
`http://127.0.0.1:8798/detroit-preview/`。

## 验收

真实 Chromium 1440×900 / 1280×720：轨道旋转、滚轮缩放、水位、帮助、复位、无外链、无溢出；证据见 `docs/tech/evidence/detroit/`。

## 边界

- 视频为公开航拍，重建只覆盖视频拍到的坝面/溢洪道/局部地形；未见区域没有几何。
- 水面被 Object Capture 丢弃，库区水面是着色器平面；水位不代表真实库容。
- 视频镜头有剪辑，只用了 40–70 s 单镜头；素材本身不是测绘航片，精度不等同倾斜摄影。
- 正式项目仍应使用目标水库的无人机倾斜摄影 + BIM。
