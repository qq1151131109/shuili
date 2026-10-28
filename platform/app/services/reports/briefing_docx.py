"""值班一页纸 Word 归档：与 HTML 版共用同一份 briefing_context。"""

from __future__ import annotations

from io import BytesIO

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Pt
from sqlalchemy.orm import Session

from ...models import Site
from .briefing import briefing_context

LEVEL_LABELS = {"I": "Ⅰ级", "II": "Ⅱ级", "III": "Ⅲ级", "IV": "Ⅳ级"}
ALARM_STATUS = {"open": "未处置", "acked": "已确认", "closed": "已关闭"}
SHIFT_TYPES = {"day": "白班", "night": "夜班", "full": "全天"}
SHIFT_STATUS = {"planned": "待值班", "on_duty": "在岗", "handed_over": "已交接"}
DISPATCH_STATUS = {"draft": "拟令", "issued": "已下达", "acknowledged": "已回令", "closed": "已关闭", "cancelled": "已取消"}


def _setup(document: Document) -> None:
    normal = document.styles["Normal"]
    normal.font.name = "宋体"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")


def _table(document: Document, headers: list[str], rows: list[list[str]]) -> None:
    table = document.add_table(rows=1, cols=len(headers))
    table.style = "Table Grid"
    for index, header in enumerate(headers):
        table.rows[0].cells[index].text = header
    for row in rows:
        cells = table.add_row().cells
        for index, value in enumerate(row):
            cells[index].text = str(value)


def _number(value: float | None, digits: int = 2) -> str:
    return "—" if value is None else f"{value:.{digits}f}"


def briefing_docx(db: Session, site: Site, *, hours: int = 24) -> BytesIO:
    ctx = briefing_context(db, site, hours=hours)
    document = Document()
    _setup(document)

    title = document.add_heading(f"{site.name} 值班一页纸", level=0)
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta = document.add_paragraph(f"{site.code} · {site.region or '—'} · 简报时段 {ctx['period_label']} · 生成时间 {ctx['generated_at']}")
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    document.core_properties.title = f"{site.name} 值班一页纸 {ctx['generated_at']}"
    document.core_properties.author = "水库管理平台"

    document.add_heading("一、当前水情", level=1)
    _table(
        document,
        ["库水位（m）", "距汛限", "蓄水量（万m³）", "水位趋势"],
        [[
            _number(ctx["current_level"]),
            ctx["flood_gap_text"],
            _number(ctx["current_storage_wan_m3"], 1),
            ctx["trend_text"],
        ]],
    )
    document.add_paragraph(f"水位观测时间 {ctx['water_ts'] or '—'}；蓄水量由{'已率定' if ctx['capacity_curve'] and ctx['capacity_curve'].calibrated else '未率定'}库容曲线换算。")

    document.add_heading("二、雨情", level=1)
    observed = ctx["observed_totals"] or {}
    forecast_totals = ctx["forecast_totals"] or {}
    _table(
        document,
        ["时段", "面雨量（mm）", "说明"],
        [
            ["近 1 小时", str(observed.get("1h", "—")), f"实况面雨量按{ctx['areal_method']}估算"],
            ["近 3 小时", str(observed.get("3h", "—")), ""],
            ["近 24 小时", str(observed.get("24h", "—")), ""],
            ["未来 1 小时（预报）", str(forecast_totals.get("1h", "—")), f"预报来源：{ctx['rain_source_label'] or '暂无有效预报'}"],
            ["未来 3 小时（预报）", str(forecast_totals.get("3h", "—")), ""],
            ["未来 24 小时（预报）", str(forecast_totals.get("24h", "—")), ""],
        ],
    )
    if ctx["rain_forecast_note"]:
        document.add_paragraph(ctx["rain_forecast_note"])

    document.add_heading("三、预报结论", level=1)
    if ctx["forecast"]:
        forecast = ctx["forecast"]
        _table(
            document,
            ["预计最高水位（m）", "峰值时间", "预见期（h）", "预见期雨量（mm）"],
            [[_number(forecast["peak_level"], 3), forecast["peak_ts"], str(forecast["hours"]), str(forecast["rain_total_mm"])]],
        )
        document.add_paragraph(f"模型：{forecast.get('model_label') or forecast['model']}；起报水位 {forecast['current_level']} m；{forecast['flood_text']}")
    else:
        document.add_paragraph(ctx["forecast_reason"] or "当前没有可用的预报成果。")

    document.add_heading("四、纳雨能力", level=1)
    document.add_paragraph(ctx["capacity_text"])

    document.add_heading("五、值班与叫应", level=1)
    duty = ctx["duty"]
    today = duty["today"]
    if today:
        document.add_paragraph(
            f"带班领导：{today.leader or '未填'}；电话：{today.leader_phone or '—'}；"
            f"值班人员：{today.members or '未填'}；班次：{SHIFT_TYPES.get(today.shift_type, today.shift_type)}；"
            f"状态：{SHIFT_STATUS.get(today.status, today.status)}。"
        )
    else:
        document.add_paragraph("今日未安排值班，请补登值班表和交接班记录。")
    document.add_paragraph(
        f"近 7 天通知 {duty['callout_notified']} 人，人工登记应答 {duty['callout_answered']} 人，"
        f"叫应率 {duty['callout_rate_text']}；通知发送成功不计为应答。"
    )
    if duty["unanswered"]:
        document.add_paragraph("未应答：" + "、".join(item.person_name for item in duty["unanswered"]) + "。")

    document.add_heading("六、调度与应急", level=1)
    dispatch = ctx["dispatch"]
    if dispatch["plan"]:
        plan = dispatch["plan"]
        document.add_paragraph(
            f"生效调度计划：{plan.plan_year} 年{dispatch['plan_type_label']}；"
            f"汛限 {_number(plan.flood_limit_level)} m，正常蓄水位 {_number(plan.normal_level)} m，"
            f"最大下泄 {_number(plan.max_discharge, 1)} m³/s。"
        )
    else:
        document.add_paragraph("未登记生效调度计划。")
    last = dispatch["last_operation"]
    last_text = ""
    if last:
        last_text = (
            f"；最近执行：{last.gate_name} {_number(last.before_opening_pct, 1)}% → "
            f"{_number(last.after_opening_pct, 1)}%"
        )
    document.add_paragraph(
        f"执行中/待回令指令 {len(dispatch['open_orders'])} 条；待批准或待执行操作票 "
        f"{dispatch['pending_tickets']} 张{last_text}。"
    )
    for order in dispatch["open_orders"]:
        target = []
        if order.target_level is not None:
            target.append(f"{order.target_level} m")
        if order.target_opening_pct is not None:
            target.append(f"{order.target_opening_pct}%")
        document.add_paragraph(
            f"{order.order_no} {order.title}；目标 {' / '.join(target) or '—'}；"
            f"状态 {DISPATCH_STATUS.get(order.status, order.status)}。"
        )
    emergency = ctx["emergency"]
    active_text = "、".join(
        f"{item.title}（{LEVEL_LABELS.get(item.level, item.level)}，{item.command_lead or '未填指挥'}）"
        for item in emergency["active"]
    )
    document.add_paragraph(f"应急响应中 {emergency['active_count']} 起" + (f"：{active_text}。" if active_text else "。"))
    gaps = "；".join(emergency["gaps"])
    document.add_paragraph(
        f"预案 {emergency['plan_count']} 份（原件 {emergency['plan_files']}），"
        f"演练 {emergency['drill_count']} 次（原件 {emergency['drill_files']}）。" + (f"{gaps}。" if gaps else "")
    )

    document.add_heading("七、预警与工程状态", level=1)
    alarm_counts = ctx["alarm_counts"]
    inspection = ctx["inspection"]
    gate_text = f"；{ctx['gate_text']}" if ctx["gate_text"] else ""
    document.add_paragraph(
        f"未闭环预警 {alarm_counts['open']} 条（一级 {alarm_counts['level1']} 条，"
        f"预报预警 {alarm_counts['forecast']} 条）；测站在线 {ctx['station_online']}/{ctx['station_total']}；"
        f"巡检待办 {inspection['open']} 个（逾期 {inspection['overdue']} 个），"
        f"未闭环隐患 {inspection['hazards_open']} 项{gate_text}。"
    )
    if ctx["alarms"]:
        _table(
            document,
            ["时间", "级别", "内容", "状态"],
            [
                [
                    alarm.triggered_at.strftime("%m-%d %H:%M"),
                    f"{alarm.level} 级",
                    alarm.message,
                    ALARM_STATUS.get(alarm.status, alarm.status),
                ]
                for alarm in ctx["alarms"]
            ],
        )

    document.add_heading("八、值班结论", level=1)
    document.add_paragraph(ctx["conclusion"])
    document.add_paragraph(ctx["disclaimer"])

    document.add_heading("九、签批", level=1)
    _table(
        document,
        ["值班人", "审核人", "带班领导"],
        [["日期：____年__月__日", "日期：____年__月__日", "日期：____年__月__日"]],
    )
    document.add_paragraph(
        "本值班一页纸由平台根据已接入测站、预报留痕、值班叫应、调度与应急记录自动生成，供值班会商参考。"
    )

    buffer = BytesIO()
    document.save(buffer)
    buffer.seek(0)
    return buffer
