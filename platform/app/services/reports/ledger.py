"""运行台账报表：调度指令、闸门操作、放水记录与应急响应。

这四类记录是“监测→预报→预警→调度→闸门→复盘→报表”主线的留痕，
月报里必须能一起导出，不能只出水情和雨量。
"""

from __future__ import annotations

from datetime import datetime
from io import BytesIO

from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import (
    Alarm,
    DispatchOrder,
    EmergencyEvent,
    GateOperation,
    ReleaseRecord,
    Site,
)
from .common import _month_bounds, _style_sheet, _title

PURPOSE_LABELS = {
    "domestic": "生活供水",
    "irrigation": "灌溉",
    "industry": "工业",
    "ecological": "生态",
    "other": "其他",
    "flood": "洪水弃水",
}
MEASURE_LABELS = {
    "weir": "量水堰",
    "meter": "水表",
    "electric": "以电折水",
    "velocity": "流速仪",
    "estimate": "估算",
    "other": "其他",
}
OPERATION_LABELS = {"open": "开闸", "close": "关闸", "adjust": "调整开度"}
LEVEL_LABELS = {"I": "Ⅰ级", "II": "Ⅱ级", "III": "Ⅲ级", "IV": "Ⅳ级"}
EVENT_LABELS = {
    "flood": "洪水",
    "landslide": "滑坡",
    "seepage": "渗漏",
    "damage": "工程损坏",
    "power": "供电中断",
    "other": "其他",
}


def _fmt(value: datetime | None) -> str:
    return value.strftime("%Y-%m-%d %H:%M") if value else ""


def _sheet(wb: Workbook, title: str, site: Site, subtitle: str, headers: list[str], rows: list[list]):
    ws = wb.create_sheet(title)
    _title(ws, site, title, subtitle)
    _style_sheet(ws, headers)
    if not rows:
        ws.cell(row=5, column=1, value="本月无记录")
        return
    for index, row in enumerate(rows, start=5):
        for col, value in enumerate(row, start=1):
            ws.cell(row=index, column=col, value=value)


def operations_ledger_report(db: Session, site: Site, year: int, month: int) -> BytesIO:
    start, end = _month_bounds(year, month)
    subtitle = f"统计月份：{year}-{month:02d}；记录来自平台登记，未登记的事项不会自动补造。"

    orders = db.scalars(
        select(DispatchOrder)
        .where(
            DispatchOrder.site_id == site.id,
            DispatchOrder.created_at >= start,
            DispatchOrder.created_at <= end,
        )
        .order_by(DispatchOrder.created_at)
    ).all()
    order_numbers = {
        order.id: order.order_no
        for order in db.scalars(select(DispatchOrder).where(DispatchOrder.site_id == site.id)).all()
    }
    operations = db.scalars(
        select(GateOperation)
        .where(
            GateOperation.site_id == site.id,
            GateOperation.applied_at >= start,
            GateOperation.applied_at <= end,
        )
        .order_by(GateOperation.applied_at)
    ).all()
    releases = db.scalars(
        select(ReleaseRecord)
        .where(
            ReleaseRecord.site_id == site.id,
            ReleaseRecord.released_at >= start,
            ReleaseRecord.released_at <= end,
        )
        .order_by(ReleaseRecord.released_at)
    ).all()
    events = db.scalars(
        select(EmergencyEvent)
        .where(
            EmergencyEvent.site_id == site.id,
            EmergencyEvent.started_at >= start,
            EmergencyEvent.started_at <= end,
        )
        .order_by(EmergencyEvent.started_at)
    ).all()
    alarm_messages = {
        alarm.id: alarm.message
        for alarm in db.scalars(select(Alarm).where(Alarm.site_id == site.id)).all()
    }

    wb = Workbook()
    wb.remove(wb.active)

    _sheet(
        wb,
        "调度指令",
        site,
        subtitle,
        ["指令号", "标题", "状态", "目标水位(m)", "目标开度(%)", "拟令人", "下达人", "下达时间", "回令人", "回令时间", "关闭人", "关闭时间", "执行结果/复盘"],
        [
            [
                item.order_no,
                item.title,
                {"draft": "拟令", "issued": "已下达", "acknowledged": "已回令", "closed": "已关闭", "cancelled": "已取消"}.get(item.status, item.status),
                item.target_level,
                item.target_opening_pct,
                item.drafted_by,
                item.issued_by,
                _fmt(item.issued_at),
                item.acknowledged_by,
                _fmt(item.acknowledged_at),
                item.closed_by,
                _fmt(item.closed_at),
                item.feedback,
            ]
            for item in orders
        ],
    )

    _sheet(
        wb,
        "闸门操作",
        site,
        subtitle,
        ["申请时间", "闸门", "操作类型", "操作前开度(%)", "目标开度(%)", "实际开度(%)", "状态", "申请人", "批准人", "执行人", "执行时间", "关联指令", "原因"],
        [
            [
                _fmt(item.applied_at),
                item.gate_name,
                OPERATION_LABELS.get(item.operation_type, item.operation_type),
                item.before_opening_pct,
                item.target_opening_pct,
                item.after_opening_pct,
                {"pending": "待批准", "approved": "已批准", "executed": "已执行", "cancelled": "已取消"}.get(item.status, item.status),
                item.applicant,
                item.approver,
                item.executor,
                _fmt(item.executed_at),
                order_numbers.get(item.dispatch_order_id, "") if item.dispatch_order_id else "",
                item.reason,
            ]
            for item in operations
        ],
    )

    _sheet(
        wb,
        "放水记录",
        site,
        subtitle,
        ["放水时间", "用途", "受水对象", "水量(万m³)", "时长(h)", "闸门开度(%)", "是否计量", "计量方式", "凭证", "登记人", "备注"],
        [
            [
                _fmt(item.released_at),
                PURPOSE_LABELS.get(item.purpose, item.purpose),
                item.target,
                item.volume_wan_m3,
                item.duration_hours,
                item.gate_opening_pct,
                "已计量" if item.measured else "未计量",
                MEASURE_LABELS.get(item.measure_method, item.measure_method),
                item.evidence_name or ("已上传" if item.evidence_url else "未上传"),
                item.recorded_by,
                item.note,
            ]
            for item in releases
        ],
    )

    _sheet(
        wb,
        "应急响应",
        site,
        subtitle,
        ["启动时间", "事件", "类型", "级别", "来源", "关联预警", "指挥人员", "启动人", "结束时间", "结束人", "处置措施", "结束说明与复盘"],
        [
            [
                _fmt(item.started_at),
                item.title,
                EVENT_LABELS.get(item.event_type, item.event_type),
                LEVEL_LABELS.get(item.level, item.level),
                {"manual": "人工启动", "alarm": "预警转入", "inspection": "巡检转入"}.get(item.source, item.source),
                alarm_messages.get(item.alarm_id, "") if item.alarm_id else "",
                item.command_lead,
                item.started_by,
                _fmt(item.closed_at),
                item.closed_by,
                item.measures,
                item.review,
            ]
            for item in events
        ],
    )

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer
