"""专题台账报表：督查、病险、降等、白蚁、入侵与溃坝下游对象。

这些模块此前只在前端列表里看，不能随月报归档。这里按自然月导出，字段只来自
平台登记，未登记的事项不补造；溃坝下游对象只列静态台账，不含洪水演进结果。
"""

from __future__ import annotations

from datetime import datetime
from io import BytesIO

from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import (
    DamBreakTarget,
    DamDefectRecord,
    DecommissionRequest,
    IntrusionEvent,
    Site,
    SupervisionIssue,
    TermiteCheck,
    TermitePoint,
)
from .common import _month_bounds, _style_sheet, _title

KINDS = {"downgrade": "降等", "scrap": "报废"}
DEFECT_LEVELS = {"一类坝": "一类坝", "二类坝": "二类坝", "三类坝": "三类坝"}
TERMITE_RESULTS = {"normal": "正常", "termite": "发现白蚁", "damaged": "装置损坏"}
SEVERITIES = {"major": "重大", "medium": "一般", "minor": "轻微", "none": "无", "light": "轻度", "moderate": "中度", "severe": "重度"}
ISSUE_CATEGORIES = {"engineering": "工程", "equipment": "设备", "management": "管理", "archive": "档案", "safety": "安全"}
EVENT_TYPES = {"intrusion": "闯入", "cross_line": "越界", "loiter": "逗留", "other": "其他"}
TARGET_KINDS = {"village": "村庄", "school": "学校", "hospital": "医院", "factory": "工厂", "road": "道路", "bridge": "桥梁", "farmland": "农田"}
STATUS_LABELS = {
    "open": "未闭环",
    "rectifying": "整改中",
    "closed": "已关闭",
    "draft": "草稿",
    "submitted": "已上报",
    "approved": "已批复",
    "rejected": "已驳回",
    "effective": "已生效",
    "acked": "已确认",
}


def _fmt(value: datetime | None) -> str:
    return value.strftime("%Y-%m-%d %H:%M") if value else ""


def _date(value) -> str:
    return value.strftime("%Y-%m-%d") if value else ""


def _sheet(wb: Workbook, title: str, site: Site, subtitle: str, headers: list[str], rows: list[list]) -> None:
    ws = wb.create_sheet(title)
    _title(ws, site, title, subtitle)
    _style_sheet(ws, headers)
    if not rows:
        ws.cell(row=5, column=1, value="本月无记录")
        return
    for index, row in enumerate(rows, start=5):
        for col, value in enumerate(row, start=1):
            ws.cell(row=index, column=col, value=value)


def topics_report(db: Session, site: Site, year: int, month: int) -> BytesIO:
    start, end = _month_bounds(year, month)
    subtitle = f"统计月份：{year}-{month:02d}；只列平台已登记事项，未登记不会自动补造。"

    issues = db.scalars(
        select(SupervisionIssue)
        .where(
            SupervisionIssue.site_id == site.id,
            SupervisionIssue.created_at >= start,
            SupervisionIssue.created_at <= end,
        )
        .order_by(SupervisionIssue.created_at)
    ).all()
    defects = db.scalars(
        select(DamDefectRecord)
        .where(DamDefectRecord.site_id == site.id)
        .order_by(DamDefectRecord.identified_on.desc())
    ).all()
    decommissions = db.scalars(
        select(DecommissionRequest)
        .where(DecommissionRequest.site_id == site.id)
        .order_by(DecommissionRequest.created_at.desc())
    ).all()
    termite_points = {
        point.id: point
        for point in db.scalars(select(TermitePoint).where(TermitePoint.site_id == site.id)).all()
    }
    checks = db.scalars(
        select(TermiteCheck)
        .where(
            TermiteCheck.site_id == site.id,
            TermiteCheck.checked_on >= start.date(),
            TermiteCheck.checked_on <= end.date(),
        )
        .order_by(TermiteCheck.checked_on)
    ).all()
    intrusions = db.scalars(
        select(IntrusionEvent)
        .where(
            IntrusionEvent.site_id == site.id,
            IntrusionEvent.occurred_at >= start,
            IntrusionEvent.occurred_at <= end,
        )
        .order_by(IntrusionEvent.occurred_at)
    ).all()
    targets = db.scalars(
        select(DamBreakTarget)
        .where(DamBreakTarget.site_id == site.id)
        .order_by(DamBreakTarget.distance_km.is_(None), DamBreakTarget.distance_km)
    ).all()

    wb = Workbook()
    wb.remove(wb.active)

    _sheet(
        wb,
        "督查问题",
        site,
        subtitle,
        ["登记时间", "问题", "类别", "等级", "责任人", "整改期限", "状态", "整改措施", "销号时间"],
        [
            [
                _fmt(issue.created_at),
                issue.title,
                ISSUE_CATEGORIES.get(issue.category, issue.category),
                SEVERITIES.get(issue.severity, issue.severity),
                issue.responsible or "未填",
                _date(issue.due_on),
                STATUS_LABELS.get(issue.status, issue.status),
                issue.rectification,
                _fmt(issue.closed_at),
            ]
            for issue in issues
        ],
    )
    _sheet(
        wb,
        "病险认定",
        site,
        subtitle,
        ["认定日期", "安全类别", "病害类型", "结论", "鉴定单位", "文号", "限制运用", "状态", "销号日期"],
        [
            [
                _date(record.identified_on),
                DEFECT_LEVELS.get(record.level, record.level),
                "、".join(record.defect_types or []),
                record.conclusion,
                record.authority,
                record.document_no,
                record.restriction,
                STATUS_LABELS.get(record.status, record.status),
                _date(record.closed_on),
            ]
            for record in defects
        ],
    )
    _sheet(
        wb,
        "降等报废",
        site,
        subtitle,
        ["类型", "申请理由", "技术结论", "主管部门", "批复文号", "批复日期", "状态", "生效日期"],
        [
            [
                KINDS.get(record.kind, record.kind),
                record.reason,
                record.technical_conclusion,
                record.authority,
                record.approval_no,
                _date(record.approved_on),
                STATUS_LABELS.get(record.status, record.status),
                _date(record.effective_on),
            ]
            for record in decommissions
        ],
    )
    _sheet(
        wb,
        "白蚁检查",
        site,
        subtitle,
        ["检查日期", "监测点", "类型", "结果", "危害等级", "处置措施", "检查人"],
        [
            [
                _date(check.checked_on),
                f"{termite_points[check.point_id].code} {termite_points[check.point_id].name}"
                if check.point_id in termite_points
                else f"#{check.point_id}",
                "监测桩" if (point := termite_points.get(check.point_id)) and point.kind == "pile" else "诱饵站",
                TERMITE_RESULTS.get(check.result, check.result),
                SEVERITIES.get(check.severity, check.severity),
                check.action,
                check.recorded_by,
            ]
            for check in checks
        ],
    )
    _sheet(
        wb,
        "入侵告警",
        site,
        subtitle,
        ["发生时间", "类型", "来源", "置信度", "状态", "处置人", "处置时间", "说明"],
        [
            [
                _fmt(event.occurred_at),
                EVENT_TYPES.get(event.event_type, event.event_type),
                "视频平台推送" if event.source == "vms" else "人工上报",
                "" if event.confidence is None else f"{event.confidence:.0%}",
                STATUS_LABELS.get(event.status, event.status),
                event.handled_by,
                _fmt(event.handled_at),
                event.note,
            ]
            for event in intrusions
        ],
    )
    _sheet(
        wb,
        "溃坝下游对象",
        site,
        "静态台账：只做高程与距离登记，不含淹没范围、水深与到达时间。",
        ["名称", "类型", "距坝距离(km)", "地坪高程(m)", "人口", "说明"],
        [
            [
                target.name,
                TARGET_KINDS.get(target.kind, target.kind),
                "" if target.distance_km is None else target.distance_km,
                "" if target.ground_elevation is None else target.ground_elevation,
                "" if target.population is None else target.population,
                target.note,
            ]
            for target in targets
        ],
    )

    buffer = BytesIO()
    wb.save(buffer)
    buffer.seek(0)
    return buffer
