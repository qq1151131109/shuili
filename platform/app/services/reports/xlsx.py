"""Excel 报表：水位月报、雨量月报、安全监测汇总。"""

from __future__ import annotations

from datetime import datetime
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Font
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import Measurement, Site, Station
from .common import _daily_values, _month_bounds, _style_sheet, _title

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
