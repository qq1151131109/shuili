# 水库视觉验证：资产筛选与试做决策

核查日期：2026-10-18。目标：验证一个局部水库场景的视觉质量，先验收 UE 实际截图，再扩展交互与网页部署。当前旧关卡保持原样。

## 结论

尚未验证到可直接下载、许可清楚、能在本机运行的“完整写实水库 UE 工程”。已找到可靠的工程模型候选、官方自然环境样例，以及已实际下载并校验的 CC0 材质/岩石/HDRI。它们是组件，不等于一键得到领先效果。

建议：USACE Gravity Dam 用于结构底稿；Poly Haven 实物扫描材质和岩石用于表面/岸线试验；Electric Dreams 小地图作为自然环境表现与制作方式的候选参考。USACE 宣传缩略图已查看，模型偏教学风格，不能把它作为写实近景成品承诺。

## 候选清单

| 候选 | 已核实 | 未核实/限制 | 决策 |
|---|---|---|---|
| USACE Gravity Dam | USACE Sacramento District 发布；John Prettyman 制作；五孔 Tainter 闸门、三条引水管、厂房；11,995 三角面、6,200 顶点；免费、CC BY 4.0，允许商用并需署名；不得暗示政府背书 | 下载 API 返回 401，要求登录；官方备用页返回 403；实际包格式、UV、活动部件拆分、LOD/碰撞未拿到包验证 | 首选工程结构候选，非写实成品 |
| Dam on the river | 公共目录标注可下载和 CC BY；4,662 三角面；作者描述为摄影测量后重拓扑 | 未取得包；贴图精度、格式和近景质量未验 | 小型水工场景备选 |
| Electric Dreams / PCGCloseRange | Epic 文档明确为较节省资源的小地图，含溪流、河床、岩壁；官方文档提供 Fab 领取链接 | Fab 返回 403；当前价格、具体许可、支持版本和下载大小未核实；文档推荐配置使用 DX12，本机 Linux/Vulkan 兼容性待实测 | 环境参考首选，但暂不下载完整包 |
| Content Examples | Epic 官方文档确认多种关卡样例；可在自己关卡使用示例内容；提供 Fab 链接 | 商店具体许可/版本/体积尚未核实；不是完整水库 | 水体与材质技术参考 |
| Poly Haven compact kit | CC0；14 个文件实际下载、大小和 MD5 全通过，图片可解析；共 93.0 MiB | 尚未导入 UE，未做材质视觉验收 | 已到手的试验素材 |

## 已下载素材

位置：`visual-pilot/polyhaven/`，来源与校验记录见 `manifest.json`。

- Concrete Panels：2K Diffuse、DirectX Normal、Roughness。
- Rock Face：2K Diffuse、DirectX Normal、Roughness。
- Forest Ground 04：2K Diffuse、DirectX Normal、Roughness。
- Kiara 3 Morning：2K HDRI。
- Boulder 01：FBX 和所引用的颜色、OpenGL 法线、粗糙度贴图。

注意：Boulder 附带的是 OpenGL 法线，UE 导入时需正确处理绿色通道；通用材质样本单独选取 DirectX 法线。颜色贴图与线性数据贴图需使用各自正确的 sRGB 设置。HDRI 的使用方式应避免与另一套太阳重复叠加造成曝光错误。

这些是低体积评估素材，不是水库场景完成品。CC0 适用于资产文件，不代表网站预览图和文字也为 CC0。USACE 缩略图仅留作内部候选评估。

## 机器约束与取舍

已知主机配置：RTX 5060 8GB、约 32GB RAM。本轮读取的可用磁盘为 46.6 GiB。暂不删除引擎、缓存、旧包或其他项目文件。

Epic Electric Dreams 文档列出：最低 RTX 2080/8GB、32GB RAM；推荐 RTX 3080/至少 10GB、64GB RAM，并使用 DX12。匹配最低内存容量不代表本机性能和 Linux 兼容性已通过。完整示例中的 4×4km 主地图资源密集；小地图的运行规模较小，不代表它可单独下载或完整包很小。

试做先用 2K 贴图和紧凑场景，不预先承诺 Lumen、Nanite 或固定帧率；先核实渲染平台，再做质量和帧时间测试。建议本轮新增项目数据控制在 5 GiB 以内，磁盘至少保留 25 GiB；不足时停止扩展，不自动清理用户文件。

## 获取模型的实际阻塞

Gravity Dam 下载接口：`https://api.sketchfab.com/v3/models/d761a8b4ee184839912d41aefe6f096d/download`。

本轮返回：HTTP 401，`Authentication credentials were not provided.`

官方备用站点：`https://www.spk.usace.army.mil/Media/3D-Resources/`，本轮返回 403。未猜测归档地址、未抓取查看器私有缓存、未使用用户历史凭证尝试其他服务。

需要通过资源页的正常登录/下载流程取得模型包。已有 Epic 或 GitHub 账号不代表获得 Sketchfab 的下载授权。收到包以后先做结构与材质体检，再决定是否适合视觉样片；如果模型质量不够，不能因为已经下载而继续投入。

## 来源

- Gravity Dam：https://sketchfab.com/3d-models/gravity-dam-d761a8b4ee184839912d41aefe6f096d
- 模型公共元数据：https://api.sketchfab.com/v3/models/d761a8b4ee184839912d41aefe6f096d
- CC BY 4.0：https://creativecommons.org/licenses/by/4.0/
- 小型水坝：https://sketchfab.com/3d-models/none-0157dacd9f214b20938f002f76aeecbb
- Electric Dreams 文档：https://dev.epicgames.com/documentation/en-us/unreal-engine/electric-dreams-environment-in-unreal-engine
- Epic 文档给出的领取链接：https://fab.com/s/7ee8c5704aaa
- Content Examples：https://dev.epicgames.com/documentation/en-us/unreal-engine/content-examples-sample-project-for-unreal-engine
- 对应领取链接：https://fab.com/s/d435deb8d960
- Poly Haven 许可：https://polyhaven.com/license
- API 使用条款：https://github.com/Poly-Haven/Public-API/blob/master/ToS.md
- 材质：https://polyhaven.com/a/concrete_panels 、https://polyhaven.com/a/rock_face 、https://polyhaven.com/a/forest_ground_04
- 岩石：https://polyhaven.com/a/boulder_01
- 日光环境：https://polyhaven.com/a/kiara_3_morning
