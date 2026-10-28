from __future__ import annotations


def test_seeded_emergency_events_and_readiness(client, admin_headers, site_id):
    events = client.get(f"/api/emergency/events?site_id={site_id}", headers=admin_headers)
    assert events.status_code == 200, events.text
    statuses = {item["status"] for item in events.json()}
    assert {"active", "closed"} <= statuses

    summary = client.get(f"/api/emergency/summary?site_id={site_id}", headers=admin_headers)
    assert summary.status_code == 200, summary.text
    body = summary.json()
    assert body["active_count"] >= 1
    assert body["plan_count"] > 0
    assert body["drill_count"] > 0
    assert "属地政府" in body["note"]

    overview = client.get(f"/api/dashboard/overview?site_id={site_id}", headers=admin_headers)
    assert overview.status_code == 200, overview.text
    assert overview.json()["emergency_active"] >= 1


def test_emergency_start_update_and_close(client, manager_headers, admin_headers, site_id):
    created = client.post(
        "/api/emergency/events",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "title": "测试应急响应",
            "event_type": "seepage",
            "level": "II",
            "command_lead": "测试指挥",
            "measures": "加密渗压观测，准备反滤料。",
        },
    )
    assert created.status_code == 201, created.text
    event = created.json()
    assert event["status"] == "active"
    assert event["started_by"]
    event_id = event["id"]

    updated = client.patch(
        f"/api/emergency/events/{event_id}",
        headers=manager_headers,
        json={"measures": "加密渗压观测；下游坝坡设置警戒。"},
    )
    assert updated.status_code == 200, updated.text
    assert "警戒" in updated.json()["measures"]

    empty = client.post(
        f"/api/emergency/events/{event_id}/close", headers=admin_headers, json={"review": " "}
    )
    assert empty.status_code == 422

    closed = client.post(
        f"/api/emergency/events/{event_id}/close",
        headers=admin_headers,
        json={"review": "渗压回落，未发现渗水；响应结束。"},
    )
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "closed"
    assert closed.json()["closed_by"]

    again = client.post(
        f"/api/emergency/events/{event_id}/close", headers=admin_headers, json={"review": "重复关闭"}
    )
    assert again.status_code == 409

    update_closed = client.patch(
        f"/api/emergency/events/{event_id}", headers=manager_headers, json={"measures": "x"}
    )
    assert update_closed.status_code == 409


def test_emergency_validation_and_permissions(client, viewer_headers, manager_headers, site_id):
    invalid_level = client.post(
        "/api/emergency/events",
        headers=manager_headers,
        json={"site_id": site_id, "title": "级别错误", "level": "V"},
    )
    assert invalid_level.status_code == 422

    forbidden = client.post(
        "/api/emergency/events",
        headers=viewer_headers,
        json={"site_id": site_id, "title": "越权响应", "level": "IV"},
    )
    assert forbidden.status_code == 403

    events = client.get(f"/api/emergency/events?site_id={site_id}", headers=manager_headers).json()
    active = next(item for item in events if item["status"] == "active")
    forbidden_close = client.post(
        f"/api/emergency/events/{active['id']}/close",
        headers=viewer_headers,
        json={"review": "越权关闭"},
    )
    assert forbidden_close.status_code == 403


def test_briefing_includes_duty_dispatch_and_emergency(client, admin_headers, site_id):
    response = client.get(
        f"/api/reports/briefing.html?site_id={site_id}&hours=24", headers=admin_headers
    )
    assert response.status_code == 200, response.text
    text = response.text
    for marker in ("值班一页纸", "五、值班与叫应", "六、调度与应急", "应急响应中", "近 7 天叫应率"):
        assert marker in text, marker


def test_multi_site_includes_emergency_and_dispatch(client, admin_headers, site_id):
    response = client.get("/api/dashboard/multi-site", headers=admin_headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["sites"] if item["site_id"] == site_id)
    assert row["emergency_active"] >= 1
    assert "dispatch_open" in row


def test_briefing_docx_export(client, admin_headers, site_id):
    import io

    from docx import Document

    response = client.get(
        f"/api/reports/briefing.docx?site_id={site_id}&hours=24", headers=admin_headers
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    )
    document = Document(io.BytesIO(response.content))
    text = "\n".join(paragraph.text for paragraph in document.paragraphs)
    assert "值班一页纸" in text
    assert "五、值班与叫应" in text
    assert "六、调度与应急" in text
