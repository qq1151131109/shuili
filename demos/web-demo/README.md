# 水库数字孪生运营平台 · 旗舰演示

一个纯前端、零后端依赖的数字孪生演示大屏。四种模式一键切换,自带模拟数据引擎与 SL651 报文模拟,可直接用于客户演示。

## 运行

```bash
cd demos/web-demo
python3 -m http.server 8795 --bind 127.0.0.1
# 浏览器打开 http://127.0.0.1:8795/
```

> 必须经 HTTP 服务访问(ES module + importmap 不支持 file:// 直开)。发给别人时打包整个 demos/web-demo/ 目录(含 lib/ 与 assets/,约 17MB)。

## 四种模式

| 模式 | 内容 | 推演联动 |
|---|---|---|
| 水库全景 | 程序化峡谷地形 + 混凝土阶梯坝 + 溢洪道 + 动态水面 | 库水位滑杆:水面升降,超汛限 185m → 水面变红 + 顶部告警横幅 + 指标卡告警 |
| 水闸调控 | 闸墩/启闭机房/工作桥 + 四孔橙色闸门 | 开度滑杆:闸门升降、过闸流量按孔口出流公式联动 |
| 灌区调度 | 干支渠(流动箭头)+ 田块墒情网格 + 泵站(旋转叶轮)+ 蓄水池 | 引水流量滑杆:渠流加速、墒情回升、累计配水量增长 |
| **实景三维** | **3D Gaussian Splatting 照片级山谷实景**(spark + three.js) | 水位滑杆:实景上叠加的半透明水面升降,超汛限同样告警变色 |

通用交互:站点悬浮标签实时数值 → 点击(或左列)弹出详情卡(趋势线 + 最新 SL651 上报帧);自动巡航;左下 SL651-2014 数据帧滚动;右下告警事件日志。

## URL 深链(演示话术用)

- `?scene=splat` 直开实景三维
- `?scene=reservoir&level=187.4` 直开水库超汛限告警画面

## 换成真实水库航拍(拿到素材后)

1. 无人机环绕 + 多角度航拍(重叠度 70%+);
2. COLMAP(`reference/05-photogrammetry/colmap`)解算位姿 → gsplat(`reference/09-gaussian-splatting/gsplat`)训练,或直接用 NerfStudio 的 splatfacto;
3. SuperSplat(浏览器版,`reference/09-gaussian-splatting/supersplat`,https://supersplat.com)裁剪漂浮物、压缩导出 `.spz`;
4. 替换 `assets/valley.spz`,刷新即可——站点位置在 `index.html` 的 `repositionSplatStation` 里按包围盒比例调整(四组 [x,y,z] 系数)。

## 技术栈与许可

- three.js(MIT)、spark(@sparkjsdev,MIT)、本地 `lib/` 离线加载,无外网依赖
- 示例 splat 场景来自 sparkjs.dev(valley.spz);UI/场景代码为本项目自研
- 页面明确标注"模拟数据源 · 演示数据,非真实测值";推演时有"情景推演中 · 非实时"角标

## 文件

```
demo/
├── index.html          # 全部界面与逻辑(单文件)
├── lib/                # three.js + spark + OrbitControls(本地)
└── assets/             # valley.spz(实景示例)、snow-street.spz(备用)
```
