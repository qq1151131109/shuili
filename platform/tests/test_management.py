from __future__ import annotations


def _matrix(client, headers, site_id):
    response = client.get(f"/api/matrix/overview?site_id={site_id}", headers=headers)
    assert response.status_code == 200
    return response.json()


def test_management_records_drive_matrix(client, admin_headers, site_id):
    matrix = _matrix(client, admin_headers, site_id)
    system_names = {item["name"]: item for item in matrix["sizhi"]["systems"]}
    assert system_names["水库调度规程"]["status"] == "gap"
    assert matrix["sizhi"]["training"]["status"] == "gap"
    assert matrix["siguan"]["fund"]["status"] == "gap"

    created = client.post(
        "/api/management-records",
        json={
            "site_id": site_id,
            "category": "system",
            "title": "水库调度规程",
            "status": "registered",
            "occurred_on": "2026-01-10",
            "note": "2026 版",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    record_id = created.json()["id"]

    for category, title in [("training", "2026 年防汛培训"), ("funding", "2026 年度维修养护资金")]:
        response = client.post(
            "/api/management-records",
            json={"site_id": site_id, "category": category, "title": title, "status": "registered"},
            headers=admin_headers,
        )
        assert response.status_code == 201, response.text

    matrix = _matrix(client, admin_headers, site_id)
    system_names = {item["name"]: item for item in matrix["sizhi"]["systems"]}
    assert system_names["水库调度规程"]["status"] == "ok"
    assert matrix["sizhi"]["training"]["status"] == "ok"
    assert matrix["siguan"]["fund"]["status"] == "ok"

    listed = client.get(f"/api/management-records?site_id={site_id}", headers=admin_headers).json()
    assert len(listed) >= 3

    deleted = client.delete(f"/api/management-records/{record_id}", headers=admin_headers)
    assert deleted.status_code == 200
    matrix = _matrix(client, admin_headers, site_id)
    system_names = {item["name"]: item for item in matrix["sizhi"]["systems"]}
    assert system_names["水库调度规程"]["status"] == "gap"


def test_management_record_validation(client, admin_headers, site_id):
    bad = client.post(
        "/api/management-records",
        json={"site_id": site_id, "category": "unknown", "title": "x"},
        headers=admin_headers,
    )
    assert bad.status_code == 422
