from __future__ import annotations

from fastapi.testclient import TestClient


def test_login_sets_httponly_refresh_cookie(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert response.status_code == 200
    cookies = response.headers.get_list("set-cookie")
    refresh = next((item for item in cookies if item.startswith("ros_refresh=")), "")
    assert "HttpOnly" in refresh
    assert "Path=/api/auth" in refresh
    upload = next((item for item in cookies if item.startswith("ros_upload=")), "")
    assert "Path=/uploads" in upload


def test_refresh_rotates_session(client: TestClient) -> None:
    client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    refreshed = client.post("/api/auth/refresh")
    assert refreshed.status_code == 200, refreshed.text
    payload = refreshed.json()
    assert payload["access_token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {payload['access_token']}"})
    assert me.status_code == 200
    assert me.json()["username"] == "admin"


def test_refresh_and_upload_tokens_cannot_call_api(client: TestClient) -> None:
    login = client.post("/api/auth/login", json={"username": "admin", "password": "admin123"})
    assert login.status_code == 200
    refresh_token = client.cookies.get("ros_refresh")
    upload_token = client.cookies.get("ros_upload")
    assert refresh_token and upload_token
    for token in (refresh_token, upload_token):
        response = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 401


def test_admin_can_create_and_update_user(client: TestClient, admin_headers: dict, site_id: int) -> None:
    created = client.post(
        "/api/auth/users",
        headers=admin_headers,
        json={
            "username": "session_test_user",
            "password": "session12345",
            "full_name": "会话测试",
            "role": "viewer",
            "site_ids": [site_id],
        },
    )
    assert created.status_code == 201, created.text
    user_id = created.json()["id"]

    updated = client.patch(
        f"/api/auth/users/{user_id}",
        headers=admin_headers,
        json={"role": "inspector", "full_name": "会话测试2", "site_ids": [site_id]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["role"] == "inspector"
    assert updated.json()["full_name"] == "会话测试2"

    login = client.post("/api/auth/login", json={"username": "session_test_user", "password": "session12345"})
    assert login.status_code == 200
    assert login.json()["user"]["role"] == "inspector"

    disabled = client.patch(f"/api/auth/users/{user_id}", headers=admin_headers, json={"active": False})
    assert disabled.status_code == 200
    blocked = client.post("/api/auth/login", json={"username": "session_test_user", "password": "session12345"})
    assert blocked.status_code == 401


def test_station_can_be_updated(client: TestClient, admin_headers: dict, site_id: int) -> None:
    stations = client.get(f"/api/stations?site_id={site_id}", headers=admin_headers).json()
    station = stations[0]
    original = station["expected_interval_minutes"]
    updated = client.patch(
        f"/api/stations/{station['id']}",
        headers=admin_headers,
        json={"expected_interval_minutes": 30, "accuracy": "±1cm（测试）"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["expected_interval_minutes"] == 30
    restored = client.patch(
        f"/api/stations/{station['id']}",
        headers=admin_headers,
        json={"expected_interval_minutes": original},
    )
    assert restored.status_code == 200
    assert restored.json()["expected_interval_minutes"] == original


def test_admin_pages_require_admin(client: TestClient, viewer_headers: dict) -> None:
    assert client.get("/api/auth/users", headers=viewer_headers).status_code == 403
    assert client.get("/api/audit-logs", headers=viewer_headers).status_code == 403


def test_multi_site_overview_includes_visible_site(client: TestClient, admin_headers: dict, site_id: int) -> None:
    response = client.get("/api/dashboard/multi-site", headers=admin_headers)
    assert response.status_code == 200, response.text
    rows = response.json()["sites"]
    assert any(row["site_id"] == site_id for row in rows)


def test_areal_rainfall_uses_arithmetic_mean(client: TestClient, admin_headers: dict, site_id: int) -> None:
    response = client.get(f"/api/dashboard/areal-rainfall?site_id={site_id}&hours=24", headers=admin_headers)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["method"] == "算术平均"
    if payload["available"]:
        assert len(payload["stations"]) >= 1
        expected = round(sum(item["total_mm"] for item in payload["stations"]) / len(payload["stations"]), 1)
        assert payload["mean_mm"] == expected


def test_notification_retry_only_for_failed(client: TestClient, admin_headers: dict) -> None:
    sites = client.get("/api/sites", headers=admin_headers).json()
    site_id = sites[0]["id"]
    logs = client.get(f"/api/notifications?site_id={site_id}&limit=20", headers=admin_headers).json()
    if not logs:
        return
    target = logs[0]
    response = client.post(f"/api/notifications/{target['id']}/retry", headers=admin_headers)
    if target["status"] == "failed":
        assert response.status_code == 200, response.text
        assert response.json()["status"] in {"sent", "failed", "skipped"}
    else:
        assert response.status_code == 409

