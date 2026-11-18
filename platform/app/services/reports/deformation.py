"""GNSS 变形监测报表。

按监测网出表：基点/监测点信息、三分量位移统计、合位移过程线、阈值判定与签署。
数据来自 measurements（displacement / displacement_e/n/u），不做平滑或插值。
"""

from __future__ import annotations

from datetime import datetime
from io import BytesIO

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import AlarmRule, Measurement, Site, Station
from .common import _chart_png
from .object import _style

COMPONENTS = [
    ("displacement_e", "东向位移"),
    ("displacement_n", "北向位移"),
    ("displacement_u", "垂向位移"),
]


def _rows(db: Session, station: Station, metric: str, start: datetime, end: datetime) -> list[Measurement]:
    return list(
        db.scalars(
            select(Measurement)
            .where(
                Measurement.station_id == station.id,
                Measurement.metric == metric,
                Measurement.ts >= start,
                Measurement.ts <= end,
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts)
        ).all()
    )


def _stat(rows: list[Measurement]) -> tuple[int, float | None, float | None, float | None, float | None]:
    if not rows:
        return 0, None, None, None, None
    values = [float(row.value) for row in rows]
    return len(values), min(values), max(values), sum(values) / len(values), values[-1]


def deformation_report_docx(db: Session, site: Site, start: datetime, end: datetime) -> BytesIO:
    stations = list(
        db.scalars(
            select(Station)
            .where(Station.site_id == site.id, Station.metric == "displacement")
            .order_by(Station.id)
        ).all()
    )
    monitories = [station for station in stations if station.gnss_role == "monitor"]
    bases = [station for station in stations if station.gnss_role == "base"]
    rules = db.scalars(
        select(AlarmRule).where(
            AlarmRule.site_id == site.id,
            AlarmRule.metric == "displacement",
            AlarmRule.enabled.is_(True),
            AlarmRule.rule_type == "threshold",
        )
    ).all()
    thresholds: dict[int, float] = {}
    for rule in rules:
        if rule.station_id is None or rule.threshold_a is None:
            continue
        thresholds[rule.station_id] = min(
            thresholds.get(rule.station_id, float(rule.threshold_a)),
            float(rule.threshold_a),
        )

    document = Document()
    _style(document)
    title = document.add_heading(f"{site.name} GNSS 变形监测报告", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"统计区间：{start:%Y-%m-%d %H:%M} ~ {end:%Y-%m-%d %H:%M}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} GNSS 变形监测报告"
    document.core_properties.author = "水库管理平台"

    document.add_heading("一、监测网概况", level=1)
    document.add_paragraph(
        f"本期统计基点 {len(bases)} 个、监测点 {len(monitories)} 个。"
        "位移分量按东（E）、北（N）、垂（U）三个方向给出，正值分别为向东、向北、向上；"
        "合位移按 √(E²+N²+U²) 计算。"
    )

    document.add_heading("二、测点信息", level=1)
    table = document.add_table(rows=1, cols=7)
    table.style = "Table Grid"
    for cell, heading in zip(table.rows[0].cells, ("点号", "名称", "类型", "所属基点", "天线高（m）", "标称精度", "合位移阈值（mm）")):
        cell.text = heading
    for station in stations:
        cells = table.add_row().cells
        cells[0].text = station.code
        cells[1].text = station.name
        cells[2].text = "基点" if station.gnss_role == "base" else "监测点" if station.gnss_role == "monitor" else "未分类"
        cells[3].text = station.gnss_base_code or "-"
        cells[4].text = f"{station.antenna_height_m:.2f}" if station.antenna_height_m is not None else "-"
        cells[5].text = station.accuracy or "-"
        cells[6].text = f"{thresholds[station.id]:.1f}" if station.id in thresholds else "-"

    document.add_heading("三、监测点位移统计", level=1)
    if not monitories:
        document.add_paragraph("本期没有监测点数据。")
    for index, station in enumerate(monitories, start=1):
        document.add_heading(f"3.{index} {station.name}（{station.code}）", level=2)
        component_table = document.add_table(rows=1, cols=6)
        component_table.style = "Table Grid"
        for cell, heading in zip(component_table.rows[0].cells, ("分量", "样本", "最小（mm）", "最大（mm）", "平均（mm）", "最近（mm）")):
            cell.text = heading
        for metric, label in COMPONENTS:
            count, low, high, avg, latest = _stat(_rows(db, station, metric, start, end))
            cells = component_table.add_row().cells
            cells[0].text = label
            cells[1].text = str(count)
            cells[2].text = f"{low:.2f}" if low is not None else "-"
            cells[3].text = f"{high:.2f}" if high is not None else "-"
            cells[4].text = f"{avg:.2f}" if avg is not None else "-"
            cells[5].text = f"{latest:.2f}" if latest is not None else "-"
        resultant_rows = _rows(db, station, "displacement", start, end)
        count, low, high, avg, latest = _stat(resultant_rows)
        threshold = thresholds.get(station.id)
        judgement = "-"
        if latest is not None and threshold is not None:
            judgement = "超阈值" if latest >= threshold else "正常"
        if count and latest is not None and low is not None and high is not None and avg is not None:
            threshold_text = f"阈值 {threshold:.1f} mm，判定 {judgement}" if threshold is not None else "未配置阈值"
            document.add_paragraph(
                f"合位移：样本 {count} 个，最小 {low:.2f} mm，最大 {high:.2f} mm，"
                f"平均 {avg:.2f} mm，最近 {latest:.2f} mm，{threshold_text}。"
            )
        else:
            suffix = f"（阈值 {threshold:.1f} mm）" if threshold is not None else ""
            document.add_paragraph(f"合位移：本期没有有效观测{suffix}。")
        points = [(row.ts.strftime("%m-%d %H:%M"), float(row.value)) for row in resultant_rows]
        if len(points) > 240:
            points = points[:: max(1, len(points) // 240)]
        if points:
            document.add_picture(BytesIO(_chart_png(points, "mm")), width=Inches(6.0))

    document.add_heading("四、基点稳定性", level=1)
    if bases:
        names = "、".join(f"{station.name}（{station.code}）" for station in bases)
        document.add_paragraph(f"本期基点：{names}。基点作为变形监测的稳定基准，不参与位移统计。")
    else:
        document.add_paragraph("本期未登记 GNSS 基点。")

    document.add_heading("五、数据质量与说明", level=1)
    sources = set()
    for station in monitories:
        for row in _rows(db, station, "displacement", start, end):
            sources.add(row.source or "未记录")
    document.add_paragraph(f"数据来源：{'、'.join(sorted(sources)) or '无'}；仅统计 quality=ok 的有效观测。")
    document.add_paragraph("合位移由东/北/垂三分量合成；阈值取该监测点启用中的绝对位移预警规则。")

    document.add_heading("六、签署", level=1)
    document.add_paragraph("编制：____________　　审核：____________　　日期：____年__月__日")

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
