# 离线底图资产

## 文件

- `local-context.geojson`：Natural Earth 1:10m 区域参考（公共领域），用于没有库区底图的站点做低对比度背景。
- `qingshan-basemap.geojson`：青山湖库区离线矢量底图，含水面、大坝、河流、道路和地名，供演示站点 `QS001` 使用。
- `basemaps.json`：底图索引。前端按站点坐标是否落在 `bbox` 内选择库区底图；没有匹配时退回区域参考背景。

## 数据来源与许可

`qingshan-basemap.geojson` 由 OpenStreetMap 数据裁剪、简化生成，抓取日期 2026-10-28，许可为 ODbL 1.0：

- 数据来源：https://www.openstreetmap.org/
- 许可说明：https://opendatacommons.org/licenses/odbl/1-0/
- 署名：© OpenStreetMap 贡献者（ODbL）

该文件作为独立数据文件随离线包分发，前端在底图图例中保留署名。代码本身不因引用该数据而适用 ODbL。

## 商用交付注意

这是一份演示用底图，不代表现场测绘成果。正式项目应替换为客户提供或已获授权的影像、地形、库区测绘数据，并在 `basemaps.json` 中增加对应条目；不要用本文件冒充现场影像。
