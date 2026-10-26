"""测站批量导入、仪器履历与检定证书。"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import date
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..models import Site, Station, StationInstrument, User
from ..schemas import StationInstrumentCreate, StationInstrumentOut
from ..security import ensure_site_access, get_current_user, require_roles
from ..services.metrics import unit_for

router = APIRouter(prefix="/api", tags=["stations"])

CSV_FIELDS = [
    "code",
    "name",
    "telemetry_code",
    "type",
    "metric",
    "unit",
    "lon",
    "lat",
    "elevation",
    "install_date",
    "manufacturer",
    "model",
    "range_min",
    "range_max",
    "accuracy",
    "expected_interval_minutes",
]

TEMPLATE = (
    "code,name,telemetry_code,type,metric,unit,lon,lat,elevation,install_date,"
    "manufacturer,model,range_min,range_max,accuracy,expected_interval_minutes\n"
    "QS-WL-NEW,新增水位站,3120010099,water_level,water_level,m,119.95,30.25,180.0,"
    "2026-01-01,演示厂商,雷达水位计,180,189,±1cm,60\n"
)


def _site(db: Session, user: User, site_id: int) -> Site:
    site = db.get(Site, site_id)
    if site is None:
        raise HTTPException(status_code=404, detail="水库不存在")
    ensure_site_access(user, site_id)
    return site


def _float(value: str | None) -> float | None:
    if value is None or str(value).strip() == "":
        return None
    return float(str(value).strip())


def _date(value: str | None) -> date | None:
    if value is None or str(value).strip() == "":
        return None
    return date.fromisoformat(str(value).strip())


@router.get("/stations/import-template")
def import_template(user: User = Depends(get_current_user)) -> dict:
    return {"filename": "station-import-template.csv", "content": TEMPLATE, "fields": CSV_FIELDS}


@router.post("/stations/import")
async def import_stations(
    site_id: int,
    dry_run: bool = Query(default=False),
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> dict:
    _site(db, user, site_id)
    if file.content_type and not (
        file.content_type.startswith("text/")
        or "csv" in file.content_type
        or file.content_type == "application/vnd.ms-excel"
    ):
        raise HTTPException(status_code=422, detail="仅支持 CSV 文件")
    data = await file.read(5 * 1024 * 1024 + 1)
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="CSV 不能超过 5MB")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(status_code=422, detail="CSV 必须为 UTF-8 编码") from exc
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames or "code" not in reader.fieldnames or "name" not in reader.fieldnames:
        raise HTTPException(status_code=422, detail="CSV 缺少 code/name 列，请下载模板")

    existing = {
        station.code: station
        for station in db.scalars(select(Station).where(Station.site_id == site_id)).all()
    }
    seen: set[str] = set()
    created = 0
    updated = 0
    errors: list[dict] = []
    for row_number, row in enumerate(reader, start=2):
        code = str(row.get("code") or "").strip()
        name = str(row.get("name") or "").strip()
        if not code or not name:
            errors.append({"row": row_number, "message": "code 和 name 必填"})
            continue
        if code in seen:
            errors.append({"row": row_number, "message": f"文件内编码重复：{code}"})
            continue
        seen.add(code)
        try:
            metric = str(row.get("metric") or "water_level").strip() or "water_level"
            values = {
                "name": name,
                "telemetry_code": str(row.get("telemetry_code") or "").strip(),
                "type": str(row.get("type") or "water_level").strip() or "water_level",
                "metric": metric,
                "unit": str(row.get("unit") or unit_for(metric, "m")).strip() or unit_for(metric, "m"),
                "lon": _float(row.get("lon")),
                "lat": _float(row.get("lat")),
                "elevation": _float(row.get("elevation")),
                "install_date": _date(row.get("install_date")),
                "manufacturer": str(row.get("manufacturer") or "").strip(),
                "model": str(row.get("model") or "").strip(),
                "range_min": _float(row.get("range_min")),
                "range_max": _float(row.get("range_max")),
                "accuracy": str(row.get("accuracy") or "").strip(),
                "expected_interval_minutes": int(float(row.get("expected_interval_minutes") or 60)),
            }
            if values["expected_interval_minutes"] <= 0:
                raise ValueError("采样间隔必须大于 0")
            if values["range_min"] is not None and values["range_max"] is not None:
                if values["range_min"] >= values["range_max"]:
                    raise ValueError("range_min 必须小于 range_max")
        except (TypeError, ValueError) as exc:
            errors.append({"row": row_number, "message": f"字段格式错误：{exc}"})
            continue
        station = existing.get(code)
        if station is None:
            station = Station(site_id=site_id, code=code, **values)
            db.add(station)
            existing[code] = station
            created += 1
        else:
            for key, value in values.items():
                setattr(station, key, value)
            updated += 1
    if dry_run:
        db.rollback()
    else:
        db.commit()
    return {
        "dry_run": dry_run,
        "created": created,
        "updated": updated,
        "errors": errors,
        "valid_rows": created + updated,
        "message": "校验完成，未写入" if dry_run else "导入完成",
    }


@router.get("/instruments", response_model=list[StationInstrumentOut])
def list_all_instruments(
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[StationInstrumentOut]:
    ensure_site_access(user, site_id)
    rows = db.scalars(
        select(StationInstrument)
        .where(StationInstrument.site_id == site_id)
        .order_by(StationInstrument.calibration_valid_until)
    ).all()
    return [StationInstrumentOut.model_validate(row) for row in rows]


@router.get("/stations/{station_id}/instruments", response_model=list[StationInstrumentOut])
def list_station_instruments(
    station_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[StationInstrumentOut]:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    ensure_site_access(user, station.site_id)
    rows = db.scalars(
        select(StationInstrument)
        .where(StationInstrument.station_id == station_id)
        .order_by(StationInstrument.calibration_valid_until)
    ).all()
    return [StationInstrumentOut.model_validate(row) for row in rows]


@router.post("/stations/{station_id}/instruments", response_model=StationInstrumentOut, status_code=201)
def create_instrument(
    station_id: int,
    payload: StationInstrumentCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> StationInstrumentOut:
    station = db.get(Station, station_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    if payload.site_id != station.site_id:
        raise HTTPException(status_code=422, detail="测站与水库不匹配")
    ensure_site_access(user, payload.site_id)
    instrument = StationInstrument(**payload.model_dump())
    db.add(instrument)
    db.commit()
    db.refresh(instrument)
    return StationInstrumentOut.model_validate(instrument)


@router.patch("/instruments/{instrument_id}", response_model=StationInstrumentOut)
def update_instrument(
    instrument_id: int,
    payload: dict,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> StationInstrumentOut:
    instrument = db.get(StationInstrument, instrument_id)
    if instrument is None:
        raise HTTPException(status_code=404, detail="仪器不存在")
    ensure_site_access(user, instrument.site_id)
    allowed = {
        "name", "model", "serial_no", "manufacturer", "install_date",
        "last_calibrated_on", "calibration_valid_until", "certificate_no", "status", "note",
    }
    for key, value in payload.items():
        if key not in allowed:
            continue
        if key in {"install_date", "last_calibrated_on", "calibration_valid_until"} and isinstance(value, str):
            value = date.fromisoformat(value) if value else None
        setattr(instrument, key, value)
    db.commit()
    db.refresh(instrument)
    return StationInstrumentOut.model_validate(instrument)


@router.post("/instruments/{instrument_id}/certificate", response_model=StationInstrumentOut)
async def upload_certificate(
    instrument_id: int,
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
) -> StationInstrumentOut:
    instrument = db.get(StationInstrument, instrument_id)
    if instrument is None:
        raise HTTPException(status_code=404, detail="仪器不存在")
    ensure_site_access(user, instrument.site_id)
    max_bytes = max(1, settings.max_upload_mb) * 1024 * 1024
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail=f"文件不能超过 {settings.max_upload_mb}MB")
    is_pdf = data[:5] == b"%PDF-"
    is_image = False
    if not is_pdf:
        try:
            from PIL import Image

            probe = Image.open(io.BytesIO(data))
            probe.verify()
            is_image = True
        except Exception:
            is_image = False
    if not (is_pdf or is_image):
        raise HTTPException(status_code=422, detail="仅支持 PDF 或图片格式的检定证书")
    suffix = ".pdf" if is_pdf else ".jpg"
    folder = Path(settings.upload_dir) / "certificates" / str(instrument.site_id)
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{suffix}"
    (folder / filename).write_bytes(data)
    instrument.certificate_url = f"/uploads/certificates/{instrument.site_id}/{filename}"
    instrument.certificate_no = instrument.certificate_no or f"CERT-{instrument.id}"
    db.commit()
    db.refresh(instrument)
    return StationInstrumentOut.model_validate(instrument)
