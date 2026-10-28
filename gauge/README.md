# 水尺全自动识别 Demo

独立的水尺识别算法演示，不参与 `platform/` 主平台部署。无需自行训练模型、无需人工框选、无需手动标定：使用 RapidOCR 随包提供的 PP-OCRv4 预训练模型识别小数刻度，再自动关联刻线、估计水线位置并换算尺面水位。本地运行，不调用外部 AI API，也不上传图片；首次安装依赖需要联网。

## 目录

| 路径 | 内容 |
|---|---|
| `recognizer.py` | 识别算法：刻度 OCR、刻线关联、水线检测、读数换算 |
| `server.py` | FastAPI 单图识别服务 |
| `static/` | 演示页面 |
| `tests/` | 合成水尺与负例测试 |
| `scripts/` | 测试图生成、批量评估、角度压力测试 |
| `test_data/water_gauge/` | 测试图片、标注、评估结果与图库 |
| `outputs/` | 运行输出（gitignore，可重建） |

## 启动

从仓库根目录：

```bash
make gauge
```

或在本目录：

```bash
../.venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8765
```

首次安装依赖（仓库根）：

```bash
make setup
# 或
../.venv/bin/python -m pip install -r requirements.txt
```

打开 <http://127.0.0.1:8765>。选择内置样图或上传 JPG / PNG / WebP，点击“开始识别”。可以切换原图与标注图，修改阈值演示超限状态，下载 JSON。图片在内存中处理，上传接口不保存用户图片。

内置样图为 `摄像头图1.jpg` 与 `非摄像头图1.jpg`。

## 输出与当前能力

- 水尺区域、OCR 数字框、候选水线、尺面参考读数、耗时、阈值判断。
- 阈值规则为候选值严格大于阈值；无法读数时状态为 unknown，不返回“正常”。本 Demo 不发送通知，也没有连续帧确认。
- 优先支持竖直或轻微倾斜、清晰白底、标准小数 E 形水尺；至少需要三个一致的数字锚点。
- 按标准小数水尺以米解释。现场单位和水尺零点高程并不能从当前两张图片可靠核验；读数不等于绝对高程或河道水深。
- 水线检测当前使用白色尺面消失处的亮度变化，是单帧候选边界。脏污、阴影、尺面末端等也可能产生类似边界；尚未有训练过的水体分割模型或时序验证。
- 几何一致性及 OCR 分数不等于测量准确率，程序不会展示伪造的准确率或水位置信概率。
- 多柱整数水尺、分段高程关系、明显透视、夜间、雨雾、遮挡等尚不支持可靠测量。

已有摄像头样图输出约 0.36 m 的候选读数。多柱照片返回无法可靠读数，绝不将整数刻度直接解释为米。两张图片没有真值，不据此承诺厘米级精度。

平台演示素材由 `scripts/make_demo_assets.py` 生成：模拟水尺图会被真实算法识别，演示视频由样图多帧合成并标注“非现场直播”，两者都不冒充现场实时画面。

## 验证

```bash
../.venv/bin/python -m unittest discover -s tests -v
```

合成水尺使用独立指定的已知水线，验证水线变化时读数变化，以及空白图片、多柱整数样图的拒绝行为。合成图片用于软件测试，不能当作现场准确率验证。

## 批量测试图片

`test_data/water_gauge/` 包含 68 张测试图片：40 张有真值合成图、8 张负例、用户两张实拍及增强共 14 张、6 张 Wikimedia 开放授权实拍。公开图来源、作者与授权元数据见 `test_data/water_gauge/public_sources.json`；公开图片的标注结果沿用各原图授权。`gen100/`、`camera_geometry/` 等可再生成的大体积数据不纳入版本库，用下方脚本重建。

```bash
../.venv/bin/python scripts/generate_test_images.py
../.venv/bin/python scripts/evaluate_images.py
```

结果见 `test_data/water_gauge/results/report.md`、`results.csv` 和 `gallery.html`。图库展示标注图，点击查看原图，可以按类型和结果筛选。在本目录启动图库：

```bash
python3 -m http.server 8766 --bind 127.0.0.1 --directory test_data/water_gauge
```

访问 <http://127.0.0.1:8766/results/gallery.html>。

当前固定算法在 40 张有真值合成图上返回 27 张，均在 2 cm 内；其余 13 张无法读数。8 张负例中 2 张产生错误候选值（干尺末端、污渍）；6 张公开实拍均无法读数。这说明样式泛化与水线识别仍需改进，合成结果不能推导现场精度。算法快照随结果保留，测试没有训练或调整识别模型。

## 摄像头角度与距离压力测试

```bash
../.venv/bin/python scripts/evaluate_camera_geometry.py
```

对用户摄像头实拍做 5 种透视 × 5 档降采样，结果保存在 `test_data/water_gauge/camera_geometry/results/`。图库地址为 <http://127.0.0.1:8766/camera_geometry/results/gallery.html>。25 张中有 12 张输出；强侧向、俯视、组合透视分别仅 2/5、1/5、0/5 张输出。有输出样本较原图候选基线变化 0–1 cm，这不等于真实误差。

图像变换不等同于实地距离和角度，也未模拟三维遮挡，不能据此承诺安装范围。GPT-image 的近景、中景、远景、侧视、俯视、远景侧视提示词另存于 `test_data/water_gauge/gpt_image/camera_prompts.json`；当前尚未生成，需恢复图像生成访问后运行：

```bash
../.venv/bin/python scripts/generate_gpt_test_images.py --camera
```

## 数据少时怎么办

先用现成模型验证整个识别链路，不从零训练。接下来从固定摄像头的连续视频中采集数据：按天气、昼夜、真实水位范围抽样，去掉近乎重复的帧，并保存失败案例。

几十张有代表性的人工核对图片可以开始定位问题，不能保证覆盖所有现场条件。人工核对水线位置和读数仅用于评估，不要求用户在运行时标定。刻度读错时优先调整裁剪和 OCR；水线定位持续失败时，再考虑预训练水体分割模型及现场微调。是否训练、需要多少标注，由实际失败类型和目标误差决定。

训练、调参、测试按不同时间段或天气划分；同一视频的相邻帧不能同时作为训练数据和独立测试数据。增强图片及合成刻度可补充训练和回归测试，但不能替代真实雨夜、反光和遮挡样本。

## 许可

样例图片与公开图片沿用各自来源授权，元数据见 `test_data/water_gauge/public_sources.json`。算法依赖 RapidOCR 与其预训练模型，受各自许可约束。
