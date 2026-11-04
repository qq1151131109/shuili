from __future__ import annotations

import io
import zipfile

import httpx
from sqlalchemy import select

from app.config import platform_now
from app.db import SessionLocal
from app.models import Measurement, Station


def _site_id(client, headers):
    return client.get("/api/sites", headers=headers).json()[0]["id"]


def test_station_csv_import_dry_run_create_update_and_errors(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    csv_content = (
        "code,name,telemetry_code,type,metric,unit,lon,lat,elevation,install_date,"
        "manufacturer,model,range_min,range_max,accuracy,expected_interval_minutes\n"
        "QS-IMP-01,导入水位站,3120010100,water_level,water_level,m,119.96,30.26,181.0,"
        "2026-01-01,导入厂商,RD-100,180,190,±1cm,30\n"
    )
    dry = client.post(
        f"/api/stations/import?site_id={site_id}&dry_run=true",
        files={"file": ("stations.csv", csv_content.encode("utf-8-sig"), "text/csv")},
        headers=admin_headers,
    )
    assert dry.status_code == 200, dry.text
    assert dry.json()["valid_rows"] == 1
    assert dry.json()["created"] == 1
    assert client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    assert all(
        item["code"] != "QS-IMP-01"
        for item in client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    )

    created = client.post(
        f"/api/stations/import?site_id={site_id}&dry_run=false",
        files={"file": ("stations.csv", csv_content.encode("utf-8-sig"), "text/csv")},
        headers=admin_headers,
    )
    assert created.status_code == 200
    assert created.json()["created"] == 1
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    imported = next(item for item in stations if item["code"] == "QS-IMP-01")
    assert imported["expected_interval_minutes"] == 30

    update_csv = csv_content.replace("导入水位站", "导入水位站（更新）").replace(",30\n", ",60\n")
    updated = client.post(
        f"/api/stations/import?site_id={site_id}&dry_run=false",
        files={"file": ("stations.csv", update_csv.encode("utf-8-sig"), "text/csv")},
        headers=admin_headers,
    )
    assert updated.status_code == 200
    assert updated.json()["updated"] == 1
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    imported = next(item for item in stations if item["code"] == "QS-IMP-01")
    assert imported["name"] == "导入水位站（更新）"
    assert imported["expected_interval_minutes"] == 60

    bad_csv = "code,name,range_min,range_max\nBAD-1,,1,2\nBAD-2,错误量程,10,5\n"
    bad = client.post(
        f"/api/stations/import?site_id={site_id}&dry_run=true",
        files={"file": ("bad.csv", bad_csv.encode("utf-8"), "text/csv")},
        headers=admin_headers,
    )
    assert bad.status_code == 200
    assert len(bad.json()["errors"]) == 2


def test_station_instrument_and_certificate_upload(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = stations[0]
    created = client.post(
        f"/api/stations/{station['id']}/instruments",
        json={
            "site_id": site_id, "station_id": station["id"], "name": "测试水位计",
            "model": "T-100", "serial_no": "SN-T-001", "last_calibrated_on": "2026-01-01",
            "calibration_valid_until": "2027-01-01", "certificate_no": "CERT-T-001",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    instrument_id = created.json()["id"]
    upload = client.post(
        f"/api/instruments/{instrument_id}/certificate",
        files={"file": ("cert.pdf", b"%PDF-1.4 test certificate", "application/pdf")},
        headers=admin_headers,
    )
    assert upload.status_code == 200, upload.text
    assert upload.json()["certificate_url"].startswith("/uploads/certificates/")
    listed = client.get(f"/api/instruments?site_id={site_id}", headers=admin_headers).json()
    assert any(item["id"] == instrument_id and item["certificate_url"] for item in listed)
    bad = client.post(
        f"/api/instruments/{instrument_id}/certificate",
        files={"file": ("bad.txt", b"not a certificate", "text/plain")},
        headers=admin_headers,
    )
    assert bad.status_code == 422


def test_station_decommission_and_reenable(client, admin_headers):
    """配错的测站停用而不是删除：状态可设 decommissioned，历史数据不动，可再启用。"""
    site_id = _site_id(client, admin_headers)
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = next(row for row in stations if row["status"] != "decommissioned")
    retired = client.patch(
        f"/api/stations/{station['id']}",
        json={"status": "decommissioned"},
        headers=admin_headers,
    )
    assert retired.status_code == 200, retired.text
    assert retired.json()["status"] == "decommissioned"
    # 停用是标记不是删除：列表里仍有这条测站，历史观测数据全部保留
    after = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    match = [row for row in after if row["id"] == station["id"]]
    assert len(match) == 1 and match[0]["status"] == "decommissioned"
    reenabled = client.patch(
        f"/api/stations/{station['id']}",
        json={"status": "offline"},
        headers=admin_headers,
    )
    assert reenabled.status_code == 200, reenabled.text
    assert reenabled.json()["status"] == "offline"


def test_quality_scan_apply_mark_and_timeseries_exclusion(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    with SessionLocal() as db:
        station = db.scalars(
            select(Station).where(Station.site_id == site_id, Station.metric == "water_level")
        ).first()
        outlier = Measurement(
            site_id=site_id,
            station_id=station.id,
            metric="water_level",
            ts=platform_now(),
            value=999.999,
            quality="ok",
            source="test-outlier",
        )
        db.add(outlier)
        db.commit()
        measurement_id = outlier.id
        station_id = station.id

    scan = client.post(
        f"/api/quality/scan?site_id={site_id}&hours=24&apply=false", headers=admin_headers
    )
    assert scan.status_code == 200, scan.text
    issues = scan.json()["issues"]
    assert any(item["measurement_id"] == measurement_id for item in issues)
    target = next(item for item in issues if item["measurement_id"] == measurement_id)
    assert any("量程" in reason for reason in target["reasons"])

    applied = client.post(
        f"/api/quality/scan?site_id={site_id}&hours=24&apply=true", headers=admin_headers
    )
    assert applied.status_code == 200
    assert applied.json()["applied"] >= 1

    series = client.get(
        f"/api/dashboard/timeseries?station_id={station_id}&metric=water_level", headers=admin_headers
    ).json()
    assert all(point["value"] != 999.999 for point in series["points"])

    marked = client.patch(
        f"/api/measurements/{measurement_id}/quality",
        json={"quality": "bad", "note": "测试剔除"},
        headers=admin_headers,
    )
    assert marked.status_code == 200
    assert marked.json()["quality"] == "bad"
    issues = client.get(f"/api/quality/issues?site_id={site_id}", headers=admin_headers).json()
    assert any(item["measurement_id"] == measurement_id and item["quality"] == "bad" for item in issues)


def test_platform_check_plan_run_and_sla_summary(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    plan = client.post(
        "/api/ops/platform-checks",
        json={
            "site_id": site_id, "name": "测试平台巡检", "frequency": "daily",
            "checklist": ["在线率", "备份"], "assignee": "测试员",
        },
        headers=admin_headers,
    )
    assert plan.status_code == 201, plan.text
    plan_id = plan.json()["id"]
    run = client.post(
        f"/api/ops/platform-checks/{plan_id}/run",
        json={"result": "issue", "findings": "备份目录空间不足", "duration_minutes": 12},
        headers=admin_headers,
    )
    assert run.status_code == 201, run.text
    runs = client.get(f"/api/ops/platform-check-runs?site_id={site_id}", headers=admin_headers).json()
    assert any(item["plan_id"] == plan_id and item["result"] == "issue" for item in runs)

    order = client.post(
        "/api/ops/maintenance",
        json={"site_id": site_id, "category": "repair", "title": "SLA 测试工单"},
        headers=admin_headers,
    )
    assert order.status_code == 201
    started = client.post(
        f"/api/ops/maintenance/{order.json()['id']}/start", headers=admin_headers
    )
    assert started.status_code == 200
    summary = client.get(f"/api/ops/summary?site_id={site_id}", headers=admin_headers).json()
    assert summary["platform_checks"]["total"] >= 3
    assert summary["sla"]["responded_orders"] >= 1
    assert summary["sla"]["target_hours"] is not None
    assert summary["sla"]["average_response_minutes"] is not None


def test_integrity_report_contains_quality_appendix(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    now = platform_now()
    html = client.get(
        f"/api/reports/integrity.html?site_id={site_id}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert html.status_code == 200
    assert "附录 D 异常值处理记录" in html.text

    docx = client.get(
        f"/api/reports/integrity.docx?site_id={site_id}&year={now.year}&month={now.month}",
        headers=admin_headers,
    )
    assert docx.status_code == 200
    with zipfile.ZipFile(io.BytesIO(docx.content)) as archive:
        xml = archive.read("word/document.xml").decode("utf-8")
    assert "附录 D 异常值处理记录" in xml
    assert "质量标记为 ok" in xml
