"""Agent 内置只读查询：细粒度工具按需查库，替代旧版“预取全部上下文”模式。

所有查询强制按 site_id 过滤；结果只来自平台数据库，不编造未接入能力。
同步实现，由 runtime 的 async 工具通过 asyncio.to_thread 调用。
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ...models import (
    Alarm,
    DikeSegment,
    Hazard,
    InspectionTask,
    MaintenanceOrder,
    Measurement,
    RiskSource,
    Site,
    Station,
)
from .. import rag
from .. import station_status as status_service

LEVEL_LABELS = {1: "红色/特别严重", 2: "橙色/严重", 3: "黄色/较重", 4: "蓝色/一般"}


def get_site(db: Session, site_id: int) -> Site | None:
    return db.get(Site, site_id)


def _latest(db: Session, site_id: int, metric: str):
    return db.execute(
        select(Measurement, Station)
        .join(Station, Station.id == Measurement.station_id)
        .where(
            Measurement.site_id == site_id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    ).first()


def latest_water_level(db: Session, site: Site) -> str:
    row = _latest(db, site.id, "water_level")
    if row is None:
        return f"{site.name} 暂无水位观测数据。"
    measurement, station = row
    extra = f"；汛限水位 {site.flood_limit_level} m" if site.flood_limit_level is not None else ""
    return f"{site.name} 最新水位 {measurement.value:.2f} m（{station.name}，{measurement.ts:%Y-%m-%d %H:%M}）{extra}。"


def latest_rainfall(db: Session, site: Site) -> str:
    row = _latest(db, site.id, "rainfall")
    if row is None:
        return f"{site.name} 暂无雨量观测数据。"
    measurement, station = row
    return f"{site.name} 最新雨量 {measurement.value:.1f} mm（{station.name}，{measurement.ts:%Y-%m-%d %H:%M}）。"


def open_alarms(db: Session, site: Site, limit: int = 5) -> str:
    alarms = db.scalars(
        select(Alarm)
        .where(Alarm.site_id == site.id, Alarm.status.in_(["open", "acked"]))
        .order_by(Alarm.triggered_at.desc())
        .limit(max(1, min(limit, 20)))
    ).all()
    if not alarms:
        return f"{site.name} 当前没有未闭环预警。"
    lines = [
        f"{LEVEL_LABELS.get(alarm.level, str(alarm.level))}：{alarm.message}（{alarm.triggered_at:%m-%d %H:%M}）"
        for alarm in alarms
    ]
    return f"{site.name} 当前 {len(alarms)} 条未闭环预警：\n" + "\n".join(lines)


def inspection_summary(db: Session, site: Site) -> str:
    tasks = db.scalars(select(InspectionTask).where(InspectionTask.site_id == site.id)).all()
    open_count = sum(1 for task in tasks if task.status in {"pending", "in_progress"})
    overdue = sum(1 for task in tasks if task.status == "overdue")
    return (
        f"{site.name} 巡检待办 {open_count} 个，逾期 {overdue} 个，累计任务 {len(tasks)} 个。"
        "详细路线、记录和隐患可在「巡检」页查看。"
    )


def open_hazards(db: Session, site: Site, limit: int = 5) -> str:
    hazards = db.scalars(
        select(Hazard)
        .where(Hazard.site_id == site.id, Hazard.status != "closed")
        .limit(max(1, min(limit, 20)))
    ).all()
    risks = db.scalars(
        select(RiskSource)
        .where(RiskSource.site_id == site.id, RiskSource.status != "closed")
        .limit(max(1, min(limit, 20)))
    ).all()
    if not hazards and not risks:
        return f"{site.name} 当前没有未闭环隐患或危险源。"
    lines = [f"隐患：{hazard.title}（{hazard.severity}，{hazard.status}）" for hazard in hazards]
    lines += [f"危险源：{risk.name}（{risk.risk_level}，{risk.status}）" for risk in risks]
    return f"{site.name} 未闭环隐患 {len(hazards)} 项、危险源 {len(risks)} 项：\n" + "\n".join(lines)


def dike_overview(db: Session, site: Site) -> str:
    dikes = db.scalars(select(DikeSegment).where(DikeSegment.site_id == site.id)).all()
    if not dikes:
        return f"{site.name} 堤防分段台账尚未建立。"
    high = [segment for segment in dikes if segment.risk_level in {"high", "major"}]
    return (
        f"{site.name} 堤防共 {len(dikes)} 段，总长 {sum(segment.length_km for segment in dikes):.2f} km；"
        f"较大以上风险 {len(high)} 段。"
    )


def station_status(db: Session, site: Site) -> str:
    stations = db.scalars(select(Station).where(Station.site_id == site.id)).all()
    online_count, total, _ = status_service.online_counts(stations)
    offline = [station.name for station in stations if not status_service.station_is_online(station)]
    detail = f"离线：{'、'.join(offline)}" if offline else "全部在线"
    return f"{site.name} 共 {total} 个测站，在线 {online_count} 个；{detail}。"


def maintenance_summary(db: Session, site: Site) -> str:
    orders = db.scalars(select(MaintenanceOrder).where(MaintenanceOrder.site_id == site.id)).all()
    overdue = sum(1 for order in orders if order.status == "overdue")
    return f"{site.name} 管护工单 {len(orders)} 个，逾期 {overdue} 个。"


def search_knowledge(db: Session, site: Site, query: str, limit: int = 4) -> str:
    results = rag.search(db, query, site_id=site.id, limit=max(1, min(limit, 8)))
    if not results:
        return "知识库中没有检索到相关资料。可建议管理员在「知识库」登记制度、预案或规范文本。"
    return rag.build_context(results, limit=len(results))


BUILTIN_TOOL_NAMES: dict[str, str] = {
    "get_latest_water_level": "查询当前水库最新水位（含汛限水位对照）",
    "get_latest_rainfall": "查询当前水库最新雨量",
    "list_open_alarms": "查询未闭环预警清单（级别与时间）",
    "get_inspection_summary": "查询巡检待办与逾期情况",
    "list_open_hazards": "查询未闭环隐患与危险源",
    "get_dike_overview": "查询堤防分段与风险概况",
    "get_station_status": "查询测站在线状态",
    "get_maintenance_summary": "查询管护工单概况",
    "search_knowledge": "检索知识库（制度、预案、规范）",
}
