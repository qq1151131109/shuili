"""视频水尺：通道台账、水尺标定、识别记录、人工复核与异常诊断。

识别由独立的 gauge 服务完成（默认 127.0.0.1:8765），平台只做同源代理、
留痕和业务判断。识别服务未启动时返回 503，不返回伪造读数。
"""

from __future__ import annotations

import base64
import io
from datetime import timedelta
from pathlib import Path
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import platform_now, settings
from ..db import get_db
from ..models import AuditLog, GaugeCalibration, GaugeReading, Measurement, Station, User, VideoChannel
from ..schemas import (
    GaugeCalibrationCreate,
    GaugeCalibrationOut,
    GaugeCalibrationUpdate,
    GaugeDiagnosticOut,
    GaugePointDetailOut,
    GaugePointOut,
    GaugeReadingOut,
    GaugeRecognizeIn,
    GaugeReviewIn,
    VideoChannelCreate,
    VideoChannelOut,
    VideoChannelUpdate,
)
from ..security import ensure_site_access, get_current_user, require_roles
from ..services import alarm_engine

router = APIRouter(prefix="/api/video-gauge", tags=["video-gauge"])

GAUGE_TYPES = {"decimal_e", "short", "long", "segmented", "concrete", "oblique", "block", "virtual"}
CALIBRATION_STATUSES = {"sample", "uncalibrated", "configured", "validated"}
CHANNEL_SOURCES = {"gb28181", "onvif", "rtsp", "sample", "not_configured"}
CHANNEL_STATUSES = {"not_configured", "online", "offline", "frozen"}
REVIEW_DECISIONS = {"confirmed": "confirmed", "corrected": "corrected", "rejected": "rejected"}
SAMPLE_IDS = {"camera", "pillars"}
SAMPLE_STATIONS = {"camera": "QS-WL-UP", "pillars": "QS-WL-DOWN"}


def _station_or_404(db: Session, site_id: int, station_id: int) -> Station:
    station = db.get(Station, station_id)
    if station is None or station.site_id != site_id:
        raise HTTPException(status_code=404, detail="测站不存在或不属于该水库")
    return station


def _calibration_for(db: Session, site_id: int, station_id: int) -> GaugeCalibration | None:
    return db.scalars(
        select(GaugeCalibration)
        .where(GaugeCalibration.site_id == site_id, GaugeCalibration.station_id == station_id)
        .order_by(GaugeCalibration.id.desc())
    ).first()


def _comparable(calibration: GaugeCalibration | None) -> bool:
    """只有现场比测通过才允许与雷达/人工水位同基准比较。

    configured 只代表基值与修正值已填，水尺零点并没有经过现场比测校验；
    这时换算出的水位只能作参考，不能当同基准值参与偏差统计。
    """
    return bool(calibration and calibration.base_value_m is not None and calibration.status == "validated")


def _latest_reading(db: Session, station_id: int) -> GaugeReading | None:
    return db.scalars(
        select(GaugeReading)
        .where(GaugeReading.station_id == station_id)
        .order_by(GaugeReading.captured_at.desc(), GaugeReading.id.desc())
        .limit(1)
    ).first()


def _converted_level(reading: GaugeReading, calibration: GaugeCalibration | None) -> float | None:
    """尺面读数 → 水位：基值 + 修正值；未标定时不换算。"""
    if calibration is None or calibration.base_value_m is None:
        return None
    if calibration.status not in {"configured", "validated"}:
        return None
    raw = reading.review_value_m if reading.review_status == "corrected" and reading.review_value_m is not None else reading.level_m
    if raw is None:
        return None
    return round(float(raw) + float(calibration.base_value_m) + float(calibration.correction_m or 0), 3)


def _sync_reading(db: Session, reading: GaugeReading, calibration: GaugeCalibration | None, station: Station) -> Measurement | None:
    """把复核确认的视频读数写入监测主链；无基值或复核无效时不写。

    视频水位由人工复核驱动，重复复核会更新同一条派生观测；原始识别与复核记录
    仍保留在 gauge_readings，监测表只保存换算后的水位。
    """
    if reading.review_status == "rejected":
        if reading.measurement_id:
            measurement = db.get(Measurement, reading.measurement_id)
            if measurement is not None:
                measurement.quality = "bad"
                measurement.quality_note = "人工复核判定无效"
                measurement.quality_updated_by = reading.reviewed_by
                measurement.quality_updated_at = platform_now()
        return None
    if reading.review_status not in {"confirmed", "corrected"}:
        return None
    value = _converted_level(reading, calibration)
    if value is None:
        if reading.measurement_id:
            measurement = db.get(Measurement, reading.measurement_id)
            if measurement is not None:
                measurement.quality = "bad"
                measurement.quality_note = "视频读数缺少有效标定，暂停入监测主链"
                measurement.quality_updated_by = reading.reviewed_by
                measurement.quality_updated_at = platform_now()
        return None
    validated = calibration is not None and calibration.status == "validated"
    quality = "ok" if validated and reading.source in {"algorithm", "ingested"} else "suspect"
    if reading.source in {"sample", "simulated"}:
        note = "离线样例/模拟演示识别，不是现场水位"
    elif not validated:
        note = "视频水位：标定已完成但未做现场比测"
    else:
        note = ""
    metric = station.metric if station.metric in {"water_level", "water_level_up", "water_level_down"} else "water_level"
    raw = {
        "reading_id": reading.id,
        "source": reading.source,
        "image_path": reading.image_path,
        "review_status": reading.review_status,
        "reviewed_by": reading.reviewed_by,
        "calibration_id": calibration.id if calibration else None,
    }
    measurement = db.get(Measurement, reading.measurement_id) if reading.measurement_id else None
    if measurement is None:
        existing = db.scalars(
            select(Measurement).where(
                Measurement.station_id == reading.station_id,
                Measurement.metric == metric,
                Measurement.ts == reading.captured_at,
            )
        ).first()
        if existing is not None and existing.source != "video":
            # 同一时刻已有遥测观测时不覆盖，保留原始数据优先
            return None
        measurement = existing
    if measurement is None:
        measurement = Measurement(
            site_id=reading.site_id,
            station_id=reading.station_id,
            metric=metric,
            ts=reading.captured_at,
            value=value,
            quality=quality,
            quality_note=note[:255],
            source="video",
            raw=raw,
        )
        db.add(measurement)
        db.flush()
        reading.measurement_id = measurement.id
    else:
        measurement.value = value
        measurement.quality = quality
        measurement.quality_note = note[:255]
        measurement.source = "video"
        measurement.raw = raw
        reading.measurement_id = measurement.id
    return measurement


def _sync_station_readings(db: Session, station_id: int) -> None:
    station = db.get(Station, station_id)
    if station is None:
        return
    rows = db.scalars(
        select(GaugeReading)
        .where(
            GaugeReading.station_id == station_id,
            GaugeReading.review_status.in_(("confirmed", "corrected")),
        )
        .order_by(GaugeReading.captured_at)
    ).all()
    for reading in rows:
        calibration = db.get(GaugeCalibration, reading.calibration_id) if reading.calibration_id else None
        _sync_reading(db, reading, calibration, station)


def _point(db: Session, calibration: GaugeCalibration) -> GaugePointOut:
    station = db.get(Station, calibration.station_id)
    channel = db.get(VideoChannel, calibration.channel_id)
    if station is None:
        raise HTTPException(status_code=404, detail="测站不存在")
    since = platform_now() - timedelta(hours=24)
    rows = db.scalars(
        select(GaugeReading).where(
            GaugeReading.station_id == station.id, GaugeReading.captured_at >= since
        )
    ).all()
    pending = db.scalar(
        select(func.count(GaugeReading.id)).where(
            GaugeReading.station_id == station.id, GaugeReading.review_status == "pending"
        )
    ) or 0
    latest = _latest_reading(db, station.id)
    return GaugePointOut(
        station_id=station.id,
        station_name=station.name,
        station_code=station.code,
        channel_id=channel.id if channel else None,
        channel_name=channel.name if channel else "",
        channel_status=channel.status if channel else "not_configured",
        source_type=channel.source_type if channel else "not_configured",
        calibration_id=calibration.id,
        calibration_status=calibration.status,
        gauge_type=calibration.gauge_type,
        base_value_m=calibration.base_value_m,
        comparable=_comparable(calibration),
        latest=GaugeReadingOut.model_validate(latest) if latest else None,
        readings_24h=len(rows),
        failed_24h=sum(1 for row in rows if row.status != "estimated"),
        pending_reviews=int(pending),
    )


@router.get("/channels", response_model=list[VideoChannelOut])
def list_channels(site_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_site_access(user, site_id)
    return db.scalars(
        select(VideoChannel).where(VideoChannel.site_id == site_id).order_by(VideoChannel.code)
    ).all()


@router.get("/platform")
def video_platform_status(user: User = Depends(get_current_user)):
    """视频平台接入状态；只报告配置是否齐全，不发起网络请求、不返回播放地址。"""
    configured = bool(
        settings.gb28181_wvp_url
        and settings.gb28181_wvp_username
        and settings.gb28181_wvp_password
    )
    return {
        "provider": "wvp",
        "configured": configured,
        "live": False,
        "ptz": False,
        "note": (
            "已配置 WVP 连接参数，但本版本尚未接入实时播放器与云台控制。"
            if configured
            else "未配置 WVP/ZLMediaKit：只登记通道与离线预览，不返回伪造播放地址。"
        ),
    }


@router.post("/channels", response_model=VideoChannelOut, status_code=201)
def create_channel(
    payload: VideoChannelCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, payload.site_id)
    if payload.source_type not in CHANNEL_SOURCES:
        raise HTTPException(status_code=422, detail="视频来源类型不合法")
    if payload.status not in CHANNEL_STATUSES:
        raise HTTPException(status_code=422, detail="视频通道状态不合法")
    if payload.station_id is not None:
        _station_or_404(db, payload.site_id, payload.station_id)
    channel = VideoChannel(**payload.model_dump())
    db.add(channel)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail="该水库下视频通道编号已存在") from exc
    db.refresh(channel)
    return channel


@router.patch("/channels/{channel_id}", response_model=VideoChannelOut)
def update_channel(
    channel_id: int,
    payload: VideoChannelUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    channel = db.get(VideoChannel, channel_id)
    if channel is None:
        raise HTTPException(status_code=404, detail="视频通道不存在")
    ensure_site_access(user, channel.site_id)
    data = payload.model_dump(exclude_unset=True)
    if "source_type" in data and data["source_type"] not in CHANNEL_SOURCES:
        raise HTTPException(status_code=422, detail="视频来源类型不合法")
    if "status" in data and data["status"] not in CHANNEL_STATUSES:
        raise HTTPException(status_code=422, detail="视频通道状态不合法")
    if data.get("station_id") is not None:
        _station_or_404(db, channel.site_id, data["station_id"])
    for key, value in data.items():
        setattr(channel, key, value)
    db.commit()
    db.refresh(channel)
    return channel


@router.get("/points", response_model=list[GaugePointOut])
def list_points(site_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_site_access(user, site_id)
    calibrations = db.scalars(
        select(GaugeCalibration).where(GaugeCalibration.site_id == site_id).order_by(GaugeCalibration.id)
    ).all()
    latest_by_station: dict[int, GaugeCalibration] = {}
    for calibration in calibrations:
        latest_by_station[calibration.station_id] = calibration
    return [_point(db, calibration) for calibration in latest_by_station.values()]


@router.get("/points/{station_id}", response_model=GaugePointDetailOut)
def point_detail(
    station_id: int,
    site_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, site_id)
    station = _station_or_404(db, site_id, station_id)
    calibrations = db.scalars(
        select(GaugeCalibration)
        .where(GaugeCalibration.site_id == site_id, GaugeCalibration.station_id == station_id)
        .order_by(GaugeCalibration.id)
    ).all()
    if not calibrations:
        raise HTTPException(status_code=404, detail="该测站尚未配置视频水尺标定")
    calibration = calibrations[-1]
    channel = db.get(VideoChannel, calibration.channel_id)
    readings = db.scalars(
        select(GaugeReading)
        .where(GaugeReading.station_id == station_id)
        .order_by(GaugeReading.captured_at.desc(), GaugeReading.id.desc())
        .limit(50)
    ).all()
    compare = None
    latest = _latest_reading(db, station_id)
    if latest is not None:
        window_start = latest.captured_at - timedelta(minutes=10)
        window_end = latest.captured_at + timedelta(minutes=10)
        measurement = db.scalars(
            select(Measurement)
            .where(
                Measurement.station_id == station_id,
                Measurement.metric == station.metric,
                Measurement.source != "video",
                Measurement.ts >= window_start,
                Measurement.ts <= window_end,
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        time_aligned = measurement is not None
        if measurement is None:
            measurement = db.scalars(
                select(Measurement)
                .where(
                    Measurement.station_id == station_id,
                    Measurement.metric == station.metric,
                    Measurement.source != "video",
                )
                .order_by(Measurement.ts.desc())
                .limit(1)
            ).first()
        if measurement is not None:
            converted = None
            if _comparable(calibration) and latest.level_m is not None:
                converted = round(latest.level_m + (calibration.base_value_m or 0) + calibration.correction_m, 3)
            deviation = round(converted - measurement.value, 3) if time_aligned and converted is not None else None
            if converted is None:
                note = "视频读数为尺面读数；填写水位基值与修正值并完成现场比测后才与雷达/人工水位同基准比较。"
                if not time_aligned:
                    note += " 另外，视频记录与最近一次观测不在同一时段，需同刻抓拍后再比较。"
            elif not time_aligned:
                note = "视频记录与最近一次雷达/人工观测不在同一时段（相差超过 10 分钟），不能直接比测；需同刻抓拍后再比较。"
            else:
                note = "已按标定基值与修正值换算，并与同时段观测比较；相差超过 0.2 m 时应复核水线与标定。"
            compare = {
                "reference_value": measurement.value,
                "reference_unit": station.unit or "",
                "reference_ts": measurement.ts.isoformat(),
                "video_value": latest.level_m,
                "video_converted": converted,
                "comparable": converted is not None and time_aligned,
                "time_aligned": time_aligned,
                "deviation": deviation,
                "note": note,
            }
    return GaugePointDetailOut(
        point=_point(db, calibration),
        channel=VideoChannelOut.model_validate(channel) if channel else None,
        calibration=GaugeCalibrationOut.model_validate(calibration),
        calibrations=[GaugeCalibrationOut.model_validate(item) for item in calibrations],
        readings=[GaugeReadingOut.model_validate(row) for row in readings],
        compare=compare,
        diagnostics=_diagnostics_for(db, site_id, station_id),
    )


@router.post("/calibrations", response_model=GaugeCalibrationOut, status_code=201)
def create_calibration(
    payload: GaugeCalibrationCreate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, payload.site_id)
    _station_or_404(db, payload.site_id, payload.station_id)
    channel = db.get(VideoChannel, payload.channel_id)
    if channel is None or channel.site_id != payload.site_id:
        raise HTTPException(status_code=422, detail="视频通道不存在或不属于该水库")
    if payload.gauge_type not in GAUGE_TYPES:
        raise HTTPException(status_code=422, detail="水尺类型不合法")
    if payload.status not in CALIBRATION_STATUSES:
        raise HTTPException(status_code=422, detail="标定状态不合法")
    if payload.status in {"configured", "validated"} and payload.base_value_m is None:
        raise HTTPException(status_code=422, detail="启用比测前必须填写水位基值（水尺 0 米处的高程）")
    calibration = GaugeCalibration(
        **payload.model_dump(),
        calibrated_at=platform_now() if payload.status in {"configured", "validated"} else None,
        calibrated_by=(user.full_name or user.username) if payload.status in {"configured", "validated"} else "",
        updated_at=platform_now(),
    )
    db.add(calibration)
    db.commit()
    db.refresh(calibration)
    return calibration


@router.get("/calibrations", response_model=list[GaugeCalibrationOut])
def list_calibrations(site_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_site_access(user, site_id)
    return db.scalars(
        select(GaugeCalibration).where(GaugeCalibration.site_id == site_id).order_by(GaugeCalibration.id)
    ).all()


@router.put("/calibrations/{calibration_id}", response_model=GaugeCalibrationOut)
def update_calibration(
    calibration_id: int,
    payload: GaugeCalibrationUpdate,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    calibration = db.get(GaugeCalibration, calibration_id)
    if calibration is None:
        raise HTTPException(status_code=404, detail="水尺标定不存在")
    ensure_site_access(user, calibration.site_id)
    data = payload.model_dump(exclude_unset=True)
    if "gauge_type" in data and data["gauge_type"] not in GAUGE_TYPES:
        raise HTTPException(status_code=422, detail="水尺类型不合法")
    if "status" in data and data["status"] not in CALIBRATION_STATUSES:
        raise HTTPException(status_code=422, detail="标定状态不合法")
    for key, value in data.items():
        setattr(calibration, key, value)
    if calibration.status in {"configured", "validated"} and calibration.base_value_m is None:
        raise HTTPException(status_code=422, detail="启用比测前必须填写水位基值（水尺 0 米处的高程）")
    if calibration.status in {"configured", "validated"}:
        calibration.calibrated_at = platform_now()
        calibration.calibrated_by = user.full_name or user.username
    calibration.updated_at = platform_now()
    db.flush()
    _sync_station_readings(db, calibration.station_id)
    station = db.get(Station, calibration.station_id)
    if station is not None:
        latest_video = db.scalars(
            select(Measurement)
            .where(
                Measurement.station_id == station.id,
                Measurement.metric == "water_level",
                Measurement.source == "video",
                Measurement.quality == "ok",
            )
            .order_by(Measurement.ts.desc())
            .limit(1)
        ).first()
        if latest_video is not None:
            alarm_engine.evaluate_readings(
                db, station, [(latest_video.metric, latest_video.value, latest_video.ts)]
            )
    db.commit()
    db.refresh(calibration)
    return calibration


def _gauge_request(path: str, data: dict, files: dict | None = None) -> dict:
    base = settings.gauge_service_url.strip().rstrip("/")
    if not base:
        raise HTTPException(status_code=503, detail="识别服务未配置：请设置 GAUGE_SERVICE_URL 并启动 gauge 服务")
    try:
        # 本地识别服务不走系统代理：否则 HTTP_PROXY 会把 127.0.0.1 请求转给代理。
        with httpx.Client(trust_env=False, timeout=settings.gauge_service_timeout_seconds) as client:
            response = client.post(f"{base}{path}", data=data, files=files)
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=503,
            detail="识别服务未启动或不可达：请先在平台外启动 gauge 服务（make gauge），平台不会伪造读数",
        ) from exc
    if response.status_code >= 400:
        message = ""
        try:
            body = response.json()
            message = body.get("detail") or ""
        except ValueError:
            message = response.text[:200]
        raise HTTPException(status_code=502, detail=f"识别服务返回错误：{message or response.status_code}")
    try:
        return response.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="识别服务返回的不是有效 JSON") from exc


def _save_data_uri(data_uri: str, site_id: int) -> str:
    try:
        header, encoded = data_uri.split(",", 1)
        if "base64" not in header:
            raise ValueError
        raw = base64.b64decode(encoded)
    except (ValueError, IndexError) as exc:
        raise HTTPException(status_code=502, detail="识别服务未返回有效标注图") from exc
    folder = Path(settings.upload_dir) / "video-gauge" / str(site_id)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{uuid4().hex}.jpg"
    (folder / name).write_bytes(raw)
    return f"/uploads/video-gauge/{site_id}/{name}"


def _save_upload(data: bytes, site_id: int) -> str:
    try:
        with Image.open(io.BytesIO(data)) as image:
            image.load()
            if image.width * image.height > 30_000_000:
                raise HTTPException(status_code=413, detail="图片不能超过 3000 万像素")
            normalized = image.convert("RGB")
            normalized.thumbnail((2048, 2048))
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(status_code=422, detail="无法解码图片，请上传有效的 JPG、PNG 或 WebP") from exc
    folder = Path(settings.upload_dir) / "video-gauge" / str(site_id)
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{uuid4().hex}.jpg"
    normalized.save(folder / name, "JPEG", quality=88, optimize=True)
    return f"/uploads/video-gauge/{site_id}/{name}"


def _store_reading(
    db: Session,
    site_id: int,
    station_id: int,
    channel_id: int | None,
    calibration_id: int | None,
    payload: dict,
    *,
    image_path: str,
    annotated_path: str,
    source: str,
) -> GaugeReading:
    level = payload.get("level_m")
    reading = GaugeReading(
        site_id=site_id,
        station_id=station_id,
        channel_id=channel_id,
        calibration_id=calibration_id,
        captured_at=platform_now(),
        level_m=float(level) if isinstance(level, (int, float)) else None,
        status=str(payload.get("status") or "unreadable"),
        source=source,
        method=str(payload.get("method") or "")[:128],
        elapsed_ms=int(round(float(payload.get("elapsed_s") or 0) * 1000)) or None,
        anchors_count=len(payload.get("anchors") or []),
        residual_m=payload.get("scale_fit_error_m"),
        waterline_y=(payload.get("waterline") or {}).get("y"),
        reason=str(payload.get("reason") or ""),
        image_path=image_path,
        annotated_path=annotated_path,
        review_status="pending" if payload.get("status") == "estimated" else "not_required",
    )
    db.add(reading)
    db.commit()
    db.refresh(reading)
    return reading


@router.post("/recognize/sample", response_model=GaugeReadingOut, status_code=201)
def recognize_sample(
    payload: GaugeRecognizeIn,
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, payload.site_id)
    station = _station_or_404(db, payload.site_id, payload.station_id)
    calibration = _calibration_for(db, payload.site_id, payload.station_id)
    if calibration is None:
        raise HTTPException(status_code=422, detail="该测站尚未配置视频水尺标定")
    if payload.sample_id not in SAMPLE_IDS:
        raise HTTPException(status_code=422, detail="样图编号不合法")
    expected_station = SAMPLE_STATIONS.get(payload.sample_id)
    if expected_station and station.code != expected_station:
        raise HTTPException(
            status_code=422,
            detail=f"该样图属于 {expected_station}，不能写入当前点位；请上传当前点位现场照片",
        )
    if not 0 <= payload.threshold <= 100:
        raise HTTPException(status_code=422, detail="阈值必须是 0～100 之间的数值")
    result = _gauge_request(f"/api/analyze-sample/{payload.sample_id}", {"threshold": payload.threshold})
    annotated = _save_data_uri(result.get("annotated_image", ""), payload.site_id)
    return _store_reading(
        db,
        payload.site_id,
        payload.station_id,
        calibration.channel_id,
        calibration.id,
        result,
        image_path=f"/video-gauge/{payload.sample_id}-original.jpg",
        annotated_path=annotated,
        source="sample",
    )


@router.post("/recognize/upload", response_model=GaugeReadingOut, status_code=201)
def recognize_upload(
    site_id: int = Form(...),
    station_id: int = Form(...),
    threshold: float = Form(0.5),
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "manager", "inspector")),
    db: Session = Depends(get_db),
):
    ensure_site_access(user, site_id)
    _station_or_404(db, site_id, station_id)
    calibration = _calibration_for(db, site_id, station_id)
    if calibration is None:
        raise HTTPException(status_code=422, detail="该测站尚未配置视频水尺标定")
    if not 0 <= threshold <= 100:
        raise HTTPException(status_code=422, detail="阈值必须是 0～100 之间的数字")
    # 同步路由走线程池：识别服务外呼最长 60s，不能阻塞事件循环。
    data = file.file.read()
    file.file.close()
    if not data:
        raise HTTPException(status_code=422, detail="上传文件为空")
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="图片不能超过 20 MB")
    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(status_code=422, detail="只支持 JPG、PNG 或 WebP 图片")
    result = _gauge_request(
        "/api/analyze",
        {"threshold": threshold},
        files={"file": (file.filename or "upload.jpg", data, file.content_type or "image/jpeg")},
    )
    original = _save_upload(data, site_id)
    annotated = _save_data_uri(result.get("annotated_image", ""), site_id)
    return _store_reading(
        db,
        site_id,
        station_id,
        calibration.channel_id,
        calibration.id,
        result,
        image_path=original,
        annotated_path=annotated,
        source="algorithm",
    )


@router.post("/readings/{reading_id}/review", response_model=GaugeReadingOut)
def review_reading(
    reading_id: int,
    payload: GaugeReviewIn,
    user: User = Depends(require_roles("admin", "manager")),
    db: Session = Depends(get_db),
):
    reading = db.get(GaugeReading, reading_id)
    if reading is None:
        raise HTTPException(status_code=404, detail="识别记录不存在")
    ensure_site_access(user, reading.site_id)
    decision = REVIEW_DECISIONS.get(payload.decision)
    if decision is None:
        raise HTTPException(status_code=422, detail="复核结论不合法")
    if decision == "corrected" and payload.value_m is None:
        raise HTTPException(status_code=422, detail="修正读数时必须填写人工读数")
    now = platform_now()
    reviewer = user.full_name or user.username
    reading.review_status = decision
    reading.review_value_m = payload.value_m
    reading.review_note = payload.note
    reading.reviewed_by = reviewer
    reading.reviewed_at = now
    db.add(
        AuditLog(
            username=reviewer,
            action="review",
            method="POST",
            path=f"/api/video-gauge/readings/{reading.id}/review",
            status_code=200,
            object_type="gauge_reading",
            object_id=str(reading.id),
            detail={
                "decision": decision,
                "value_m": payload.value_m if decision == "corrected" else None,
                "note": payload.note,
            },
            created_at=now,
        )
    )
    station = db.get(Station, reading.station_id)
    calibration = db.get(GaugeCalibration, reading.calibration_id) if reading.calibration_id else None
    if station is not None:
        measurement = _sync_reading(db, reading, calibration, station)
        if measurement is not None and measurement.quality == "ok":
            alarm_engine.evaluate_readings(
                db, station, [(measurement.metric, measurement.value, measurement.ts)]
            )
    db.commit()
    db.refresh(reading)
    return reading


@router.get("/readings/{reading_id}/reviews")
def list_reading_reviews(
    reading_id: int,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """复核历史：从审计表读取业务留痕，不覆盖上一次结论。"""
    reading = db.get(GaugeReading, reading_id)
    if reading is None:
        raise HTTPException(status_code=404, detail="识别记录不存在")
    ensure_site_access(user, reading.site_id)
    rows = db.scalars(
        select(AuditLog)
        .where(
            AuditLog.action == "review",
            AuditLog.object_type == "gauge_reading",
            AuditLog.object_id == str(reading_id),
        )
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
    ).all()
    return [
        {
            "reviewer": row.username,
            "reviewed_at": row.created_at.isoformat() if row.created_at else None,
            "decision": (row.detail or {}).get("decision", ""),
            "value_m": (row.detail or {}).get("value_m"),
            "note": (row.detail or {}).get("note", ""),
        }
        for row in rows
    ]


def _diagnostics_for(db: Session, site_id: int, station_id: int | None = None) -> list[GaugeDiagnosticOut]:
    diagnostics: list[GaugeDiagnosticOut] = []
    calibrations = db.scalars(
        select(GaugeCalibration).where(GaugeCalibration.site_id == site_id)
    ).all()
    for calibration in calibrations:
        if station_id is not None and calibration.station_id != station_id:
            continue
        station = db.get(Station, calibration.station_id)
        channel = db.get(VideoChannel, calibration.channel_id)
        name = station.name if station else f"测站 {calibration.station_id}"
        if channel is None:
            diagnostics.append(GaugeDiagnosticOut(level="error", code="channel_missing", title=f"{name}：视频通道缺失", detail="标定关联的视频通道不存在，请重新登记通道。", station_id=calibration.station_id))
        elif channel.status != "online":
            diagnostics.append(
                GaugeDiagnosticOut(
                    level="warn",
                    code=f"channel_{channel.status}",
                    title=f"{name}：视频通道{ '未接入' if channel.status == 'not_configured' else '离线' }",
                    detail=channel.note or "尚未接入 GB28181/WVP 实时视频，页面只展示已留存的识别记录。",
                    station_id=calibration.station_id,
                )
            )
        if calibration.status in {"sample", "uncalibrated"}:
            diagnostics.append(
                GaugeDiagnosticOut(level="warn", code="calibration_pending", title=f"{name}：水尺标定未完成", detail="尚未填写水位基值与修正值，视频读数不与雷达/人工水位直接比较；需现场标定并比测。", station_id=calibration.station_id)
            )
        elif calibration.status == "configured":
            diagnostics.append(
                GaugeDiagnosticOut(level="warn", code="calibration_not_validated", title=f"{name}：已填基值但未现场比测", detail="换算出的水位只作参考，不与雷达/人工水位同基准比较；现场比测通过后才会参与偏差统计。", station_id=calibration.station_id)
            )
        since = platform_now() - timedelta(hours=24)
        rows = db.scalars(
            select(GaugeReading)
            .where(GaugeReading.station_id == calibration.station_id, GaugeReading.captured_at >= since)
            .order_by(GaugeReading.captured_at.desc())
        ).all()
        latest = rows[0] if rows else None
        if latest is None:
            diagnostics.append(GaugeDiagnosticOut(level="info", code="no_reading", title=f"{name}：最近 24 小时没有识别记录", detail="可在页面用样图或上传图片运行一次识别，或等待接入实时视频后自动抓拍。", station_id=calibration.station_id))
        elif latest.status != "estimated":
            diagnostics.append(
                GaugeDiagnosticOut(level="error", code="reading_unreadable", title=f"{name}：最近一次识别未出数", detail=latest.reason or "算法未能给出读数。", station_id=calibration.station_id, reading_id=latest.id)
            )
        elif latest.review_status == "pending":
            diagnostics.append(
                GaugeDiagnosticOut(level="info", code="review_pending", title=f"{name}：有读数待人工复核", detail=f"识别记录 #{latest.id} 仍待复核；复核后可作为现场比测证据。", station_id=calibration.station_id, reading_id=latest.id)
            )
        estimated = [row for row in rows if row.status == "estimated" and row.level_m is not None]
        if len(estimated) >= 2:
            previous = estimated[1]
            if abs((estimated[0].level_m or 0) - (previous.level_m or 0)) >= 0.3:
                diagnostics.append(
                    GaugeDiagnosticOut(level="warn", code="reading_jump", title=f"{name}：相邻两次读数跳变", detail=f"{previous.level_m:.3f} m → {estimated[0].level_m:.3f} m，超过 0.3 m；建议核对水线与画面质量。", station_id=calibration.station_id, reading_id=estimated[0].id)
                )
    return diagnostics


@router.get("/diagnostics", response_model=list[GaugeDiagnosticOut])
def list_diagnostics(site_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ensure_site_access(user, site_id)
    return _diagnostics_for(db, site_id)
