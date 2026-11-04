from __future__ import annotations

import base64
import io
from pathlib import Path
from types import SimpleNamespace

from PIL import Image

from app.api import video_gauge


def _station(client, headers, site_id: int, code: str) -> dict:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=headers).json()
    return next(station for station in stations if station["code"] == code)


def _upstream_station(client, headers, site_id: int) -> dict:
    return _station(client, headers, site_id, "QS-WL-UP")


def _first_reading(client, headers, site_id: int) -> tuple[dict, dict]:
    station = _upstream_station(client, headers, site_id)
    detail = client.get(f"/api/video-gauge/points/{station['id']}?site_id={site_id}", headers=headers)
    assert detail.status_code == 200, detail.text
    body = detail.json()
    return body, body["readings"][0]


def test_points_expose_sample_records_but_not_fake_realtime(client, admin_headers, site_id):
    res = client.get(f"/api/video-gauge/points?site_id={site_id}", headers=admin_headers)
    assert res.status_code == 200, res.text
    points = res.json()
    assert len(points) == 4
    by_code = {point["station_code"]: point for point in points}
    assert set(by_code) == {"QS-WL-UP", "QS-WL-DOWN", "QS-VIDEO-SPILL", "QS-VIDEO-OUTLET"}

    point = by_code["QS-WL-UP"]
    assert point["calibration_status"] == "sample"
    assert point["comparable"] is False
    assert point["channel_status"] == "not_configured"
    assert point["readings_24h"] == 1
    assert point["pending_reviews"] == 1
    assert point["latest"]["source"] == "sample"
    assert point["latest"]["status"] == "estimated"
    assert 0.3 < point["latest"]["level_m"] < 0.4

    downstream = by_code["QS-WL-DOWN"]
    assert downstream["latest"]["status"] == "unreadable"
    assert downstream["latest"]["level_m"] is None

    spillway = by_code["QS-VIDEO-SPILL"]
    assert spillway["latest"]["source"] == "simulated"
    assert spillway["latest"]["status"] == "estimated"
    assert 0.70 < spillway["latest"]["level_m"] < 0.77

    outlet = by_code["QS-VIDEO-OUTLET"]
    assert outlet["latest"] is None
    assert outlet["readings_24h"] == 0


def test_point_detail_keeps_diagnosis_and_compare(client, admin_headers, site_id):
    body, reading = _first_reading(client, admin_headers, site_id)
    assert body["point"]["station_code"] == "QS-WL-UP"
    assert body["channel"]["status"] == "not_configured"
    assert body["calibration"]["base_value_m"] is None
    assert body["compare"]["comparable"] is False
    assert body["compare"]["time_aligned"] is True
    assert body["compare"]["deviation"] is None
    assert body["compare"]["video_value"] is not None
    assert reading["anchors_count"] >= 3
    assert reading["residual_m"] is not None
    assert reading["image_path"].startswith("/video-gauge/")
    codes = {item["code"] for item in body["diagnostics"]}
    assert {"channel_not_configured", "calibration_pending"} <= codes
    assert body["channel"]["preview_video_path"] == "/video-gauge/demo-camera.mp4"
    video = Path(__file__).resolve().parents[1] / "app/static/video-gauge/demo-camera.mp4"
    assert video.stat().st_size > 200_000


def test_unreadable_sample_is_recorded_without_invented_level(client, admin_headers, site_id):
    station = _station(client, admin_headers, site_id, "QS-WL-DOWN")
    body = client.get(f"/api/video-gauge/points/{station['id']}?site_id={site_id}", headers=admin_headers).json()
    pillars = body["readings"][0]
    assert pillars["status"] == "unreadable"
    assert pillars["level_m"] is None
    assert pillars["review_status"] == "not_required"
    assert "单位" in pillars["reason"]
    assert body["point"]["station_code"] == "QS-WL-DOWN"


def test_calibration_requires_base_before_becoming_comparable(client, admin_headers, site_id):
    station = _upstream_station(client, admin_headers, site_id)
    detail = client.get(f"/api/video-gauge/points/{station['id']}?site_id={site_id}", headers=admin_headers).json()
    calibration_id = detail["calibration"]["id"]
    res = client.put(
        f"/api/video-gauge/calibrations/{calibration_id}",
        json={"status": "configured"},
        headers=admin_headers,
    )
    assert res.status_code == 422
    assert "水位基值" in res.json()["detail"]
    res = client.put(
        f"/api/video-gauge/calibrations/{calibration_id}",
        json={"status": "configured", "base_value_m": 183.645, "correction_m": 0.0},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    assert res.json()["calibrated_at"] is not None
    assert res.json()["calibrated_by"]

    # 填了基值只代表「已配置」，水尺零点没经现场比测：换算值只能参考，
    # 不能标成同基准可比，也不能给出与雷达/人工水位的偏差。
    points = client.get(f"/api/video-gauge/points?site_id={site_id}", headers=admin_headers).json()
    assert points[0]["calibration_status"] == "configured"
    assert points[0]["comparable"] is False
    configured_detail = client.get(
        f"/api/video-gauge/points/{station['id']}?site_id={site_id}", headers=admin_headers
    ).json()
    assert configured_detail["compare"]["comparable"] is False
    assert configured_detail["compare"]["video_converted"] is None
    assert configured_detail["compare"]["deviation"] is None
    assert "calibration_not_validated" in {item["code"] for item in configured_detail["diagnostics"]}

    # 现场比测通过后才允许同基准比较。
    validated = client.put(
        f"/api/video-gauge/calibrations/{calibration_id}",
        json={"status": "validated", "base_value_m": 183.645, "correction_m": 0.0},
        headers=admin_headers,
    )
    assert validated.status_code == 200, validated.text
    points = client.get(f"/api/video-gauge/points?site_id={site_id}", headers=admin_headers).json()
    assert points[0]["comparable"] is True
    detail_after = client.get(f"/api/video-gauge/points/{station['id']}?site_id={site_id}", headers=admin_headers).json()
    assert detail_after["compare"]["comparable"] is True
    assert detail_after["compare"]["deviation"] is not None
    restored = client.put(
        f"/api/video-gauge/calibrations/{calibration_id}",
        json={"status": "sample", "base_value_m": None, "correction_m": 0.0},
        headers=admin_headers,
    )
    assert restored.status_code == 200, restored.text


def test_review_requires_value_for_correction_and_respects_roles(client, admin_headers, inspector_headers, site_id):
    _, reading = _first_reading(client, admin_headers, site_id)
    res = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "corrected", "note": "人工读尺 0.37"},
        headers=admin_headers,
    )
    assert res.status_code == 422
    res = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "corrected", "value_m": 0.37, "note": "人工读尺 0.37，样图复核"},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["review_status"] == "corrected"
    assert body["review_value_m"] == 0.37
    assert body["reviewed_by"]
    forbidden = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "confirmed"},
        headers=inspector_headers,
    )
    assert forbidden.status_code == 403


def test_recognize_reports_service_unavailable(client, admin_headers, site_id, monkeypatch):
    station = _upstream_station(client, admin_headers, site_id)
    monkeypatch.setattr(
        video_gauge,
        "settings",
        SimpleNamespace(gauge_service_url="http://127.0.0.1:1", gauge_service_timeout_seconds=1.0),
    )
    res = client.post(
        "/api/video-gauge/recognize/sample",
        json={"site_id": site_id, "station_id": station["id"], "sample_id": "camera", "threshold": 0.5},
        headers=admin_headers,
    )
    assert res.status_code == 503
    assert "未启动" in res.json()["detail"]


def test_recognize_stores_annotated_image_and_diagnosis(client, admin_headers, site_id, monkeypatch):
    station = _upstream_station(client, admin_headers, site_id)
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 200, 200)).save(buffer, "JPEG")
    data_uri = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()
    payload = {
        "status": "estimated",
        "level_m": 0.41,
        "elapsed_s": 1.5,
        "method": "test",
        "scale_fit_error_m": 0.002,
        "anchors": [{"value": value} for value in (0.6, 0.5, 0.4)],
        "waterline": {"y": 120},
        "reason": "测试识别",
        "annotated_image": data_uri,
    }
    monkeypatch.setattr(video_gauge, "_gauge_request", lambda *args, **kwargs: payload)
    res = client.post(
        "/api/video-gauge/recognize/sample",
        json={"site_id": site_id, "station_id": station["id"], "sample_id": "camera", "threshold": 0.5},
        headers=admin_headers,
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["level_m"] == 0.41
    assert body["status"] == "estimated"
    assert body["anchors_count"] == 3
    assert body["residual_m"] == 0.002
    assert body["waterline_y"] == 120
    assert body["source"] == "sample"
    assert body["review_status"] == "pending"
    assert body["annotated_path"].startswith("/uploads/video-gauge/")
    assert body["image_path"] == "/video-gauge/camera-original.jpg"


def test_channel_can_be_registered_and_bound(client, admin_headers, viewer_headers, site_id):
    upstream = _upstream_station(client, admin_headers, site_id)
    downstream = _station(client, admin_headers, site_id, "QS-WL-DOWN")
    payload = {
        "site_id": site_id,
        "code": "SP-TEST",
        "name": "测试视频通道",
        "station_id": upstream["id"],
        "source_type": "gb28181",
        "status": "not_configured",
        "ptz_supported": True,
    }
    assert client.post("/api/video-gauge/channels", json=payload, headers=viewer_headers).status_code == 403
    created = client.post("/api/video-gauge/channels", json=payload, headers=admin_headers)
    assert created.status_code == 201, created.text
    channel = created.json()
    assert channel["station_id"] == upstream["id"]
    assert channel["ptz_supported"] is True
    duplicate = client.post("/api/video-gauge/channels", json=payload, headers=admin_headers)
    assert duplicate.status_code == 409

    updated = client.patch(
        f"/api/video-gauge/channels/{channel['id']}",
        json={"name": "测试视频通道（已绑定下游）", "station_id": downstream["id"], "status": "offline"},
        headers=admin_headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["station_id"] == downstream["id"]
    assert updated.json()["status"] == "offline"

    # 冻结/解冻：停用通道而不删台账，frozen 是合法状态枚举
    frozen = client.patch(
        f"/api/video-gauge/channels/{channel['id']}",
        json={"status": "frozen"},
        headers=admin_headers,
    )
    assert frozen.status_code == 200, frozen.text
    assert frozen.json()["status"] == "frozen"
    unfrozen = client.patch(
        f"/api/video-gauge/channels/{channel['id']}",
        json={"status": "offline"},
        headers=admin_headers,
    )
    assert unfrozen.status_code == 200, unfrozen.text
    assert unfrozen.json()["status"] == "offline"

    invalid = client.patch(
        f"/api/video-gauge/channels/{channel['id']}",
        json={"station_id": 999999},
        headers=admin_headers,
    )
    assert invalid.status_code == 404


def test_video_platform_status_reports_configuration_without_secrets(client, admin_headers, monkeypatch):
    from app.api import video_gauge

    class FakeSettings:
        gb28181_wvp_url = ""
        gb28181_wvp_username = ""
        gb28181_wvp_password = ""

    monkeypatch.setattr(video_gauge, "settings", FakeSettings)
    body = client.get("/api/video-gauge/platform", headers=admin_headers).json()
    assert body["configured"] is False
    assert body["live"] is False and body["ptz"] is False
    assert "password" not in str(body).lower()

    FakeSettings.gb28181_wvp_url = "http://wvp.internal:18080"
    FakeSettings.gb28181_wvp_username = "readonly"
    FakeSettings.gb28181_wvp_password = "secret"
    body = client.get("/api/video-gauge/platform", headers=admin_headers).json()
    assert body["configured"] is True
    assert "wvp.internal" not in str(body)


def test_sample_recognition_is_bound_to_its_station(client, admin_headers, site_id):
    spillway = _station(client, admin_headers, site_id, "QS-VIDEO-SPILL")
    res = client.post(
        "/api/video-gauge/recognize/sample",
        json={"site_id": site_id, "station_id": spillway["id"], "sample_id": "camera", "threshold": 0.5},
        headers=admin_headers,
    )
    assert res.status_code == 422
    assert "QS-WL-UP" in res.json()["detail"]


def test_review_history_keeps_each_decision(client, admin_headers, site_id):
    _, reading = _first_reading(client, admin_headers, site_id)
    first = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "confirmed", "note": "历史一：认可算法读数"},
        headers=admin_headers,
    )
    assert first.status_code == 200, first.text
    second = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "corrected", "value_m": 0.37, "note": "历史二：人工改判"},
        headers=admin_headers,
    )
    assert second.status_code == 200, second.text
    history = client.get(f"/api/video-gauge/readings/{reading['id']}/reviews", headers=admin_headers)
    assert history.status_code == 200, history.text
    rows = history.json()
    assert rows[0]["decision"] == "corrected"
    assert rows[0]["value_m"] == 0.37
    assert rows[0]["note"] == "历史二：人工改判"
    assert rows[1]["decision"] == "confirmed"
    assert rows[1]["note"] == "历史一：认可算法读数"
    assert rows[0]["reviewer"]
    assert rows[0]["reviewed_at"]


def test_recognize_upload_stores_reading(client, admin_headers, site_id, monkeypatch):
    """上传识别是同步路由（线程池）：直接覆盖 def 化后的读文件与入库路径。"""
    station = _upstream_station(client, admin_headers, site_id)
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), (200, 200, 200)).save(buffer, "JPEG")
    jpeg = buffer.getvalue()
    payload = {
        "status": "estimated",
        "level_m": 0.44,
        "elapsed_s": 1.2,
        "method": "test",
        "anchors": [{"value": value} for value in (0.6, 0.5, 0.4)],
        "waterline": {"y": 120},
        "reason": "上传识别测试",
        "annotated_image": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode(),
    }
    monkeypatch.setattr(video_gauge, "_gauge_request", lambda *args, **kwargs: payload)
    res = client.post(
        "/api/video-gauge/recognize/upload",
        data={"site_id": site_id, "station_id": station["id"], "threshold": "0.5"},
        files={"file": ("frame.jpg", jpeg, "image/jpeg")},
        headers=admin_headers,
    )
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["level_m"] == 0.44
    assert body["status"] == "estimated"
    assert body["annotated_path"].startswith("/uploads/video-gauge/")
