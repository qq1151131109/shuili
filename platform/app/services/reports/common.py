"""报表公共工具：表头样式、过程线图、月界与日聚合。"""

from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import date, datetime
from io import BytesIO

from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from PIL import Image, ImageDraw
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import Measurement, Site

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
