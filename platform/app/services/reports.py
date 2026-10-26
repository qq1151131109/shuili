"""报表服务：水位/雨量日报月报、安全监测汇总、整编报告 HTML。

输出为内存中的 xlsx / html，便于 API 直接下载。生产环境可替换为 docx4j/EasyExcel
或对接省级平台报表模板。
"""

from __future__ import annotations

import base64
import calendar
from collections import defaultdict
from datetime import date, datetime
from io import BytesIO
from typing import Iterable

from jinja2 import Environment
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from PIL import Image, ImageDraw
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import (
    Alarm,
    DikeSegment,
    Hazard,
    InspectionTask,
    Measurement,
    RiskSource,
    Site,
    Station,
)

HEADER_FILL = PatternFill("solid", fgColor="1F4E78")
HEADER_FONT = Font(color="FFFFFF", bold=True)


def _style_sheet(ws, headers: list[str]) -> None:
    for col, title in enumerate(headers, start=1):
        cell = ws.cell(row=4, column=col, value=title)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center")
        ws.column_dimensions[get_column_letter(col)].width = max(12, len(title) * 2 + 4)
    ws.freeze_panes = "A5"


def _title(ws, site: Site, title: str, subtitle: str) -> None:
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=8)
    ws.cell(row=1, column=1, value=f"{site.name} {title}").font = Font(size=14, bold=True)
    ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=8)
    ws.cell(row=2, column=1, value=subtitle).font = Font(size=10, color="666666")


def _chart_png(rows: list[tuple[str, float]], unit: str, kind: str = "line") -> bytes:
    """生成 ASCII 标注的过程线/柱状图，避免依赖中文字体，供 Word/HTML 附图。"""
    width, height = 760, 280
    left, right, top, bottom = 62, 18, 22, 38
    image = Image.new("RGB", (width, height), "#ffffff")
    draw = ImageDraw.Draw(image)
    draw.rectangle([left, top, width - right, height - bottom], outline="#c9d4de")
    if not rows:
        draw.text((left + 10, top + 10), "No data", fill="#8b9aa7")
        buffer = BytesIO()
        image.save(buffer, "PNG")
        return buffer.getvalue()
    values = [value for _, value in rows]
    low, high = min(values), max(values)
    if low == high:
        low -= 1
        high += 1
    padding = (high - low) * 0.12 or 1
    low -= padding
    high += padding
    plot_width = width - left - right
    plot_height = height - top - bottom
    for index in range(5):
        value = low + (high - low) * index / 4
        y = top + plot_height * (1 - (value - low) / (high - low))
        draw.line([(left, y), (width - right, y)], fill="#e8eef3")
        draw.text((6, y - 5), f"{value:.1f}", fill="#6b7d8d")
    if kind == "bar":
        bar_width = max(2, plot_width / max(1, len(rows)) * 0.62)
        base = top + plot_height * (1 - (max(0.0, low) - low) / (high - low))
        for index, (_, value) in enumerate(rows):
            x = left + plot_width * (index + 0.5) / len(rows)
            y = top + plot_height * (1 - (value - low) / (high - low))
            draw.rectangle([x - bar_width / 2, y, x + bar_width / 2, base], fill="#7fb8d4")
    else:
        points = [
            (
                left + (plot_width * index / max(1, len(rows) - 1)),
                top + plot_height * (1 - (value - low) / (high - low)),
            )
            for index, (_, value) in enumerate(rows)
        ]
        draw.line(points, fill="#127a9c", width=2)
        for x, y in points:
            draw.ellipse([x - 2, y - 2, x + 2, y + 2], fill="#0f4c6e")
    draw.text((left, height - 22), rows[0][0], fill="#6b7d8d")
    if len(rows) > 1:
        draw.text((width - right - 40, height - 22), rows[-1][0], fill="#6b7d8d")
    draw.text((width - right - 30, 4), unit, fill="#6b7d8d")
    buffer = BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def _month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    start = datetime(year, month, 1)
    last_day = calendar.monthrange(year, month)[1]
    end = datetime(year, month, last_day, 23, 59, 59)
    return start, end


def _daily_values(db: Session, station_id: int, metric: str, start: datetime, end: datetime) -> dict[date, list[float]]:
    rows = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station_id,
            Measurement.metric == metric,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts)
    ).all()
    grouped: dict[date, list[float]] = defaultdict(list)
    for row in rows:
        grouped[row.ts.date()].append(row.value)
    return grouped


def water_level_report(db: Session, site: Site, station: Station, year: int, month: int) -> BytesIO:
    start, end = _month_bounds(year, month)
    grouped = _daily_values(db, station.id, station.metric, start, end)
    wb = Workbook()
    ws = wb.active
    ws.title = "水位月报"
    _title(ws, site, "水位月报", f"测站：{station.name}（{station.code}）  统计月份：{year}-{month:02d}  单位：{station.unit}")
    _style_sheet(ws, ["日期", "最低水位", "最高水位", "平均水位", "日末水位", "样本数"])

    row = 5
    for day in sorted(grouped):
        values = grouped[day]
        ws.cell(row=row, column=1, value=day.isoformat())
        ws.cell(row=row, column=2, value=round(min(values), 3))
        ws.cell(row=row, column=3, value=round(max(values), 3))
        ws.cell(row=row, column=4, value=round(sum(values) / len(values), 3))
        ws.cell(row=row, column=5, value=round(values[-1], 3))
        ws.cell(row=row, column=6, value=len(values))
        row += 1

    if row == 5:
        ws.cell(row=5, column=1, value="本月无数据")
    else:
        ws.cell(row=row + 1, column=1, value="月统计").font = Font(bold=True)
        all_values = [v for values in grouped.values() for v in values]
        ws.cell(row=row + 1, column=2, value=round(min(all_values), 3))
        ws.cell(row=row + 1, column=3, value=round(max(all_values), 3))
        ws.cell(row=row + 1, column=4, value=round(sum(all_values) / len(all_values), 3))
        ws.cell(row=row + 1, column=6, value=len(all_values))

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer


def rainfall_report(db: Session, site: Site, station: Station, year: int, month: int) -> BytesIO:
    start, end = _month_bounds(year, month)
    grouped = _daily_values(db, station.id, station.metric, start, end)
    wb = Workbook()
    ws = wb.active
    ws.title = "雨量月报"
    _title(ws, site, "雨量月报", f"测站：{station.name}（{station.code}）  统计月份：{year}-{month:02d}  单位：mm")
    _style_sheet(ws, ["日期", "日雨量", "样本数"])

    row = 5
    total = 0.0
    for day in sorted(grouped):
        values = grouped[day]
        # 若为累计型观测，取日末值；否则求和
        daily = values[-1] if station.metric.endswith("total") else sum(values)
        total += daily
        ws.cell(row=row, column=1, value=day.isoformat())
        ws.cell(row=row, column=2, value=round(daily, 2))
        ws.cell(row=row, column=3, value=len(values))
        row += 1

    ws.cell(row=row + 1, column=1, value="月合计").font = Font(bold=True)
    ws.cell(row=row + 1, column=2, value=round(total, 2))
    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer


def safety_report(db: Session, site: Site, start: datetime, end: datetime) -> BytesIO:
    stations = db.scalars(
        select(Station).where(
            Station.site_id == site.id,
            Station.metric.in_(["pore_pressure", "displacement", "water_level_up", "water_level_down"]),
        )
    ).all()
    wb = Workbook()
    ws = wb.active
    ws.title = "安全监测汇总"
    _title(
        ws,
        site,
        "安全监测汇总",
        f"统计区间：{start:%Y-%m-%d} 至 {end:%Y-%m-%d}",
    )
    _style_sheet(ws, ["测站", "监测项目", "单位", "最小值", "最大值", "平均值", "最新值", "样本数"])

    row = 5
    for station in stations:
        if station.metric == "video":
            continue
        values = [
            m.value
            for m in db.scalars(
                select(Measurement)
                .where(
                    Measurement.station_id == station.id,
                    Measurement.ts >= start,
                    Measurement.ts <= end,
                    Measurement.quality == "ok",
                )
                .order_by(Measurement.ts)
            ).all()
        ]
        ws.cell(row=row, column=1, value=station.name)
        ws.cell(row=row, column=2, value=station.metric)
        ws.cell(row=row, column=3, value=station.unit)
        if values:
            ws.cell(row=row, column=4, value=round(min(values), 3))
            ws.cell(row=row, column=5, value=round(max(values), 3))
            ws.cell(row=row, column=6, value=round(sum(values) / len(values), 3))
            ws.cell(row=row, column=7, value=round(values[-1], 3))
        ws.cell(row=row, column=8, value=len(values))
        row += 1

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer


INTEGRITY_TEMPLATE = Environment(autoescape=True).from_string(
    """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>{{ site.name }} 监测资料整编报告（{{ year }}年{{ month }}月）</title>
<style>
  body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:32px;color:#1f2937;}
  h1{font-size:22px;text-align:center;margin-bottom:4px}
  h2{font-size:16px;margin-top:28px;border-left:4px solid #1f4e78;padding-left:8px}
  .meta{text-align:center;color:#6b7280;margin-bottom:24px}
  table{border-collapse:collapse;width:100%;margin-top:8px;font-size:13px}
  th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:center}
  th{background:#1f4e78;color:#fff}
  .note{color:#6b7280;font-size:12px;margin-top:8px}
  .kpi{display:flex;gap:12px;margin-top:8px}
  .kpi div{flex:1;border:1px solid #e5e7eb;border-radius:6px;padding:10px}
  .kpi b{display:block;font-size:20px;color:#1f4e78}
  .chart{width:100%;max-width:760px;border:1px solid #e5e7eb;border-radius:6px;margin:8px 0}
  .sign{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}
  .sign div{border:1px solid #d1d5db;padding:14px;min-height:72px}
  .stamp{margin-top:18px;text-align:right;color:#6b7280}
</style></head><body>
<h1>{{ site.name }} 监测资料整编报告</h1>
<div class="meta">{{ year }} 年 {{ month }} 月 · 生成时间 {{ generated_at }}</div>

<h2>一、工程基本情况</h2>
<table>
<tr><th>水库编码</th><td>{{ site.code }}</td><th>所在地区</th><td>{{ site.region }}</td></tr>
<tr><th>工程规模</th><td>{{ site.reservoir_type }}</td><th>坝型</th><td>{{ site.dam_type }}</td></tr>
<tr><th>总库容（万m³）</th><td>{{ site.total_capacity or '-' }}</td><th>最大坝高（m）</th><td>{{ site.dam_height or '-' }}</td></tr>
<tr><th>汛限水位</th><td>{{ site.flood_limit_level or '-' }}</td><th>设计洪水位</th><td>{{ site.design_flood_level or '-' }}</td></tr>
<tr><th>安全类别</th><td>{{ site.safety_category or '-' }}</td><th>管理单位</th><td>{{ site.manager or '-' }}</td></tr>
</table>

<h2>二、监测概况</h2>
<div class="kpi">
  <div><b>{{ station_count }}</b>测站数量</div>
  <div><b>{{ measurement_count }}</b>本期观测数</div>
  <div><b>{{ alarm_count }}</b>本期预警</div>
  <div><b>{{ hazard_count }}</b>未闭环隐患</div>
  <div><b>{{ (quality_average * 100) | round(1) }}%</b>平均完整率</div>
</div>

<h2>三、测站统计</h2>
<table><tr><th>测站</th><th>监测项目</th><th>单位</th><th>最小</th><th>最大</th><th>平均</th><th>样本</th></tr>
{% for row in station_stats %}
<tr><td>{{ row.name }}</td><td>{{ row.metric }}</td><td>{{ row.unit }}</td><td>{{ row.min }}</td><td>{{ row.max }}</td><td>{{ row.avg }}</td><td>{{ row.count }}</td></tr>
{% endfor %}
</table>

<h2>四、测点考证表</h2>
<table><tr><th>测站</th><th>编码</th><th>项目</th><th>单位</th><th>厂商/型号</th><th>量程</th><th>精度</th><th>安装日期</th><th>采样间隔</th></tr>
{% for station in stations %}
<tr><td>{{ station.name }}</td><td>{{ station.code }}</td><td>{{ station.metric }}</td><td>{{ station.unit }}</td><td>{{ station.manufacturer }} {{ station.model }}</td><td>{{ station.range_min if station.range_min is not none else '-' }}~{{ station.range_max if station.range_max is not none else '-' }}</td><td>{{ station.accuracy or '-' }}</td><td>{{ station.install_date or '-' }}</td><td>{{ station.expected_interval_minutes }} 分钟</td></tr>
{% endfor %}
</table>
<p class="note">考证信息来自平台测站台账；现场埋设参数与仪器检定证书需在归档时补入。</p>

<h2>五、监测过程线</h2>
{% for chart in charts %}
<p><b>{{ chart.name }}</b>（{{ chart.kind }}，{{ chart.unit }}）</p>
<img class="chart" src="data:image/png;base64,{{ chart.b64 }}" alt="{{ chart.name }} 过程线">
{% else %}
<p class="note">本期无可用过程线数据。</p>
{% endfor %}

<h2>六、预警与巡检</h2>
<table><tr><th>时间</th><th>级别</th><th>内容</th><th>状态</th></tr>
{% for a in alarms %}
<tr><td>{{ a.triggered_at }}</td><td>{{ a.level }} 级</td><td>{{ a.message }}</td><td>{{ a.status }}</td></tr>
{% else %}
<tr><td colspan="4">本期无预警</td></tr>
{% endfor %}
</table>
<p class="note">巡检任务：{{ inspection_total }} 个，已完成 {{ inspection_done }} 个，逾期 {{ inspection_overdue }} 个。</p>

<h2>七、附录</h2>
<h3>附录 A 数据质量统计</h3>
<table><tr><th>测站</th><th>项目</th><th>采样间隔</th><th>应有样本</th><th>实际样本</th><th>缺失</th><th>完整率</th></tr>
{% for row in quality_rows %}
<tr><td>{{ row.name }}</td><td>{{ row.metric }}</td><td>{{ row.interval }} 分钟</td><td>{{ row.expected }}</td><td>{{ row.actual }}</td><td>{{ row.missing }}</td><td>{{ (row.completeness * 100) | round(1) }}%</td></tr>
{% endfor %}
</table>

<h3>附录 B 危险源与隐患清单</h3>
<table><tr><th>编号</th><th>名称</th><th>类别</th><th>等级</th><th>状态</th><th>责任人</th></tr>
{% for risk in risks %}
<tr><td>{{ risk.code }}</td><td>{{ risk.name }}</td><td>{{ risk.category }}</td><td>{{ risk_level_labels.get(risk.risk_level, risk.risk_level) }}</td><td>{{ status_labels.get(risk.status, risk.status) }}</td><td>{{ risk.responsible }}</td></tr>
{% else %}
<tr><td colspan="6">未登记危险源</td></tr>
{% endfor %}
</table>
<table style="margin-top:8px"><tr><th>隐患</th><th>等级</th><th>状态</th><th>发现时间</th></tr>
{% for hazard in hazards %}
<tr><td>{{ hazard.title }}</td><td>{{ hazard.severity }}</td><td>{{ hazard.status }}</td><td>{{ hazard.created_at }}</td></tr>
{% else %}
<tr><td colspan="4">无隐患记录</td></tr>
{% endfor %}
</table>

<h3>附录 C 堤防分段台账</h3>
<table><tr><th>编码</th><th>名称</th><th>桩号</th><th>长度(km)</th><th>级别</th><th>风险</th><th>责任人</th></tr>
{% for dike in dikes %}
<tr><td>{{ dike.code }}</td><td>{{ dike.name }}</td><td>{{ dike.start_station }}~{{ dike.end_station }}</td><td>{{ dike.length_km }}</td><td>{{ dike.grade }}</td><td>{{ risk_level_labels.get(dike.risk_level, dike.risk_level) }}</td><td>{{ dike.responsible }}</td></tr>
{% else %}
<tr><td colspan="7">未建立堤防分段台账</td></tr>
{% endfor %}
</table>
<p class="note">堤防总长 {{ dike_length }} km；重大危险源 {{ risk_major }} 项。</p>

<h3>附录 D 异常值处理记录</h3>
<table><tr><th>时间</th><th>测站</th><th>指标</th><th>数值</th><th>质量标记</th><th>说明</th></tr>
{% for item in quality_issue_rows %}
<tr><td>{{ item.ts }}</td><td>{{ item.station_name }}</td><td>{{ item.metric }}</td><td>{{ item.value }}</td><td>{{ item.quality }}</td><td>{{ item.note or '-' }}</td></tr>
{% else %}
<tr><td colspan="6">本期无人工或自动标记的异常值</td></tr>
{% endfor %}
</table>
<p class="note">本期可疑值 {{ quality_suspect }} 条、剔除值 {{ quality_bad }} 条；统计与过程线仅使用质量标记为 ok 的数据。</p>

<h2>八、结论与建议</h2>
{% if not has_measurements %}
<p>本期无有效观测数据，无法判断监测数据是否平稳；请核查测站通信、供电与数据接入后再行整编。</p>
{% else %}
<p>本期监测数据总体{{ '平稳' if alarm_count == 0 else '存在异常，建议结合现场巡检复核' }}。{{ '未发现超出预警阈值的观测值。' if alarm_count == 0 else '已触发预警 ' ~ alarm_count ~ ' 条，请按预案处置并跟踪复核。' }}</p>
{% endif %}
<p>本期平均数据完整率 {{ (quality_average * 100) | round(1) }}%；未闭环隐患 {{ hazard_count }} 项，重大危险源 {{ risk_major }} 项。建议对完整率偏低测站核查通信与供电，对未闭环隐患和重大危险源落实管控责任人及复核时限。</p>
<p class="note">本报告由平台自动生成，数据来源于接入测站。整编分析结论需人工复核，不作为调度决策唯一依据。</p>

<h2>九、签署与盖章</h2>
<div class="sign">
  <div><b>编制人</b><br><br>日期：____年__月__日</div>
  <div><b>校核人</b><br><br>日期：____年__月__日</div>
  <div><b>审查人</b><br><br>日期：____年__月__日</div>
  <div><b>批准人</b><br><br>日期：____年__月__日</div>
</div>
<div class="stamp">编制单位（盖章）：{{ site.manager or '____________' }}<br>报告日期：{{ year }} 年 {{ month }} 月 __ 日</div>
</body></html>"""
)


def _integrity_context(db: Session, site: Site, year: int, month: int) -> dict:
    start, end = _month_bounds(year, month)
    now = platform_now()
    if (year, month) == (now.year, now.month):
        days = max(1, now.day)
    else:
        days = calendar.monthrange(year, month)[1]
    stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
    station_stats = []
    measurement_count = 0
    quality_rows = []
    charts = []
    for station in stations:
        values = [
            m.value
            for m in db.scalars(
                select(Measurement).where(
                    Measurement.station_id == station.id,
                    Measurement.ts >= start,
                    Measurement.ts <= end,
                    Measurement.quality == "ok",
                )
            ).all()
        ]
        measurement_count += len(values)
        station_stats.append(
            {
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "min": round(min(values), 3) if values else "-",
                "max": round(max(values), 3) if values else "-",
                "avg": round(sum(values) / len(values), 3) if values else "-",
                "count": len(values),
            }
        )
        interval = max(1, station.expected_interval_minutes or 60)
        expected = max(1, int(days * 24 * 60 / interval))
        completeness = round(len(values) / expected, 4) if expected else 0.0
        quality_rows.append(
            {
                "name": station.name,
                "metric": station.metric,
                "interval": interval,
                "expected": expected,
                "actual": len(values),
                "missing": max(0, expected - len(values)),
                "completeness": completeness,
            }
        )
        if station.metric == "video":
            continue
        grouped = _daily_values(db, station.id, station.metric, start, end)
        if not grouped or len(charts) >= 6:
            continue
        is_rain = station.metric.startswith("rainfall")
        rows = []
        for day in sorted(grouped):
            day_values = grouped[day]
            value = sum(day_values) if is_rain else sum(day_values) / len(day_values)
            rows.append((day.strftime("%m-%d"), round(value, 3)))
        png = _chart_png(rows, station.unit or "", kind="bar" if is_rain else "line")
        charts.append(
            {
                "name": station.name,
                "metric": station.metric,
                "unit": station.unit,
                "kind": "雨量" if is_rain else "水位",
                "png": png,
                "b64": base64.b64encode(png).decode(),
            }
        )

    alarms = db.scalars(
        select(Alarm).where(Alarm.site_id == site.id, Alarm.triggered_at >= start, Alarm.triggered_at <= end)
    ).all()
    tasks = db.scalars(
        select(InspectionTask).where(
            InspectionTask.site_id == site.id,
            InspectionTask.created_at >= start,
            InspectionTask.created_at <= end,
        )
    ).all()
    hazards = db.scalars(
        select(Hazard).where(Hazard.site_id == site.id)
    ).all()
    risks = db.scalars(
        select(RiskSource).where(RiskSource.site_id == site.id)
    ).all()
    dikes = db.scalars(
        select(DikeSegment).where(DikeSegment.site_id == site.id).order_by(DikeSegment.code)
    ).all()
    station_names = {station.id: station.name for station in stations}
    quality_issues = db.scalars(
        select(Measurement)
        .where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality != "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(200)
    ).all()
    quality_suspect = db.scalar(
        select(func.count()).select_from(Measurement).where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "suspect",
        )
    ) or 0
    quality_bad = db.scalar(
        select(func.count()).select_from(Measurement).where(
            Measurement.site_id == site.id,
            Measurement.ts >= start,
            Measurement.ts <= end,
            Measurement.quality == "bad",
        )
    ) or 0
    quality_issue_rows = [
        {
            "ts": item.ts.strftime("%Y-%m-%d %H:%M"),
            "station_name": station_names.get(item.station_id, str(item.station_id)),
            "metric": item.metric,
            "value": item.value,
            "quality": item.quality,
            "note": item.quality_note,
        }
        for item in quality_issues
    ]
    risk_level_labels = {"major": "重大", "high": "较大", "medium": "一般", "low": "低"}
    status_labels = {"open": "未闭环", "controlled": "已管控", "closed": "已关闭"}

    return {
        "site": site,
        "year": year,
        "month": month,
        "generated_at": platform_now().strftime("%Y-%m-%d %H:%M"),
        "station_count": len(stations),
        "stations": stations,
        "start": start,
        "end": end,
        "measurement_count": measurement_count,
        "has_measurements": measurement_count > 0,
        "alarm_count": len(alarms),
        "hazard_count": sum(1 for hazard in hazards if hazard.status != "closed"),
        "station_stats": station_stats,
        "quality_rows": quality_rows,
        "charts": charts,
        "alarms": alarms,
        "inspection_total": len(tasks),
        "inspection_done": sum(1 for t in tasks if t.status == "done"),
        "inspection_overdue": sum(1 for t in tasks if t.status == "overdue"),
        "hazards": hazards,
        "risks": risks,
        "dikes": dikes,
        "quality_issue_rows": quality_issue_rows,
        "quality_suspect": quality_suspect,
        "quality_bad": quality_bad,
        "risk_level_labels": risk_level_labels,
        "status_labels": status_labels,
        "risk_major": sum(1 for risk in risks if risk.risk_level == "major" and risk.status != "closed"),
        "dike_length": round(sum(dike.length_km for dike in dikes), 2),
        "quality_average": round(
            sum(row["completeness"] for row in quality_rows) / len(quality_rows), 4
        ) if quality_rows else 0.0,
    }


def integrity_report_html(db: Session, site: Site, year: int, month: int) -> str:
    return INTEGRITY_TEMPLATE.render(**_integrity_context(db, site, year, month))


def integrity_report_docx(db: Session, site: Site, year: int, month: int) -> BytesIO:
    ctx = _integrity_context(db, site, year, month)
    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "宋体"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")

    title = document.add_heading(f"{site.name} 监测资料整编报告", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"{year} 年 {month} 月 · 生成时间 {ctx['generated_at']}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} 监测资料整编报告 {year}-{month:02d}"
    document.core_properties.author = "水库运行安全平台"

    document.add_heading("一、工程基本情况", level=1)
    table = document.add_table(rows=0, cols=4)
    table.style = "Table Grid"
    rows = [
        ("水库编码", site.code, "所在地区", site.region or "-"),
        ("工程规模", site.reservoir_type or "-", "坝型", site.dam_type or "-"),
        ("总库容（万m³）", site.total_capacity if site.total_capacity is not None else "-", "最大坝高（m）", site.dam_height if site.dam_height is not None else "-"),
        ("汛限水位", site.flood_limit_level if site.flood_limit_level is not None else "-", "设计洪水位", site.design_flood_level if site.design_flood_level is not None else "-"),
        ("安全类别", site.safety_category or "-", "管理单位", site.manager or "-"),
    ]
    for label_a, value_a, label_b, value_b in rows:
        cells = table.add_row().cells
        cells[0].text = str(label_a)
        cells[1].text = str(value_a)
        cells[2].text = str(label_b)
        cells[3].text = str(value_b)

    document.add_heading("二、监测概况", level=1)
    document.add_paragraph(
        f"本期共 {ctx['station_count']} 个测站、{ctx['measurement_count']} 条观测记录；"
        f"触发预警 {ctx['alarm_count']} 条，未闭环隐患 {ctx['hazard_count']} 项。"
    )

    document.add_heading("三、测站统计", level=1)
    stats_table = document.add_table(rows=1, cols=7)
    stats_table.style = "Table Grid"
    headers = ["测站", "监测项目", "单位", "最小", "最大", "平均", "样本"]
    for index, header in enumerate(headers):
        stats_table.rows[0].cells[index].text = header
    for row in ctx["station_stats"]:
        cells = stats_table.add_row().cells
        for index, key in enumerate(("name", "metric", "unit", "min", "max", "avg", "count")):
            cells[index].text = str(row[key])

    document.add_heading("四、测点考证表", level=1)
    verify_table = document.add_table(rows=1, cols=9)
    verify_table.style = "Table Grid"
    verify_headers = ["测站", "编码", "项目", "单位", "厂商/型号", "量程", "精度", "安装日期", "采样间隔"]
    for index, header in enumerate(verify_headers):
        verify_table.rows[0].cells[index].text = header
    for station in ctx["stations"]:
        cells = verify_table.add_row().cells
        range_text = (
            f"{station.range_min}~{station.range_max}"
            if station.range_min is not None and station.range_max is not None
            else "-"
        )
        values = [
            station.name,
            station.code,
            station.metric,
            station.unit or "-",
            f"{station.manufacturer or '-'} {station.model or ''}".strip(),
            range_text,
            station.accuracy or "-",
            station.install_date.isoformat() if station.install_date else "-",
            f"{station.expected_interval_minutes} 分钟",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    verify_note = document.add_paragraph("考证信息来自平台测站台账；现场埋设参数与仪器检定证书需在归档时补入。")
    verify_note.runs[0].font.size = Pt(9)

    document.add_heading("五、水位与雨量月报", level=1)
    water_stations = [s for s in ctx["stations"] if s.metric in {"water_level", "water_level_up", "water_level_down"}]
    for station in water_stations:
        document.add_heading(f"{station.name} 水位月报", level=2)
        grouped = _daily_values(db, station.id, station.metric, ctx["start"], ctx["end"])
        if not grouped:
            document.add_paragraph("本月无数据。")
            continue
        table = document.add_table(rows=1, cols=6)
        table.style = "Table Grid"
        for index, header in enumerate(["日期", "最低", "最高", "平均", "日末", "样本"]):
            table.rows[0].cells[index].text = header
        for day in sorted(grouped):
            values = grouped[day]
            cells = table.add_row().cells
            cells[0].text = day.isoformat()
            cells[1].text = f"{min(values):.3f}"
            cells[2].text = f"{max(values):.3f}"
            cells[3].text = f"{sum(values) / len(values):.3f}"
            cells[4].text = f"{values[-1]:.3f}"
            cells[5].text = str(len(values))

    rain_stations = [s for s in ctx["stations"] if s.metric.startswith("rainfall")]
    for station in rain_stations:
        document.add_heading(f"{station.name} 雨量月报", level=2)
        grouped = _daily_values(db, station.id, station.metric, ctx["start"], ctx["end"])
        if not grouped:
            document.add_paragraph("本月无数据。")
            continue
        table = document.add_table(rows=1, cols=3)
        table.style = "Table Grid"
        for index, header in enumerate(["日期", "日雨量（mm）", "样本"]):
            table.rows[0].cells[index].text = header
        total = 0.0
        for day in sorted(grouped):
            values = grouped[day]
            daily = values[-1] if station.metric.endswith("total") else sum(values)
            total += daily
            cells = table.add_row().cells
            cells[0].text = day.isoformat()
            cells[1].text = f"{daily:.2f}"
            cells[2].text = str(len(values))
        document.add_paragraph(f"月合计：{total:.2f} mm")

    document.add_heading("六、监测过程线", level=1)
    if ctx["charts"]:
        for chart in ctx["charts"]:
            caption = document.add_paragraph(
                f"{chart['name']}（{chart['kind']}，单位：{chart['unit'] or '-'}）"
            )
            caption.runs[0].bold = True
            document.add_picture(BytesIO(chart["png"]), width=Inches(6.2))
    else:
        document.add_paragraph("本期无可用过程线数据。")

    document.add_heading("七、预警与巡检", level=1)
    if ctx["alarms"]:
        alarm_table = document.add_table(rows=1, cols=4)
        alarm_table.style = "Table Grid"
        for index, header in enumerate(["时间", "级别", "内容", "状态"]):
            alarm_table.rows[0].cells[index].text = header
        for alarm in ctx["alarms"]:
            cells = alarm_table.add_row().cells
            cells[0].text = alarm.triggered_at.strftime("%Y-%m-%d %H:%M")
            cells[1].text = f"{alarm.level} 级"
            cells[2].text = alarm.message
            cells[3].text = alarm.status
    else:
        document.add_paragraph("本期无预警。")
    document.add_paragraph(
        f"巡检任务 {ctx['inspection_total']} 个，已完成 {ctx['inspection_done']} 个，"
        f"逾期 {ctx['inspection_overdue']} 个。"
    )

    document.add_heading("八、结论与建议", level=1)
    if not ctx["has_measurements"]:
        document.add_paragraph("本期无有效观测数据，无法判断监测数据是否平稳；请核查测站通信、供电与数据接入后再行整编。")
    elif ctx["alarm_count"] == 0:
        document.add_paragraph("本期监测数据总体平稳，未发现超出预警阈值的观测值。")
    else:
        document.add_paragraph(
            f"本期触发预警 {ctx['alarm_count']} 条，建议结合现场巡检复核，按预案处置并跟踪销号。"
        )
    document.add_paragraph(
        f"本期平均数据完整率 {ctx['quality_average'] * 100:.1f}%；未闭环隐患 {ctx['hazard_count']} 项，"
        f"重大危险源 {ctx['risk_major']} 项。建议对完整率偏低测站核查通信与供电，"
        "对未闭环隐患和重大危险源落实管控责任人及复核时限。"
    )

    document.add_heading("九、附录", level=1)
    document.add_heading("附录 A 数据质量统计", level=2)
    quality_table = document.add_table(rows=1, cols=7)
    quality_table.style = "Table Grid"
    for index, header in enumerate(["测站", "项目", "采样间隔", "应有样本", "实际样本", "缺失", "完整率"]):
        quality_table.rows[0].cells[index].text = header
    for row in ctx["quality_rows"]:
        cells = quality_table.add_row().cells
        values = [
            row["name"], row["metric"], f"{row['interval']} 分钟", row["expected"],
            row["actual"], row["missing"], f"{row['completeness'] * 100:.1f}%",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)

    document.add_heading("附录 B 危险源与隐患清单", level=2)
    risk_table = document.add_table(rows=1, cols=6)
    risk_table.style = "Table Grid"
    for index, header in enumerate(["编号", "名称", "类别", "等级", "状态", "责任人"]):
        risk_table.rows[0].cells[index].text = header
    for risk in ctx["risks"]:
        cells = risk_table.add_row().cells
        values = [
            risk.code,
            risk.name,
            risk.category,
            ctx["risk_level_labels"].get(risk.risk_level, risk.risk_level),
            ctx["status_labels"].get(risk.status, risk.status),
            risk.responsible or "-",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    if ctx["hazards"]:
        hazard_table = document.add_table(rows=1, cols=4)
        hazard_table.style = "Table Grid"
        for index, header in enumerate(["隐患", "等级", "状态", "发现时间"]):
            hazard_table.rows[0].cells[index].text = header
        for hazard in ctx["hazards"]:
            cells = hazard_table.add_row().cells
            values = [hazard.title, hazard.severity, hazard.status, hazard.created_at.strftime("%Y-%m-%d")]
            for index, value in enumerate(values):
                cells[index].text = str(value)
    else:
        document.add_paragraph("无隐患记录。")

    document.add_heading("附录 C 堤防分段台账", level=2)
    dike_table = document.add_table(rows=1, cols=7)
    dike_table.style = "Table Grid"
    for index, header in enumerate(["编码", "名称", "桩号", "长度(km)", "级别", "风险", "责任人"]):
        dike_table.rows[0].cells[index].text = header
    for dike in ctx["dikes"]:
        cells = dike_table.add_row().cells
        values = [
            dike.code,
            dike.name,
            f"{dike.start_station}~{dike.end_station}",
            dike.length_km,
            dike.grade,
            ctx["risk_level_labels"].get(dike.risk_level, dike.risk_level),
            dike.responsible or "-",
        ]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    document.add_paragraph(f"堤防总长 {ctx['dike_length']} km；重大危险源 {ctx['risk_major']} 项。")

    document.add_heading("附录 D 异常值处理记录", level=2)
    quality_table = document.add_table(rows=1, cols=6)
    quality_table.style = "Table Grid"
    for index, header in enumerate(["时间", "测站", "指标", "数值", "质量标记", "说明"]):
        quality_table.rows[0].cells[index].text = header
    for item in ctx["quality_issue_rows"]:
        cells = quality_table.add_row().cells
        values = [item["ts"], item["station_name"], item["metric"], item["value"], item["quality"], item["note"] or "-"]
        for index, value in enumerate(values):
            cells[index].text = str(value)
    document.add_paragraph(
        f"本期可疑值 {ctx['quality_suspect']} 条、剔除值 {ctx['quality_bad']} 条；"
        "统计与过程线仅使用质量标记为 ok 的数据。"
    )

    document.add_page_break()
    document.add_heading("十、签署与盖章", level=1)
    sign_table = document.add_table(rows=4, cols=4)
    sign_table.style = "Table Grid"
    sign_rows = [
        ("编制人", "", "日期", ""),
        ("校核人", "", "日期", ""),
        ("审查人", "", "日期", ""),
        ("批准人", "", "日期", ""),
    ]
    for row_index, (label_a, value_a, label_b, value_b) in enumerate(sign_rows):
        cells = sign_table.rows[row_index].cells
        cells[0].text = label_a
        cells[1].text = value_a
        cells[2].text = label_b
        cells[3].text = value_b

    stamp = document.add_paragraph(f"编制单位（盖章）：{site.manager or '________________'}")
    stamp.paragraph_format.space_before = Pt(30)
    document.add_paragraph(f"报告日期：{year} 年 {month} 月 ____ 日")

    note = document.add_paragraph(
        "本报告按 SL/T 551-2024 主要表式生成，含测点考证表、监测过程线、数据质量统计、"
        "危险源与隐患清单、堤防台账及签署页。数据来源于接入测站；整编分析结论需人工复核，"
        "不作为调度决策唯一依据。正式归档时需补齐仪器检定证书、现场考证书与单位盖章。"
    )
    note.runs[0].font.size = Pt(9)

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
