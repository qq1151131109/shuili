from __future__ import annotations


def _curve(client, headers, site_id: int) -> dict:
    response = client.get(f"/api/forecast/capacity-curve?site_id={site_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def test_demo_capacity_curve_drives_rain_capacity(client, admin_headers, site_id):
    body = _curve(client, admin_headers, site_id)
    assert body["available"] is True
    curve = body["curve"]
    assert curve["source"] == "demo"
    assert curve["calibrated"] is False
    assert len(curve["points"]) >= 2
    assert "演示" in curve["note"]
    rain = body["rain_capacity"]
    assert rain["available"] is True
    assert rain["remaining_storage_wan_m3"] >= 0
    assert rain["capacity_mm"] is not None and rain["capacity_mm"] >= 0

    estimate = client.get(f"/api/forecast/rain-capacity?site_id={site_id}", headers=admin_headers)
    assert estimate.status_code == 200, estimate.text
    payload = estimate.json()
    assert payload["available"] is True
    assert payload["method"] == "库容曲线"
    assert payload["capacity_mm"] >= 0
    assert "非专业洪水预报" in payload["note"]


def test_capacity_curve_can_be_replaced_and_restored(client, admin_headers, viewer_headers, site_id):
    original = _curve(client, admin_headers, site_id)["curve"]
    payload = {
        "site_id": site_id,
        "name": "测试水位—库容曲线",
        "points": [
            {"level": 175.0, "storage_wan_m3": 0.0},
            {"level": 180.0, "storage_wan_m3": 300.0},
            {"level": 185.0, "storage_wan_m3": 1000.0},
        ],
        "calibrated": True,
        "source": "manual",
        "note": "测试录入",
    }
    forbidden = client.put("/api/forecast/capacity-curve", json=payload, headers=viewer_headers)
    assert forbidden.status_code == 403

    saved = client.put("/api/forecast/capacity-curve", json=payload, headers=admin_headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["saved"] is True
    updated = _curve(client, admin_headers, site_id)["curve"]
    assert updated["name"] == "测试水位—库容曲线"
    assert updated["calibrated"] is True
    assert updated["source"] == "manual"
    assert len(updated["points"]) == 3

    duplicate = dict(payload, points=[{"level": 180.0, "storage_wan_m3": 0.0}, {"level": 180.0, "storage_wan_m3": 1.0}])
    assert client.put("/api/forecast/capacity-curve", json=duplicate, headers=admin_headers).status_code == 422
    decreasing = dict(payload, points=[{"level": 175.0, "storage_wan_m3": 100.0}, {"level": 180.0, "storage_wan_m3": 50.0}])
    assert client.put("/api/forecast/capacity-curve", json=decreasing, headers=admin_headers).status_code == 422

    restore = dict(payload, name=original["name"], points=original["points"], calibrated=original["calibrated"], source=original["source"], note=original["note"])
    assert client.put("/api/forecast/capacity-curve", json=restore, headers=admin_headers).status_code == 200
