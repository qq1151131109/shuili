"""预报留痕与误差统计：把每次预报存下来，用随后的实测滚动检验。"""

from __future__ import annotations

from bisect import bisect_left
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import ForecastRun, Measurement, Site
from . import forecast

NOTE = "误差按预报时刻与最近实测（±30 分钟）对比；样本少时只作趋势参考。"


def record_run(db: Session, site: Site, result: dict, user_name: str = "system") -> ForecastRun:
    if not result.get("configured"):
        raise ValueError("预报未配置成功，不能留痕")
    assumptions = result.get("assumptions") or {}
    current = result.get("current") or {}
    run = ForecastRun(
        site_id=site.id,
        issued_at=platform_now(),
        hours=int(assumptions.get("hours") or len(result.get("series") or [])),
        current_level=float(current.get("level") or 0),
        rain_source=str(assumptions.get("rain_source") or ""),
        rain_is_demo=bool(assumptions.get("rain_is_demo")),
        total_rain_mm=float(assumptions.get("rain_total_mm") or 0),
        predicted=[
            {"hour": point["hour"], "ts": point["ts"], "level": point["level"]}
            for point in result.get("series") or []
        ],
        model=str(result.get("model") or ""),
        created_by=user_name,
    )
    db.add(run)
    db.flush()
    return run


def _nearest(times: list[datetime], target: datetime) -> int | None:
    if not times:
        return None
    index = bisect_left(times, target)
    candidates = []
    if index < len(times):
        candidates.append(index)
    if index > 0:
        candidates.append(index - 1)
    if not candidates:
        return None
    best = min(candidates, key=lambda item: abs((times[item] - target).total_seconds()))
    return best if abs((times[best] - target).total_seconds()) <= 1800 else None


def accuracy(db: Session, site_id: int, limit: int = 10) -> dict:
    limit = max(1, min(50, limit))
    runs = list(
        db.scalars(
            select(ForecastRun)
            .where(ForecastRun.site_id == site_id)
            .order_by(ForecastRun.issued_at.desc(), ForecastRun.id.desc())
            .limit(limit)
        ).all()
    )
    if not runs:
        return {
            "available": False,
            "runs": [],
            "by_hour": [],
            "reason": "还没有预报留痕；在水情预报页记录一次预报后才能统计误差",
            "note": NOTE,
        }
    station = forecast.water_station(db, site_id)
    if station is None:
        return {"available": False, "runs": [], "by_hour": [], "reason": "缺少库水位站", "note": NOTE}
    earliest = min(run.issued_at for run in runs)
    now = platform_now()
    rows = db.execute(
        select(Measurement.ts, Measurement.value)
        .where(
            Measurement.site_id == site_id,
            Measurement.station_id == station.id,
            Measurement.metric == "water_level",
            Measurement.quality == "ok",
            Measurement.ts >= earliest,
            Measurement.ts <= now,
        )
        .order_by(Measurement.ts)
    ).all()
    actual = [(row[0], float(row[1])) for row in rows]
    times = [item[0] for item in actual]
    by_hour: dict[int, list[float]] = {}
    summaries = []
    for run in runs:
        errors: list[float] = []
        matched = 0
        for point in run.predicted or []:
            try:
                target = datetime.fromisoformat(point["ts"])
                predicted_level = float(point["level"])
            except (KeyError, TypeError, ValueError):
                continue
            if target > now:
                continue
            index = _nearest(times, target)
            if index is None:
                continue
            error = predicted_level - actual[index][1]
            errors.append(error)
            matched += 1
            by_hour.setdefault(int(point.get("hour") or 0), []).append(error)
        if errors:
            mae = sum(abs(error) for error in errors) / len(errors)
            rmse = (sum(error * error for error in errors) / len(errors)) ** 0.5
            bias = sum(errors) / len(errors)
        else:
            mae = rmse = bias = None
        summaries.append(
            {
                "id": run.id,
                "issued_at": run.issued_at.isoformat(),
                "hours": run.hours,
                "rain_source": run.rain_source,
                "rain_is_demo": run.rain_is_demo,
                "total_rain_mm": run.total_rain_mm,
                "current_level": run.current_level,
                "matched": matched,
                "predicted": len(run.predicted or []),
                "mae_m": round(mae, 3) if mae is not None else None,
                "rmse_m": round(rmse, 3) if rmse is not None else None,
                "bias_m": round(bias, 3) if bias is not None else None,
            }
        )
    by_hour_rows = [
        {
            "hour": hour,
            "samples": len(values),
            "mae_m": round(sum(abs(value) for value in values) / len(values), 3),
            "bias_m": round(sum(values) / len(values), 3),
        }
        for hour, values in sorted(by_hour.items())
    ]
    return {
        "available": bool(by_hour_rows),
        "runs": summaries,
        "by_hour": by_hour_rows,
        "reason": None if by_hour_rows else "预报刚记录，还没有到期的实测可对比",
        "note": NOTE,
    }
