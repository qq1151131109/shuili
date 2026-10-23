# 水尺识别测试报告

生成时间：2026-10-13T12:24:22.219644+08:00

共 68 张。算法版本 SHA256：`ac550fd48caaa1bc7e559e96c69b7aec7d5ff17e2743bca72a5c45dfe465bf78`，保存于 recognizer_snapshot.py。
测试前后未调整识别算法，也没有用这批图训练模型。

## 样本和结果

|类型|数量|结果|
|---|---:|---|
|negative|8|{"correct_rejection": 6, "false_reading": 2}|
|provided_real|14|{"unverified_estimate": 2, "unreadable": 12}|
|public_real|6|{"unreadable": 6}|
|synthetic|40|{"within_2cm": 27, "unreadable": 13}|

40 张有真值合成图来自 5 个基础水位，每个水位 8 种条件。有输出 27 张，其中误差≤2 cm 有 27 张；拒绝读数也计入总样本，不能从分母剔除。
仅有输出样本的平均绝对误差：0.003 m。这不是全场景准确率。
8 张反例中错误输出水位 2 张。

|合成条件|样本数|输出数|误差≤2cm|
|---|---:|---:|---:|
|blur|5|4|4|
|bright|5|4|4|
|clean|5|4|4|
|dim|5|0|0|
|noise|5|4|4|
|occlusion|5|3|3|
|perspective|5|4|4|
|tilt|5|4|4|

## 需要优先处理的失败

- negative_dry_staff_end：真值 None，输出 0.36 m，false_reading。
- negative_mud_band_without_water：真值 None，输出 0.47 m，false_reading。

## 使用边界

- 程序化图有精确水位真值，但几何、背景和刻度形式简单；是回归/压力测试，不是独立现场测试。
- 同一基础图的增强变体不是独立现场样本。provided_real 的 14 张仅来自用户提供的 2 张原始照片。
- 弱光、反光、遮挡等为模拟变体，不能替代实拍雨夜、污渍、镜头水滴。
- 公开图没有人工核对水位与单位。estimated 只代表输出候选值，unreadable 也不能一概视作正确或错误。
- 当前水线检测依赖白尺消失处，不能可靠区分水面、尺子末端、污渍。反例误读意味着尚不能直接接真实预警。
- 下一步优先评估水体/水线识别，并采集固定机位的独立真实照片；应按不同时间、天气划分训练和测试。

## 公开图片来源及授权

- [Water level gauge on the river.jpg](https://commons.wikimedia.org/wiki/File:Water_level_gauge_on_the_river.jpg)
  - 作者：Shixart1985；授权：CC BY 2.0；授权链接：https://creativecommons.org/licenses/by/2.0。
- [Water level measurement gauge used to monitor the water levels.jpg](https://commons.wikimedia.org/wiki/File:Water_level_measurement_gauge_used_to_monitor_the_water_levels.jpg)
  - 作者：Shixart1985；授权：CC BY 2.0；授权链接：https://creativecommons.org/licenses/by/2.0。
- [Water level gauge, Wakefield Beck - geograph.org.uk - 2647934.jpg](https://commons.wikimedia.org/wiki/File:Water_level_gauge,_Wakefield_Beck_-_geograph.org.uk_-_2647934.jpg)
  - 作者：Jim Osley；授权：CC BY-SA 2.0；授权链接：https://creativecommons.org/licenses/by-sa/2.0。
- [Water level gauge board - geograph.org.uk - 1050628.jpg](https://commons.wikimedia.org/wiki/File:Water_level_gauge_board_-_geograph.org.uk_-_1050628.jpg)
  - 作者：Evelyn Simak；授权：CC BY-SA 2.0；授权链接：https://creativecommons.org/licenses/by-sa/2.0。
- [Water level gauge board - geograph.org.uk - 867429.jpg](https://commons.wikimedia.org/wiki/File:Water_level_gauge_board_-_geograph.org.uk_-_867429.jpg)
  - 作者：Evelyn Simak；授权：CC BY-SA 2.0；授权链接：https://creativecommons.org/licenses/by-sa/2.0。
- [Water level gauge, Traitor's Ford - geograph.org.uk - 3563876.jpg](https://commons.wikimedia.org/wiki/File:Water_level_gauge,_Traitor%27s_Ford_-_geograph.org.uk_-_3563876.jpg)
  - 作者：Jim Osley；授权：CC BY-SA 2.0；授权链接：https://creativecommons.org/licenses/by-sa/2.0。

完整授权元数据及下载失败记录见 ../public_sources.json；本次 2 个下载请求被限流，未计入测试。
公开图片对应的标注图仅添加识别框，沿用各自原图的 CC BY 2.0 / CC BY-SA 2.0 授权及作者归属。

## 复现

```bash
cd /Users/shenglin/Developer/code/shuili
.venv/bin/python scripts/generate_test_images.py
.venv/bin/python scripts/evaluate_images.py
```

manifest.json 为图片及真值清单；results.csv / results.json 为结果；gallery.html 为可筛选图库。