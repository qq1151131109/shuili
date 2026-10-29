"""巡检记录可信度：补录判定与三项防伪提示。

约束：
1. recorded_at 由客户端回填、submitted_at 由服务端写入，相差超过 12 小时判补录；
2. 照片拍摄时间偏离、定位距点位过远、相邻点推算速度异常，只标记不拦截；
3. 读不到 EXIF（外链照片、无 EXIF）时安静降级，不误报。
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from PIL import ExifTags, Image
from sqlalchemy import delete

from app.config import platform_now, settings
from app.db import SessionLocal
from app.models import (
    InspectionPoint,
    InspectionRecord,
    InspectionRoute,
    InspectionTask,
    Site,
    User,
)
from app.services import inspection_integrity


# ---------- 服务层单测 ----------
def test_backfill_threshold():
    now = platform_now()
    is_backfill, flags = inspection_integrity.evaluate(
        recorded_at=now - timedelta(minutes=30),
        submitted_at=now,
        point_lon=None,
        point_lat=None,
        lon=None,
        lat=None,
        photo_url="",
        previous=None,
    )
    assert is_backfill is False
    assert flags == []

    is_backfill, flags = inspection_integrity.evaluate(
        recorded_at=now - timedelta(days=2),
        submitted_at=now,
        point_lon=None,
        point_lat=None,
        lon=None,
        lat=None,
        photo_url="",
        previous=None,
    )
    assert is_backfill is True
    assert any("补录" in item for item in flags)


def test_point_distance_flag():
    # 30.2475, 119.7986 与 30.3, 119.9 相距约 11 km
    _, flags = inspection_integrity.evaluate(
        recorded_at=platform_now(),
        submitted_at=platform_now(),
        point_lon=119.7986,
        point_lat=30.2475,
        lon=119.9,
        lat=30.3,
        photo_url="",
        previous=None,
    )
    assert any("定位距点位" in item for item in flags)


def test_near_point_has_no_flag():
    _, flags = inspection_integrity.evaluate(
        recorded_at=platform_now(),
        submitted_at=platform_now(),
        point_lon=119.7986,
        point_lat=30.2475,
        lon=119.7987,
        lat=30.2476,
        photo_url="",
        previous=None,
    )
    assert flags == []


def test_speed_flag_between_records():
    now = platform_now()
    # 一分钟移动 11 km ≈ 660 km/h
    _, flags = inspection_integrity.evaluate(
        recorded_at=now,
        submitted_at=now,
        point_lon=119.7986,
        point_lat=30.2475,
        lon=119.9,
        lat=30.3,
        photo_url="",
        previous=(119.7986, 30.2475, now - timedelta(minutes=1)),
    )
    assert any("推算速度" in item for item in flags)


def test_photo_exif_deviation_and_graceful_degrade(tmp_path):
    upload_root = Path(settings.upload_dir)
    folder = upload_root / "inspections" / "test"
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.jpg"
    target = folder / filename
    image = Image.new("RGB", (8, 8), "white")
    exif = image.getexif()
    exif[ExifTags.Base.DateTimeOriginal] = "2026-10-20 08:00:00"
    image.save(target, "JPEG", exif=exif)
    url = f"/uploads/inspections/test/{filename}"

    taken = inspection_integrity.photo_taken_at(url)
    assert taken == datetime(2026, 10, 20, 8, 0, 0)

    _, flags = inspection_integrity.evaluate(
        recorded_at=datetime(2026, 10, 22, 20, 0, 0),
        submitted_at=datetime(2026, 10, 22, 20, 0, 0),
        point_lon=None,
        point_lat=None,
        lon=None,
        lat=None,
        photo_url=url,
        previous=None,
    )
    assert any("照片拍摄时间" in item for item in flags)

    # 外链照片与不存在的文件都不报错、不误报
    assert inspection_integrity.photo_taken_at("https://example.com/a.jpg") is None
    assert inspection_integrity.photo_taken_at("/uploads/inspections/test/missing.jpg") is None


# ---------- 接口层 ----------
@pytest.fixture()
def inspection_site():
    with SessionLocal() as db:
        site = Site(code="INTEG-TEST", name="巡检可信度测试水库", region="测试")
        db.add(site)
        db.commit()
        db.refresh(site)
        point = InspectionPoint(
            site_id=site.id,
            code="INTEG-P1",
            name="坝顶测点",
            lon=119.7986,
            lat=30.2475,
            qr_token=f"qr-{uuid.uuid4().hex}",
        )
        point2 = InspectionPoint(
            site_id=site.id,
            code="INTEG-P2",
            name="坝脚测点",
            lon=119.7980,
            lat=30.2470,
            qr_token=f"qr-{uuid.uuid4().hex}",
        )
        db.add_all([point, point2])
        db.commit()
        db.refresh(point)
        db.refresh(point2)
        route = InspectionRoute(
            site_id=site.id, name="可信度测试路线", point_ids=[point.id, point2.id]
        )
        db.add(route)
        db.commit()
        db.refresh(route)
        task = InspectionTask(
            site_id=site.id,
            route_id=route.id,
            type="daily",
            assignee="inspector",
            status="pending",
            due_at=platform_now() + timedelta(hours=6),
        )
        db.add(task)
        db.commit()
        site_id, point_id, task_id, route_id = site.id, point.id, task.id, route.id
        point2_id = point2.id
        users = db.query(User).filter(User.role.in_(["inspector", "viewer"])).all()
        saved = {user.username: list(user.site_ids or []) for user in users}
        for user in users:
            user.site_ids = sorted({*(user.site_ids or []), site.id})
        db.commit()
    try:
        yield {
            "site_id": site_id,
            "point_id": point_id,
            "point2_id": point2_id,
            "task_id": task_id,
        }
    finally:
        with SessionLocal() as db:
            db.execute(delete(InspectionRecord).where(InspectionRecord.task_id == task_id))
            db.execute(delete(InspectionTask).where(InspectionTask.id == task_id))
            db.execute(delete(InspectionRoute).where(InspectionRoute.id == route_id))
            db.execute(delete(InspectionPoint).where(InspectionPoint.site_id == site_id))
            db.execute(delete(Site).where(Site.id == site_id))
            for user in db.query(User).filter(User.role.in_(["inspector", "viewer"])).all():
                if user.username in saved:
                    user.site_ids = saved[user.username]
            db.commit()


def _post(client, headers, task_id: int, **overrides) -> dict:
    body = {
        "point_id": overrides.pop("point_id"),
        "status": "normal",
        "note": "验收",
        "lon": 119.7986,
        "lat": 30.2475,
        "recorded_at": platform_now().isoformat(),
    }
    body.update(overrides)
    res = client.post(f"/api/inspection/tasks/{task_id}/records", headers=headers, json=body)
    assert res.status_code == 201, res.text
    return res.json()


def test_realtime_record_has_no_flags(client, inspector_headers, inspection_site):
    body = _post(
        client,
        inspector_headers,
        inspection_site["task_id"],
        point_id=inspection_site["point_id"],
    )
    assert body["is_backfill"] is False
    assert body["flags"] == []
    assert body["submitted_at"]
    assert body["submitted_at"] != body["recorded_at"]


def test_backfill_record_is_flagged(client, inspector_headers, inspection_site):
    body = _post(
        client,
        inspector_headers,
        inspection_site["task_id"],
        point_id=inspection_site["point_id"],
        recorded_at=(platform_now() - timedelta(days=3)).isoformat(),
    )
    assert body["is_backfill"] is True
    assert any("补录" in item for item in body["flags"])


def test_far_location_is_flagged_but_not_blocked(client, inspector_headers, inspection_site):
    body = _post(
        client,
        inspector_headers,
        inspection_site["task_id"],
        point_id=inspection_site["point_id"],
        lon=119.9,
        lat=30.3,
    )
    assert any("定位距点位" in item for item in body["flags"])


def test_speed_between_points_in_same_task(client, inspector_headers, inspection_site):
    # 同一任务第一次记录在 1 号点位附近
    _post(client, inspector_headers, inspection_site["task_id"], point_id=inspection_site["point_id"])
    # 一分钟内在 2 号点位记一条，位置与 1 号记录相距 11 km
    second = _post(
        client,
        inspector_headers,
        inspection_site["task_id"],
        point_id=inspection_site["point2_id"],
        lon=119.9,
        lat=30.3,
        recorded_at=(platform_now() + timedelta(seconds=1)).isoformat(),
    )
    assert any("推算速度" in item for item in second["flags"])


def test_viewer_cannot_submit(client, viewer_headers, inspection_site):
    res = client.post(
        f"/api/inspection/tasks/{inspection_site['task_id']}/records",
        headers=viewer_headers,
        json={"point_id": inspection_site["point_id"], "status": "normal"},
    )
    assert res.status_code == 403
