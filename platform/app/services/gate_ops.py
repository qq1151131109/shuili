"""闸门运行（工情）：多闸孔状态、启闭顺序、操作票台账与工情体检。

口径说明：
- 开度、荷重、启闭状态、限位、电源都按测站 metric 取最新一条 quality=ok 的观测，
  不根据操作票登记值反推遥测，也不根据遥测改写登记值。
- 多孔闸门按 gate_no 归组；启闭顺序按“开闸由中间向两边、关闸由两边向中间”给出提示，
  只提示不阻断，因为实际顺序还受闸门布置、检修状态和现场指挥约束。
"""

from __future__ import annotations

import calendar
import re
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import Asset, GateOperation, MaintenanceOrder, Measurement, Station
from .station_status import effective_interval_minutes, station_is_online

OPENING_METRIC = "gate"
LOAD_METRIC = "gate_load"
STATE_METRIC = "gate_state"
LIMIT_METRIC = "gate_limit"
POWER_METRIC = "power_status"

AUX_METRICS = (LOAD_METRIC, STATE_METRIC, LIMIT_METRIC, POWER_METRIC)

STATE_LABELS = {0.0: "停止", 1.0: "开启中", 2.0: "关闭中"}
LIMIT_LABELS = {0.0: "未触发", 1.0: "上限位", 2.0: "下限位"}
POWER_LABELS = {0.0: "失电", 1.0: "主电源", 2.0: "备用电源"}

FLOW_REGIMES = {"steady": "平稳", "unsteady": "波动", "mixed": "明满流交替", "unknown": "未记录"}
DEVICE_STATES = {"normal": "正常", "abnormal": "异常"}

CHECKLIST_LABELS = {
    "power": "主电源与配电正常",
    "standby": "备用启闭方式可用",
    "path": "闸门运行路径无卡阻",
    "limit": "限位与开度指示有效",
}

# 工情体检阈值：与页面说明一致，避免各处口径不同
STALE_HOURS = 3.0
TICKET_OVERDUE_HOURS = 24.0
RECONCILE_TOLERANCE_PCT = 3.0

_NUMERIC = re.compile(r"(\d+)")


def gate_no_key(station: Station) -> tuple[int, int, int]:
    """闸孔排序键：优先按孔号数字，其次按测站 id；没有孔号的排最后。"""
    match = _NUMERIC.search(station.gate_no or "")
    if match:
        return (0, int(match.group(1)), station.id)
    return (1, 0, station.id)


def gate_stations(db: Session, site_id: int) -> list[Station]:
    rows = db.scalars(
        select(Station).where(Station.site_id == site_id, Station.metric == OPENING_METRIC)
    ).all()
    return sorted(rows, key=gate_no_key)


def latest_ok(
    db: Session,
    station_id: int,
    metric: str,
    *,
    until: datetime | None = None,
    hours: float = 24 * 7,
):
    stmt = (
        select(Measurement)
        .where(
            Measurement.station_id == station_id,
            Measurement.metric == metric,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(1)
    )
    reference = until or platform_now()
    stmt = stmt.where(Measurement.ts <= reference, Measurement.ts >= reference - timedelta(hours=hours))
    return db.scalars(stmt).first()


def _measurement_payload(measurement: Measurement | None, station: Station, now: datetime) -> dict:
    if measurement is None:
        return {
            "station_id": station.id,
            "value": None,
            "ts": None,
            "source": "",
            "age_minutes": None,
            "stale": True,
            "online": station_is_online(station, now),
            "reason": "该测点没有 7 天内的有效观测",
        }
    age_minutes = round(max(0.0, (now - measurement.ts).total_seconds() / 60), 1)
    stale_after = max(STALE_HOURS * 60, effective_interval_minutes(station) * 2)
    return {
        "station_id": station.id,
        "value": measurement.value,
        "ts": measurement.ts.isoformat(),
        "source": measurement.source,
        "age_minutes": age_minutes,
        "stale": age_minutes > stale_after,
        "online": station_is_online(station, now),
        "reason": None,
    }


def _derived_state(db: Session, station: Station, now: datetime) -> dict:
    """没有启闭状态传感器时，按最近两次开度变化推算状态，并标明来源。"""
    rows = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == OPENING_METRIC,
            Measurement.quality == "ok",
        )
        .order_by(Measurement.ts.desc())
        .limit(2)
    ).all()
    if len(rows) < 2:
        return {
            "station_id": station.id,
            "value": None,
            "label": None,
            "source_kind": "derived",
            "note": "开度样本不足，无法推算启闭状态",
        }
    delta = rows[0].value - rows[1].value
    if delta > 0.5:
        value, label = 1.0, "开启中"
    elif delta < -0.5:
        value, label = 2.0, "关闭中"
    else:
        value, label = 0.0, "停止"
    return {
        "station_id": station.id,
        "value": value,
        "label": label,
        "ts": rows[0].ts.isoformat(),
        "age_minutes": round(max(0.0, (now - rows[0].ts).total_seconds() / 60), 1),
        "source_kind": "derived",
        "note": "按最近两次开度变化推算，非启闭状态传感器",
    }


def gate_snapshot(db: Session, site_id: int, *, now: datetime | None = None) -> dict:
    """多闸孔运行状态：开度、荷重、启闭状态、限位、电源与新鲜度。"""
    now = now or platform_now()
    openings = gate_stations(db, site_id)
    aux: dict[str, list[Station]] = {metric: [] for metric in AUX_METRICS}
    for station in db.scalars(
        select(Station).where(Station.site_id == site_id, Station.metric.in_(AUX_METRICS))
    ).all():
        aux.setdefault(station.metric, []).append(station)

    def aux_for(metric: str, gate_no: str) -> dict | None:
        candidates = [station for station in aux.get(metric, []) if (station.gate_no or "") == (gate_no or "")]
        if not candidates:
            return None
        station = sorted(candidates, key=lambda item: item.id)[0]
        payload = _measurement_payload(latest_ok(db, station.id, metric), station, now)
        payload["station_name"] = station.name
        payload["unit"] = station.unit
        payload["source_kind"] = "sensor"
        labels = {STATE_METRIC: STATE_LABELS, LIMIT_METRIC: LIMIT_LABELS, POWER_METRIC: POWER_LABELS}.get(metric)
        if labels is not None:
            payload["label"] = labels.get(float(payload["value"])) if payload["value"] is not None else None
        return payload

    gates = []
    for station in openings:
        opening = _measurement_payload(latest_ok(db, station.id, OPENING_METRIC), station, now)
        opening.update(
            {
                "id": station.id,
                "code": station.code,
                "name": station.name,
                "station_name": station.name,
                "gate_no": station.gate_no or "",
                "unit": station.unit or "%",
                "status": station.status,
                "last_seen_at": station.last_seen_at.isoformat() if station.last_seen_at else None,
                "range_max": station.range_max,
            }
        )
        state = aux_for(STATE_METRIC, station.gate_no or "")
        if state is None:
            state = _derived_state(db, station, now)
        gates.append(
            {
                "opening": opening,
                "load": aux_for(LOAD_METRIC, station.gate_no or ""),
                "state": state,
                "limit": aux_for(LIMIT_METRIC, station.gate_no or ""),
                "power": aux_for(POWER_METRIC, station.gate_no or ""),
            }
        )

    configured = bool(gates)
    primary = gates[0] if gates else None
    return {
        "configured": configured,
        "gate_count": len(gates),
        "gates": [
            {**item["opening"], "load": item["load"], "state": item["state"], "limit": item["limit"], "power": item["power"]}
            for item in gates
        ],
        "primary": primary["opening"] if primary else None,
        "warning": None if configured else "未接入闸门开度测点",
        "state_labels": {str(key): label for key, label in STATE_LABELS.items()},
        "limit_labels": {str(key): label for key, label in LIMIT_LABELS.items()},
        "power_labels": {str(key): label for key, label in POWER_LABELS.items()},
        "note": "开度、荷重、启闭状态、限位与电源取最近一条有效实测；停更或离线会单独标注。",
    }


def next_op_no(db: Session, site_id: int, when: datetime | None = None) -> str:
    when = when or platform_now()
    prefix = f"ZM-{when:%Y%m%d}-"
    existing = db.scalars(
        select(GateOperation.op_no).where(
            GateOperation.site_id == site_id, GateOperation.op_no.like(f"{prefix}%")
        )
    ).all()
    used = 0
    for value in existing:
        try:
            used = max(used, int(str(value).rsplit("-", 1)[-1]))
        except ValueError:
            continue
    return f"{prefix}{used + 1:03d}"


def active_ticket(db: Session, site_id: int, station_id: int) -> GateOperation | None:
    return db.scalars(
        select(GateOperation)
        .where(
            GateOperation.site_id == site_id,
            GateOperation.station_id == station_id,
            GateOperation.status.in_(("pending", "approved")),
        )
        .order_by(GateOperation.applied_at.desc())
    ).first()


def sequence_hint(
    gates: list[Station],
    station: Station,
    operation_type: str,
    *,
    active_count: int = 0,
) -> dict:
    """按多孔闸门的对称启闭要求给出顺序提示；只提示不阻断。"""
    numbered = [item for item in gates if (item.gate_no or "").strip()]
    if len(numbered) < 2:
        return {
            "applicable": False,
            "position": None,
            "total": len(gates),
            "text": "单孔闸门，无多孔启闭顺序要求。",
        }
    ordered = sorted(numbered, key=gate_no_key)
    count = len(ordered)
    center = (count - 1) / 2

    def distance(item: Station) -> tuple[float, int]:
        index = ordered.index(item)
        return (abs(index - center), index)

    if operation_type == "close":
        sequence = sorted(ordered, key=lambda item: (-distance(item)[0], distance(item)[1]))
        rule = "关闸应由两边向中间依次对称关闭"
    else:
        sequence = sorted(ordered, key=distance)
        rule = "开闸应由中间向两边依次对称开启"
    position = sequence.index(station) + 1 if station in sequence else None
    prefix = f"按{rule}，本孔为第 {position}/{count} 孔"
    if operation_type == "adjust":
        prefix = f"调整开度按分级均匀原则，本孔为第 {position}/{count} 孔（参考顺序）"
    if active_count:
        prefix = f"{prefix}；当前另有 {active_count} 张未办结票，请先核对现场状态"
    return {
        "applicable": True,
        "position": position,
        "total": count,
        "text": f"{prefix}。",
    }


def level_snapshot(db: Session, site_id: int, *, at: datetime | None = None, hours: float = 6) -> dict:
    """执行前后上下游水位快照：取最近一条有效实测，标注来源时间。"""
    at = at or platform_now()
    result: dict = {"available": False, "up": None, "down": None, "at": None, "reason": None}
    for key, metric in (("up", "water_level_up"), ("down", "water_level_down")):
        station = db.scalars(
            select(Station)
            .where(Station.site_id == site_id, Station.metric == metric)
            .order_by(Station.id)
        ).first()
        if station is None:
            continue
        measurement = latest_ok(db, station.id, metric, until=at, hours=hours)
        if measurement is None:
            continue
        result[key] = round(measurement.value, 3)
        result[f"{key}_station"] = station.name
        result[f"{key}_ts"] = measurement.ts.isoformat()
        result["available"] = True
        if result["at"] is None or measurement.ts > datetime.fromisoformat(result["at"]):
            result["at"] = measurement.ts.isoformat()
    if not result["available"]:
        result["reason"] = f"最近 {hours:g} 小时没有上下游水位有效观测，请按现场记录填写"
    return result


def measured_opening(
    db: Session, station: Station, *, at: datetime, tolerance_minutes: int = 30
) -> tuple[float | None, datetime | None]:
    """执行时刻附近的遥测开度，仅用于与登记值对账。"""
    start = at - timedelta(minutes=tolerance_minutes)
    end = at + timedelta(minutes=tolerance_minutes)
    rows = db.scalars(
        select(Measurement)
        .where(
            Measurement.station_id == station.id,
            Measurement.metric == OPENING_METRIC,
            Measurement.quality == "ok",
            Measurement.ts >= start,
            Measurement.ts <= end,
        )
        .order_by(Measurement.ts.desc())
    ).all()
    if not rows:
        return None, None
    best = min(rows, key=lambda item: abs((item.ts - at).total_seconds()))
    return round(best.value, 3), best.ts


def month_bounds(month: str | None) -> tuple[date, date, str]:
    if month:
        try:
            year, mon = (int(part) for part in month.split("-", 1))
            start = date(year, mon, 1)
        except (ValueError, TypeError):
            raise ValueError("月份格式应为 YYYY-MM")
    else:
        today = platform_now().date()
        start = today.replace(day=1)
    last_day = calendar.monthrange(start.year, start.month)[1]
    end = start + timedelta(days=last_day)
    return start, end, f"{start:%Y-%m}"


def ledger(db: Session, site_id: int, month: str | None = None) -> dict:
    """按月运行操作台账：票号、依据、开度、水位、监护人、异常与签字。"""
    start, end, label = month_bounds(month)
    rows = db.scalars(
        select(GateOperation)
        .where(
            GateOperation.site_id == site_id,
            GateOperation.applied_at >= datetime.combine(start, datetime.min.time()),
            GateOperation.applied_at < datetime.combine(end, datetime.min.time()),
        )
        .order_by(GateOperation.applied_at, GateOperation.id)
    ).all()
    durations = [
        round((row.exec_finished_at - row.exec_started_at).total_seconds() / 60, 1)
        for row in rows
        if row.exec_started_at and row.exec_finished_at
    ]
    executed = [row for row in rows if row.status == "executed"]
    mismatched = [
        row
        for row in executed
        if row.after_opening_pct is not None
        and row.measured_opening_pct is not None
        and abs(row.after_opening_pct - row.measured_opening_pct) > RECONCILE_TOLERANCE_PCT
    ]
    return {
        "month": label,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "count": len(rows),
        "summary": {
            "executed": len(executed),
            "pending": sum(1 for row in rows if row.status == "pending"),
            "approved": sum(1 for row in rows if row.status == "approved"),
            "cancelled": sum(1 for row in rows if row.status == "cancelled"),
            "abnormal": sum(1 for row in rows if row.abnormal.strip() or row.device_after == "abnormal"),
            "average_duration_minutes": round(sum(durations) / len(durations), 1) if durations else None,
            "reconcile_mismatch": len(mismatched),
        },
        "rows": rows,
        "note": (
            "台账按申请时间归月，含调度指令来源；登记开度与遥测开度不一致的记录单独计数，"
            "平台不自动改写任何一方。"
        ),
    }


def health(db: Session, site_id: int, *, now: datetime | None = None) -> dict:
    """工情体检：数据新鲜度、票超时、登记与遥测对账、资产检查与汛前试运行。"""
    now = now or platform_now()
    snapshot = gate_snapshot(db, site_id, now=now)
    items: list[dict] = []

    gates = snapshot["gates"]
    stale = [gate for gate in gates if gate["value"] is not None and gate["stale"]]
    offline = [gate for gate in gates if not gate["online"]]
    missing = [gate for gate in gates if gate["value"] is None]
    if not gates:
        items.append(
            {
                "key": "data",
                "label": "闸门开度数据",
                "status": "unknown",
                "detail": "未接入闸门开度测点，无法判断运行状态",
            }
        )
    else:
        parts = []
        if missing:
            parts.append(f"{len(missing)} 孔无有效观测")
        if stale:
            parts.append(f"{len(stale)} 孔超过 {STALE_HOURS:g} 小时未更新")
        if offline:
            parts.append(f"{len(offline)} 个测站离线")
        items.append(
            {
                "key": "data",
                "label": "闸门开度数据",
                "status": "risk" if missing or offline else "warn" if stale else "ok",
                "detail": "；".join(parts) if parts else f"{len(gates)} 孔开度均在 {STALE_HOURS:g} 小时内更新",
            }
        )

    tickets = db.scalars(
        select(GateOperation).where(
            GateOperation.site_id == site_id, GateOperation.status.in_(("pending", "approved"))
        )
    ).all()
    pending_overdue = [
        row for row in tickets if row.status == "pending" and now - row.applied_at > timedelta(hours=TICKET_OVERDUE_HOURS)
    ]
    approved_overdue = [
        row
        for row in tickets
        if row.status == "approved"
        and row.approved_at
        and now - row.approved_at > timedelta(hours=TICKET_OVERDUE_HOURS)
    ]
    overdue_parts = []
    if pending_overdue:
        overdue_parts.append(f"{len(pending_overdue)} 张待批准超过 {TICKET_OVERDUE_HOURS:g} 小时")
    if approved_overdue:
        overdue_parts.append(f"{len(approved_overdue)} 张已批准超过 {TICKET_OVERDUE_HOURS:g} 小时未登记执行")
    items.append(
        {
            "key": "tickets",
            "label": "操作票时效",
            "status": "warn" if overdue_parts else "ok",
            "detail": "；".join(overdue_parts) if overdue_parts else f"未办结票 {len(tickets)} 张，均在时限内",
            "refs": [row.op_no for row in (pending_overdue + approved_overdue)[:5]],
        }
    )

    executed = db.scalars(
        select(GateOperation).where(
            GateOperation.site_id == site_id,
            GateOperation.status == "executed",
            GateOperation.after_opening_pct.is_not(None),
            GateOperation.measured_opening_pct.is_not(None),
            GateOperation.executed_at >= now - timedelta(days=90),
        )
    ).all()
    mismatched = [
        row for row in executed if abs(row.after_opening_pct - row.measured_opening_pct) > RECONCILE_TOLERANCE_PCT
    ]
    items.append(
        {
            "key": "reconcile",
            "label": "登记与遥测对账",
            "status": "warn" if mismatched else "ok",
            "detail": (
                f"近 90 天 {len(mismatched)} 张票登记开度与遥测相差超过 {RECONCILE_TOLERANCE_PCT:g}%"
                if mismatched
                else f"近 90 天 {len(executed)} 张已执行票，登记开度与遥测一致"
            ),
            "refs": [row.op_no for row in mismatched[:5]],
        }
    )

    assets = db.scalars(
        select(Asset).where(Asset.site_id == site_id, Asset.category == "gate", Asset.status != "retired")
    ).all()
    due = [asset for asset in assets if asset.next_check_at and asset.next_check_at < now]
    items.append(
        {
            "key": "assets",
            "label": "闸门与启闭机检查",
            "status": "risk" if due else "ok" if assets else "unknown",
            "detail": (
                f"{len(due)} 项检查超期：" + "、".join(asset.name for asset in due[:3])
                if due
                else f"{len(assets)} 项资产，检查未超期"
                if assets
                else "未登记闸门类资产"
            ),
        }
    )

    year_start = datetime(now.year, 1, 1)
    orders = db.scalars(
        select(MaintenanceOrder).where(
            MaintenanceOrder.site_id == site_id,
            MaintenanceOrder.status == "done",
            MaintenanceOrder.completed_at.is_not(None),
            MaintenanceOrder.completed_at >= year_start,
        )
    ).all()
    gate_orders = [
        order
        for order in orders
        if ("闸门" in order.title or "启闭" in order.title) and order.category in {"repair", "inspection", "other"}
    ]
    preflood_window_end = datetime(now.year, 5, 31)
    preflood_done = [
        order
        for order in gate_orders
        if order.completed_at and order.completed_at <= preflood_window_end
    ]
    trial_text = (
        f"本年汛前已登记闸门试运行/保养 {len(preflood_done)} 次"
        if preflood_done
        else (
            f"本年汛前未登记闸门试运行/保养（要求汛前至少 1 次），全年已登记 {len(gate_orders)} 次"
            if now >= preflood_window_end
            else "本年汛前闸门试运行/保养尚未登记，汛前应至少完成 1 次"
        )
    )
    items.append(
        {
            "key": "preflood",
            "label": "汛前试运行与保养",
            "status": "ok" if preflood_done else "warn" if gate_orders else "risk",
            "detail": trial_text,
        }
    )

    statuses = [item["status"] for item in items]
    overall = "unknown" if all(status == "unknown" for status in statuses) else (
        "risk" if "risk" in statuses else "warn" if "warn" in statuses else "ok"
    )
    return {
        "generated_at": now.isoformat(),
        "overall": overall,
        "items": items,
        "note": "体检只汇总平台已有数据；未接入项显示未接入，不做估算。",
    }
