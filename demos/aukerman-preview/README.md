# 小型水库实景三维预览（公开无人机数据 + 建模坝）

用 **OpenDroneMap 公开无人机数据集 Aukerman（CC0）** 的 77 张照片，经 macOS Object Capture 重建公园/池塘实景网格（约 5 cm 纹理、5 万面），叠加一座**建模的混凝土溢洪道小坝**、水面和 HUD，做成小型水库/塘坝数字孪生演示。

> 这是公开数据 + 建模示意，不是中国水库现场成果，也不含实时遥测。

## 数据与处理

- 实景：`Aukerman`（OpenDroneMap 样例数据集，CC0 1.0），77 张 4896×3672 无人机照片。
- 重建：Apple **Object Capture / PhotogrammetrySession**（本机、离线），输出 USDZ，经 Blender 转 GLB。
- 坝体：Blender 建模的 36 m 混凝土溢洪道（闸门、消力池、控制房、翼墙），导出 GLB。
- 水面：three.js 着色器平面；水位只改模型水面，不修改扫描地形。
- 许可：Aukerman 数据 CC0；three.js MIT；坝体为本项目建模。

## 构建与入口

```bash
cd demos/aukerman-preview
npm ci
npm run build          # 输出到 platform/app/static/aukerman-preview/
```

平台启动后访问 `http://127.0.0.1:8796/aukerman-preview/`；或静态服务
`python3 -m http.server 8798 --directory platform/app/static` 后访问
`http://127.0.0.1:8798/aukerman-preview/`。

## 场景与操作

- 左键拖动绕目标旋转，滚轮缩放，右键平移；复位回到池塘与溢洪道。
- 水位滑杆只改变模型水面；页脚与面板明确标注“非实时”“建模示意”。
- 无 CDN、远程字体、远程图标或运行时外链；所有资源随静态目录离线交付。

## 已知边界

- Aukerman 是公园小池塘，尺度是小型水库/塘坝，不是大坝峡谷。
- 扫描水面区域会被 Object Capture 丢弃，池塘边缘为水面平面与扫描岸线的近似拼接。
- 坝体为简化模型，不是结构测绘；正式项目应使用目标水库的无人机倾斜摄影 + BIM。
