"""单对象与多对象时间轴报告（Word）。

面向“所有数字留历史、可以单独一项形成文档、可以对象组合形成文档”的客户要求：
- 单对象：测站基本信息、观测统计、过程线、预警记录、数据质量与签署；
- 多对象：对象清单、统一时间轴采样表、逐对象章节。
数据全部来自 Measurement / Alarm 的落库记录，报告生成不写库、不改变历史。
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta
from io import BytesIO

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Inches, Pt
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import Alarm, DerivedSnapshot, Measurement, Site, Station
from .common import _chart_png

COMPONENT_LABELS = {
    "displacement_e": "东向位移",
    "displacement_n": "北向位移",
    "displacement_u": "垂向位移",
}


def _station_rows(db: Session, station: Station, start: datetime, end: datetime, metric: str | None = None) -> list[Measurement]:
    return list(
        db.scalars(
            select(Measurement)
            .where(
                Measurement.station_id == station.id,
                Measurement.metric == (metric or station.metric),
                Measurement.ts >= start,
                Measurement.ts <= end,
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts)
        ).all()
    )


def _stats(rows: list[Measurement], expected_interval_minutes: int | None, start: datetime, end: datetime) -> dict:
    if not rows:
        return {
            "count": 0,
            "first": None,
            "last": None,
            "min": None,
            "max": None,
            "avg": None,
            "expected": None,
            "completeness": None,
        }
    values = [float(row.value) for row in rows]
    interval = max(1, int(expected_interval_minutes or 10))
    expected = max(1, int((end - start).total_seconds() // 60 // interval) + 1)
    return {
        "count": len(values),
        "first": rows[0].ts,
        "last": rows[-1].ts,
        "min": min(values),
        "max": max(values),
        "avg": sum(values) / len(values),
        "expected": expected,
        "completeness": round(min(100.0, len(values) / expected * 100), 1),
    }


def _style(document: Document) -> None:
    normal = document.styles["Normal"]
    normal.font.name = "宋体"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")


def _add_info_table(document: Document, site: Site, station: Station, title: str = "一、测站基本信息") -> None:
    document.add_heading(title, level=1)
    table = document.add_table(rows=0, cols=4)
    table.style = "Table Grid"
    rows = [
        ("水库", site.name, "测站编码", station.code),
        ("测站名称", station.name, "遥测站码", station.telemetry_code or "-"),
        ("监测项目", station.metric, "单位", station.unit or "-"),
        ("测点高程（m）", station.elevation if station.elevation is not None else "-", "高程基面", station.datum or "-"),
        ("仪器型号", station.model or "-", "标称精度", station.accuracy or "-"),
        ("管理单位", station.management_unit or site.manager or "-", "观测员", station.observer or "-"),
    ]
    if station.metric == "pore_pressure":
        rows.extend(
            [
                ("测压管管口高程（m）", station.pipe_top_elevation if station.pipe_top_elevation is not None else "-",
                 "测压管管底高程（m）", station.pipe_bottom_elevation if station.pipe_bottom_elevation is not None else "-"),
            ]
        )
    if station.metric == "displacement":
        rows.append(
            ("GNSS 角色", "基点" if station.gnss_role == "base" else "监测点" if station.gnss_role == "monitor" else "-",
             "所属基点", station.gnss_base_code or "-"),
        )
    for label_a, value_a, label_b, value_b in rows:
        cells = table.add_row().cells
        cells[0].text = str(label_a)
        cells[1].text = str(value_a)
        cells[2].text = str(label_b)
        cells[3].text = str(value_b)


def _add_stats_table(document: Document, station: Station, stats: dict, title: str = "二、观测统计") -> None:
    document.add_heading(title, level=1)
    table = document.add_table(rows=0, cols=4)
    table.style = "Table Grid"
    unit = station.unit or ""
    rows = [
        ("有效样本", f"{stats['count']} 条", "应有样本", f"{stats['expected']} 条" if stats["expected"] else "-"),
        ("完整率", f"{stats['completeness']} %" if stats["completeness"] is not None else "-", "统计区间",
         f"{stats['first']} ~ {stats['last']}" if stats["first"] else "-"),
        ("最小值", f"{stats['min']:.2f} {unit}" if stats["min"] is not None else "-", "最大值",
         f"{stats['max']:.2f} {unit}" if stats["max"] is not None else "-"),
        ("平均值", f"{stats['avg']:.2f} {unit}" if stats["avg"] is not None else "-", "单位", unit or "-"),
    ]
    for label_a, value_a, label_b, value_b in rows:
        cells = table.add_row().cells
        cells[0].text = str(label_a)
        cells[1].text = str(value_a)
        cells[2].text = str(label_b)
        cells[3].text = str(value_b)


def _add_chart(document: Document, rows: list[Measurement], unit: str, title: str) -> None:
    document.add_heading(title, level=1)
    points = [(row.ts.strftime("%m-%d %H:%M"), float(row.value)) for row in rows]
    # 报告图只保留可读密度：超过 240 点时按步长抽稀，不插值、不补点。
    if len(points) > 240:
        step = max(1, len(points) // 240)
        points = points[::step]
    document.add_picture(BytesIO(_chart_png(points, unit)), width=Inches(6.2))


def _add_alarms(document: Document, db: Session, station: Station, start: datetime, end: datetime, title: str = "四、预警记录") -> None:
    document.add_heading(title, level=1)
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.station_id == station.id, Alarm.triggered_at >= start, Alarm.triggered_at <= end)
        .order_by(Alarm.triggered_at)
    ).all()
    if not alarms:
        document.add_paragraph("统计区间内该测站没有预警记录。")
        return
    table = document.add_table(rows=1, cols=4)
    table.style = "Table Grid"
    for cell, title in zip(table.rows[0].cells, ("触发时间", "级别", "内容", "状态")):
        cell.text = title
    for alarm in alarms:
        cells = table.add_row().cells
        cells[0].text = alarm.triggered_at.strftime("%Y-%m-%d %H:%M")
        cells[1].text = f"{alarm.level} 级"
        cells[2].text = alarm.message or ""
        cells[3].text = alarm.status


def _add_quality(document: Document, rows: list[Measurement], station: Station, title: str = "五、数据质量与说明") -> None:
    document.add_heading(title, level=1)
    sources = Counter(row.source or "未记录" for row in rows)
    source_text = "、".join(f"{name} {count} 条" for name, count in sources.most_common()) or "无"
    document.add_paragraph(f"数据来源：{source_text}。")
    document.add_paragraph(f"统计口径：仅统计 quality=ok 的有效观测；采样间隔按测站登记值 {station.expected_interval_minutes or '-'} 分钟计算应有样本。")
    document.add_paragraph("本报告由水库管理平台按数据库落库观测生成，用于资料整编与内部复核。")


def _snapshot_rows(db: Session, site: Site, start: datetime, end: datetime) -> list[DerivedSnapshot]:
    return list(
        db.scalars(
            select(DerivedSnapshot)
            .where(
                DerivedSnapshot.site_id == site.id,
                DerivedSnapshot.ts >= start,
                DerivedSnapshot.ts <= end,
            )
            .order_by(DerivedSnapshot.ts)
        ).all()
    )


def _add_snapshot_section(
    document: Document,
    db: Session,
    site: Site,
    start: datetime,
    end: datetime,
    title: str,
    *,
    include_chart: bool = True,
) -> bool:
    """派生量快照章节：蓄量/蓄满率/剩余调蓄按小时固化，不随曲线修改重算。"""
    document.add_heading(title, level=1)
    rows = _snapshot_rows(db, site, start, end)
    if not rows:
        document.add_paragraph("统计区间内没有派生量小时快照。")
        return False
    table = document.add_table(rows=1, cols=5)
    table.style = "Table Grid"
    for cell, heading in zip(table.rows[0].cells, ("时间", "水位（m）", "蓄量（万m³）", "蓄满率（%）", "剩余调蓄（万m³）")):
        cell.text = heading
    step = max(1, len(rows) // 120)
    for row in rows[::step]:
        cells = table.add_row().cells
        cells[0].text = row.ts.strftime("%Y-%m-%d %H:%M")
        cells[1].text = f"{row.level:.2f}" if row.level is not None else "-"
        cells[2].text = f"{row.storage_wan_m3:.1f}" if row.storage_wan_m3 is not None else "-"
        cells[3].text = f"{row.storage_ratio:.1f}" if row.storage_ratio is not None else "-"
        cells[4].text = f"{row.remaining_storage_wan_m3:.1f}" if row.remaining_storage_wan_m3 is not None else "-"
    if include_chart:
        points = [(row.ts.strftime("%m-%d %H:%M"), row.storage_wan_m3) for row in rows if row.storage_wan_m3 is not None]
        if len(points) > 240:
            points = points[:: max(1, len(points) // 240)]
        if points:
            document.add_picture(BytesIO(_chart_png(points, "万m3")), width=Inches(6.2))
    document.add_paragraph("快照按小时取当时水位与当时库容曲线计算，用于历史复核；曲线修改不回溯改写已保存的快照。")
    return True


def _add_signature(document: Document, title: str = "六、签署") -> None:
    document.add_heading(title, level=1)
    document.add_paragraph("编制：____________　　审核：____________　　日期：____年__月__日")


def _build_station_section(
    document: Document,
    db: Session,
    site: Site,
    station: Station,
    start: datetime,
    end: datetime,
    *,
    include_info: bool = True,
    section_index: int | None = None,
) -> dict:
    """写一个测站的章节，返回统计摘要供组合报告清单复用。"""
    if section_index is not None:
        document.add_heading(f"{section_index}、{station.name}（{station.code}）", level=1)
        info_title = f"{section_index}.1 测站信息"
        stats_title = f"{section_index}.2 观测统计"
        chart_title = f"{section_index}.3 观测过程线"
        alarm_title = f"{section_index}.4 预警记录"
        quality_title = f"{section_index}.5 数据质量"
    else:
        info_title = "一、测站基本信息"
        stats_title = "二、观测统计"
        chart_title = "三、观测过程线"
        alarm_title = "四、预警记录"
        quality_title = "五、数据质量与说明"
    if include_info:
        _add_info_table(document, site, station, info_title)
    rows = _station_rows(db, station, start, end)
    stats = _stats(rows, station.expected_interval_minutes, start, end)
    _add_stats_table(document, station, stats, stats_title)
    _add_chart(document, rows, station.unit or "", chart_title)
    if station.metric == "displacement":
        component_rows = []
        for metric, label in COMPONENT_LABELS.items():
            component_rows.append((label, _station_rows(db, station, start, end, metric=metric)))
        if any(items for _, items in component_rows):
            document.add_heading("三分量位移统计", level=2)
            table = document.add_table(rows=1, cols=4)
            table.style = "Table Grid"
            for cell, title in zip(table.rows[0].cells, ("分量", "样本", "最小（mm）", "最大（mm）")):
                cell.text = title
            for label, items in component_rows:
                values = [float(row.value) for row in items]
                cells = table.add_row().cells
                cells[0].text = label
                cells[1].text = str(len(values))
                cells[2].text = f"{min(values):.2f}" if values else "-"
                cells[3].text = f"{max(values):.2f}" if values else "-"
    _add_alarms(document, db, station, start, end, alarm_title)
    _add_quality(document, rows, station, quality_title)
    return {"station": station, "stats": stats}


def object_report_docx(db: Session, site: Site, station: Station, start: datetime, end: datetime) -> BytesIO:
    document = Document()
    _style(document)
    title = document.add_heading(f"{site.name} {station.name}观测资料报告", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"统计区间：{start:%Y-%m-%d %H:%M} ~ {end:%Y-%m-%d %H:%M}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} {station.name}观测资料报告"
    document.core_properties.author = "水库管理平台"
    _build_station_section(document, db, site, station, start, end)
    if station.metric == "water_level":
        _add_snapshot_section(document, db, site, start, end, "六、蓄量与特征库容（小时快照）")
        _add_signature(document, "七、签署")
    else:
        _add_signature(document)
    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer


def _timeline_rows(db: Session, stations: list[Station], start: datetime, end: datetime, max_rows: int = 120) -> tuple[list[str], list[list[str]]]:
    """统一时间轴采样：按小时取各对象最近一条有效观测，用于组合报告的时间轴表。"""
    span_hours = max(1, int((end - start).total_seconds() // 3600))
    step_hours = max(1, span_hours // max_rows + 1)
    header = ["时间"] + [f"{station.name}({station.unit or '-'})" for station in stations]
    rows: list[list[str]] = []
    cursor = start
    while cursor <= end:
        row = [cursor.strftime("%m-%d %H:%M")]
        for station in stations:
            value = db.scalars(
                select(Measurement.value)
                .where(
                    Measurement.station_id == station.id,
                    Measurement.metric == station.metric,
                    Measurement.quality == "ok",
                    Measurement.ts <= cursor,
                )
                .order_by(Measurement.ts.desc())
                .limit(1)
            ).first()
            row.append("-" if value is None else f"{float(value):.2f}")
        rows.append(row)
        cursor += timedelta(hours=step_hours)
    return header, rows


def combined_report_docx(db: Session, site: Site, stations: list[Station], start: datetime, end: datetime) -> BytesIO:
    document = Document()
    _style(document)
    title = document.add_heading(f"{site.name} 多对象监测资料汇编（时间轴）", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"统计区间：{start:%Y-%m-%d %H:%M} ~ {end:%Y-%m-%d %H:%M} · 对象 {len(stations)} 个")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} 多对象监测资料汇编"
    document.core_properties.author = "水库管理平台"

    document.add_heading("一、对象清单", level=1)
    table = document.add_table(rows=1, cols=4)
    table.style = "Table Grid"
    for cell, heading in zip(table.rows[0].cells, ("序号", "测站", "编码", "监测项目 / 单位")):
        cell.text = heading
    for index, station in enumerate(stations, start=1):
        cells = table.add_row().cells
        cells[0].text = str(index)
        cells[1].text = station.name
        cells[2].text = station.code
        cells[3].text = f"{station.metric} / {station.unit or '-'}"

    document.add_heading("二、统一时间轴", level=1)
    header, rows = _timeline_rows(db, stations, start, end)
    timeline = document.add_table(rows=1, cols=len(header))
    timeline.style = "Table Grid"
    for cell, heading in zip(timeline.rows[0].cells, header):
        cell.text = heading
    for row in rows:
        cells = timeline.add_row().cells
        for cell, value in zip(cells, row):
            cell.text = value
    document.add_paragraph("时间轴按小时抽样，取每个对象在该时刻及之前最近一条有效观测；无观测记为“-”。")

    has_snapshot = _add_snapshot_section(document, db, site, start, end, "三、水库蓄量时间轴（小时快照）")
    base_index = 4 if has_snapshot else 3
    for index, station in enumerate(stations, start=1):
        _build_station_section(document, db, site, station, start, end, include_info=False, section_index=base_index + index - 1)

    _add_signature(document, "签署")
    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
