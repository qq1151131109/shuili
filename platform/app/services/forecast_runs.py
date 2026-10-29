"""预报留痕与误差统计：把每次预报存下来，用随后的实测滚动检验。"""

from __future__ import annotations

from bisect import bisect_left
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import platform_now
from ..models import ForecastRun, Measurement, Site
from . import capacity, forecast

NOTE = (
    "误差按预报时刻与最近实测（±30 分钟）对比；预报洪峰取预报过程最大值，"
    "实测洪峰、峰现时间和径流深误差只在预见期结束后统计。"
    "样本少时只作趋势参考，不能替代专业预报方案评定。"
)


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


def accuracy(db: Session, site_id: int, limit: int = 10, threshold_m: float = 0.10) -> dict:
    """预报误差统计：水位误差、合格率、NSE，以及已完成预见期的洪峰/峰现/径流深误差。

    洪峰和峰现时间只在预见期已经结束后统计；未到期的预报只统计已到期部分，
    并标记 complete=false，避免拿半段过程冒充完整精度。
    """
    limit = max(1, min(50, limit))
    threshold_m = max(0.01, min(1.0, threshold_m))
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
            "summary": None,
            "threshold_m": threshold_m,
            "reason": "还没有预报留痕；在水情预报页记录一次预报后才能统计误差",
            "note": NOTE,
        }
    station = forecast.water_station(db, site_id)
    if station is None:
        return {"available": False, "runs": [], "by_hour": [], "summary": None, "threshold_m": threshold_m, "reason": "缺少库水位站", "note": NOTE}
    site = db.get(Site, site_id)
    curve = capacity.curve_for_site(db, site_id)
    catchment = (site.catchment_area_km2 or 0.0) if site is not None else 0.0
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
        observed_matched: list[float] = []
        predicted_points: list[tuple[datetime, float]] = []
        for point in run.predicted or []:
            try:
                target = datetime.fromisoformat(point["ts"])
                predicted_level = float(point["level"])
            except (KeyError, TypeError, ValueError):
                continue
            predicted_points.append((target, predicted_level))
            if target > now:
                continue
            index = _nearest(times, target)
            if index is None:
                continue
            error = predicted_level - actual[index][1]
            errors.append(error)
            observed_matched.append(actual[index][1])
            by_hour.setdefault(int(point.get("hour") or 0), []).append(error)

        matched = len(errors)
        mae = sum(abs(error) for error in errors) / matched if matched else None
        rmse = (sum(error * error for error in errors) / matched) ** 0.5 if matched else None
        bias = sum(errors) / matched if matched else None
        qualified = sum(1 for error in errors if abs(error) <= threshold_m)
        nse = None
        if matched >= 2:
            mean_observed = sum(observed_matched) / matched
            sst = sum((value - mean_observed) ** 2 for value in observed_matched)
            if sst > 0:
                nse = 1 - sum(error * error for error in errors) / sst

        horizon_end = run.issued_at + timedelta(hours=run.hours)
        complete = horizon_end <= now
        peak_error = peak_time_error = None
        observed_peak = predicted_peak = None
        runoff_predicted = runoff_observed = runoff_error = None
        # 预报洪峰是模型输出，预见期未结束也可给出；实测洪峰与误差只在预见期结束后统计。
        if predicted_points:
            predicted_peak_ts, predicted_peak = max(predicted_points, key=lambda item: item[1])
        if complete and predicted_points:
            window = [(ts, value) for ts, value in actual if run.issued_at <= ts <= horizon_end]
            if window:
                observed_peak_ts, observed_peak = max(window, key=lambda item: item[1])
                peak_error = predicted_peak - observed_peak
                peak_time_error = (predicted_peak_ts - observed_peak_ts).total_seconds() / 3600
                if curve is not None and catchment > 0:
                    start_storage = capacity.storage_at(curve, run.current_level)
                    predicted_storage = capacity.storage_at(curve, predicted_points[-1][1])
                    observed_storage = capacity.storage_at(curve, window[-1][1])
                    if start_storage is not None and predicted_storage is not None and observed_storage is not None:
                        runoff_predicted = (predicted_storage - start_storage) * 10_000 / (catchment * 1000)
                        runoff_observed = (observed_storage - start_storage) * 10_000 / (catchment * 1000)
                        runoff_error = runoff_predicted - runoff_observed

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
                "complete": complete,
                "mae_m": round(mae, 3) if mae is not None else None,
                "rmse_m": round(rmse, 3) if rmse is not None else None,
                "bias_m": round(bias, 3) if bias is not None else None,
                "nse": round(nse, 3) if nse is not None else None,
                "qualified": qualified,
                "qualified_rate": round(qualified / matched, 3) if matched else None,
                "predicted_peak_level": round(predicted_peak, 3) if predicted_peak is not None else None,
                "observed_peak_level": round(observed_peak, 3) if observed_peak is not None else None,
                "peak_error_m": round(peak_error, 3) if peak_error is not None else None,
                "peak_time_error_h": round(peak_time_error, 2) if peak_time_error is not None else None,
                "runoff_depth_predicted_mm": round(runoff_predicted, 2) if runoff_predicted is not None else None,
                "runoff_depth_observed_mm": round(runoff_observed, 2) if runoff_observed is not None else None,
                "runoff_depth_error_mm": round(runoff_error, 2) if runoff_error is not None else None,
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
    evaluated = [row for row in summaries if row["mae_m"] is not None]
    summary = None
    if evaluated:
        total_matched = sum(row["matched"] for row in evaluated)
        summary = {
            "runs": len(summaries),
            "evaluated_runs": len(evaluated),
            "completed_runs": sum(1 for row in summaries if row["complete"]),
            "matched": total_matched,
            "threshold_m": threshold_m,
            "mae_m": round(sum(row["mae_m"] * row["matched"] for row in evaluated) / total_matched, 3),
            "rmse_m": round(sum(row["rmse_m"] * row["matched"] for row in evaluated) / total_matched, 3),
            "bias_m": round(sum(row["bias_m"] * row["matched"] for row in evaluated) / total_matched, 3),
            "qualified_rate": round(sum(row["qualified"] for row in evaluated) / total_matched, 3),
            "nse": round(
                sum(row["nse"] * row["matched"] for row in evaluated if row["nse"] is not None)
                / max(1, sum(row["matched"] for row in evaluated if row["nse"] is not None)),
                3,
            ) if any(row["nse"] is not None for row in evaluated) else None,
        }
        peak_rows = [row for row in summaries if row["peak_error_m"] is not None]
        if peak_rows:
            summary["peak_samples"] = len(peak_rows)
            summary["mean_abs_peak_error_m"] = round(sum(abs(row["peak_error_m"]) for row in peak_rows) / len(peak_rows), 3)
        time_rows = [row for row in summaries if row["peak_time_error_h"] is not None]
        if time_rows:
            summary["mean_abs_peak_time_error_h"] = round(sum(abs(row["peak_time_error_h"]) for row in time_rows) / len(time_rows), 2)
        depth_rows = [row for row in summaries if row["runoff_depth_error_mm"] is not None]
        if depth_rows:
            summary["mean_abs_runoff_depth_error_mm"] = round(sum(abs(row["runoff_depth_error_mm"]) for row in depth_rows) / len(depth_rows), 2)
    return {
        "available": bool(by_hour_rows),
        "runs": summaries,
        "by_hour": by_hour_rows,
        "summary": summary,
        "threshold_m": max(0.01, min(1.0, threshold_m)),
        "reason": None if by_hour_rows else "预报刚记录，还没有到期的实测可对比",
        "note": NOTE,
    }
