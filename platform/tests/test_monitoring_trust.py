from __future__ import annotations


def test_completeness_returns_station_rows(client, admin_headers, site_id):
    res = client.get(
        "/api/monitoring/completeness",
        params={"site_id": site_id, "hours": 24},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["stations"], body
    assert body["average_rate"] is not None
    assert 0 <= body["average_rate"] <= 1
    row = body["stations"][0]
    for key in ["expected", "actual", "missing", "rate", "interval_minutes", "latest_value", "latest_ts"]:
        assert key in row


def test_analog_returns_explicit_state(client, admin_headers, site_id):
    res = client.get(
        "/api/forecast/analog",
        params={"site_id": site_id, "rain_mm": 20, "hours": 12},
        headers=admin_headers,
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert "available" in body
    assert "note" in body
    if body["available"]:
        assert body["analogs"]
        assert "change_m" in body["analogs"][0]
        assert "start" in body["analogs"][0]
    else:
        assert body["reason"]


def test_completeness_viewer_read_allowed(client, viewer_headers, site_id):
    res = client.get(
        "/api/monitoring/completeness",
        params={"site_id": site_id, "hours": 24},
        headers=viewer_headers,
    )
    assert res.status_code == 200, res.text
