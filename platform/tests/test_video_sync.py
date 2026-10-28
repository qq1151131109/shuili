from __future__ import annotations


def _station(client, headers, site_id: int, code: str) -> dict:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=headers).json()
    return next(station for station in stations if station["code"] == code)


def _detail(client, headers, site_id: int, station_id: int) -> dict:
    response = client.get(f"/api/video-gauge/points/{station_id}?site_id={site_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _measurements(client, headers, station_id: int) -> list[dict]:
    response = client.get(
        f"/api/measurements?station_id={station_id}&metric=water_level&limit=50",
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_reviewed_video_reading_enters_measurements_with_suspect_quality(client, admin_headers, site_id):
    station = _station(client, admin_headers, site_id, "QS-VIDEO-SPILL")
    assert station["type"] == "video"
    assert station["metric"] == "water_level"
    body = _detail(client, admin_headers, site_id, station["id"])
    assert body["calibration"]["base_value_m"] == 184.0
    assert body["calibration"]["status"] == "configured"
    reading = body["readings"][0]
    assert reading["source"] == "simulated"
    assert reading["review_status"] == "pending"
    assert reading["measurement_id"] is None

    reviewed = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "confirmed", "note": "演示复核"},
        headers=admin_headers,
    )
    assert reviewed.status_code == 200, reviewed.text
    measurement_id = reviewed.json()["measurement_id"]
    assert measurement_id is not None

    rows = _measurements(client, admin_headers, station["id"])
    derived = next(row for row in rows if row["id"] == measurement_id)
    assert derived["source"] == "video"
    assert derived["quality"] == "suspect"
    assert abs(derived["value"] - (184.0 + reading["level_m"])) < 0.001

    # 视频水位不能反过来当成同一测站的“雷达/人工参考值”
    detail_after = _detail(client, admin_headers, site_id, station["id"])
    assert detail_after["compare"] is None

    # 可疑质量不进入过程线
    series = client.get(
        f"/api/dashboard/timeseries?station_id={station['id']}&metric=water_level&limit=100",
        headers=admin_headers,
    )
    assert series.status_code == 200, series.text
    assert series.json()["points"] == []


def test_calibration_change_resyncs_video_measurement(client, admin_headers, site_id):
    station = _station(client, admin_headers, site_id, "QS-VIDEO-SPILL")
    body = _detail(client, admin_headers, site_id, station["id"])
    reading = body["readings"][0]
    if not reading["measurement_id"]:
        reviewed = client.post(
            f"/api/video-gauge/readings/{reading['id']}/review",
            json={"decision": "confirmed", "note": "演示复核"},
            headers=admin_headers,
        )
        assert reviewed.status_code == 200, reviewed.text
        measurement_id = reviewed.json()["measurement_id"]
    else:
        measurement_id = reading["measurement_id"]
    calibration_id = body["calibration"]["id"]

    updated = client.put(
        f"/api/video-gauge/calibrations/{calibration_id}",
        json={"base_value_m": 184.5, "correction_m": 0.0},
        headers=admin_headers,
    )
    assert updated.status_code == 200, updated.text
    rows = _measurements(client, admin_headers, station["id"])
    derived = next(row for row in rows if row["id"] == measurement_id)
    assert abs(derived["value"] - (184.5 + reading["level_m"])) < 0.001
    assert len([row for row in rows if row["source"] == "video"]) == 1

    rejected = client.post(
        f"/api/video-gauge/readings/{reading['id']}/review",
        json={"decision": "rejected", "note": "测试判定无效"},
        headers=admin_headers,
    )
    assert rejected.status_code == 200, rejected.text
    rows = _measurements(client, admin_headers, station["id"])
    derived = next(row for row in rows if row["id"] == measurement_id)
    assert derived["quality"] == "bad"
