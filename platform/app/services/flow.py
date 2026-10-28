"""流量测站选择：出库/下泄优先，避免多流量站时取到入库站。"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Station

OUTFLOW_KEYWORDS = ("出库", "下泄", "尾水", "泄流")
INFLOW_KEYWORDS = ("入库", "进库", "上游")


def preferred_flow_station(db: Session, site_id: int) -> Station | None:
    """按名称优先选出库/下泄流量站；名称无法判断时取 id 最小的流量站。

    只有一条流量站时直接返回。选中的测站在页面和接口里都会带出名称，
    便于人工核对口径。
    """
    stations = list(
        db.scalars(
            select(Station)
            .where(Station.site_id == site_id, Station.metric == "flow")
            .order_by(Station.id)
        ).all()
    )
    if not stations:
        return None
    if len(stations) == 1:
        return stations[0]
    for keyword in OUTFLOW_KEYWORDS:
        for station in stations:
            if keyword in (station.name or ""):
                return station
    candidates = [
        station
        for station in stations
        if not any(keyword in (station.name or "") for keyword in INFLOW_KEYWORDS)
    ]
    return (candidates or stations)[0]
