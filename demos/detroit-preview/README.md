# 底特律大坝实景三维（USACE 航拍视频重建）

从 **USACE Portland District** 的公开 4K 无人机航拍视频 `Aerial Drone footage of Detroit Dam in Detroit Oregon`（美国政府作品，公有领域）出发，抽帧 → **Apple Object Capture** 重建 → 带纹理网格 → three.js 场景，验证“航拍视频 → 三维模型 → 大屏”的完整链路。

> 当前是视频重建研究页，**未通过客户演示视觉验收**；交互检查通过不等于场景完整、近景清晰。不是中国水库现场成果，也不含实时遥测。

## 数据与处理

- 视频：USACE Portland District，YouTube `OFzoPvAyOpQ`，3840×2160 / 30 fps / 193.7 s，美国政府作品（公有领域）。
- 取 **40–70 s 下游坝面/溢洪道连续镜头**，2 fps 抽 60 帧。
- 重建：macOS **Object Capture / PhotogrammetrySession**（`medium`，约 5 万面、4096² 纹理），输出 USDZ；Blender 转 GLB。
- 对比过 `full`（10 万面、8192² 纹理）：单镜头素材下网格噪声更大、坝顶变形，观感反而差，因此保留 `medium`。
- 场景：three.js；实景网格 + 程序化地表 + 渐变天空 + 方向光/阴影 + OrbitControls；HUD 标注“公开航拍视频重建 / 非实时”。
- 地表：程序化地面仅作研究页背景。旧补边错误地沿 UV 接缝生成内部竖墙并遮挡溢洪道镜头，已移除；扫描外缘仍需通过完整重建处理，不能靠伪墙掩盖。
- 光照：时间滑杆 06:00–20:00 驱动太阳方位/高度、天空渐变与雾色；库区水面是视频拍摄时的实景扫描，不做水位调节，避免伪造。
- 演示镜头：全景/坝面/溢洪道/库区四个预设 + 巡游自动轮播 + 12 s 无操作慢速自转；主坝/溢洪道/右坝肩/库区水面四个结构标注随视角投影。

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

真实 Chromium 1440×900 / 1280×720：轨道旋转、滚轮缩放、预设镜头切换、巡游（画面必须持续变化）、结构标注可见、光照时间（06:00 / 20:00 画面必须不同）、帮助、复位、无外链、无溢出；证据见 `docs/tech/evidence/detroit/`。

## 边界

- 视频为公开航拍，重建只覆盖视频拍到的坝面/溢洪道/局部地形；未见区域没有几何。
- 库区水面是视频拍摄时的烘焙实景，不能随日期变化；水库调度意义上的水位涨落不在本页表达。
- 视频镜头有剪辑，只用了 40–70 s 单镜头；素材本身不是测绘航片，精度不等同倾斜摄影。
- 正式项目仍应使用目标水库的无人机倾斜摄影 + BIM。
