from __future__ import annotations


def test_seeded_supply_summary_and_ecological(client, admin_headers, site_id):
    summary = client.get(f"/api/supply/summary?site_id={site_id}", headers=admin_headers)
    assert summary.status_code == 200, summary.text
    body = summary.json()
    assert body["planned_total_wan_m3"] > 0
    assert body["released_total_wan_m3"] > 0
    assert body["completion_rate"] is not None
    categories = {item["category"]: item for item in body["by_category"]}
    assert categories["irrigation"]["planned_wan_m3"] > 0
    assert categories["irrigation"]["released_wan_m3"] > 0
    ecological = body["ecological"]
    assert ecological["configured"] is True
    assert ecological["min_flow_m3s"] == 0.35
    assert ecological["station_id"]
    assert ecological["sample_count"] > 0
    assert ecological["rate"] is not None
    assert "实测" in ecological["note"]


def test_supply_plan_crud(client, manager_headers, site_id):
    created = client.post(
        "/api/supply/plans",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "plan_year": 2030,
            "category": "other",
            "planned_volume_wan_m3": 100,
            "note": "测试计划",
        },
    )
    assert created.status_code == 201, created.text
    plan_id = created.json()["id"]

    duplicate = client.post(
        "/api/supply/plans",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "plan_year": 2030,
            "category": "other",
            "planned_volume_wan_m3": 50,
        },
    )
    assert duplicate.status_code == 409

    updated = client.patch(
        f"/api/supply/plans/{plan_id}",
        headers=manager_headers,
        json={"planned_volume_wan_m3": 120},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["planned_volume_wan_m3"] == 120

    deleted = client.delete(f"/api/supply/plans/{plan_id}", headers=manager_headers)
    assert deleted.status_code == 200


def test_release_record_and_permissions(client, inspector_headers, manager_headers, viewer_headers, site_id):
    created = client.post(
        "/api/supply/releases",
        headers=inspector_headers,
        json={
            "site_id": site_id,
            "purpose": "irrigation",
            "target": "测试渠段",
            "volume_wan_m3": 12.5,
            "duration_hours": 24,
            "measured": False,
            "note": "测试记录",
        },
    )
    assert created.status_code == 201, created.text
    record = created.json()
    assert record["recorded_by"]
    assert record["measured"] is False

    zero = client.post(
        "/api/supply/releases",
        headers=manager_headers,
        json={"site_id": site_id, "purpose": "irrigation", "volume_wan_m3": 0},
    )
    assert zero.status_code == 422

    forbidden_plan = client.post(
        "/api/supply/plans",
        headers=inspector_headers,
        json={"site_id": site_id, "plan_year": 2031, "category": "other", "planned_volume_wan_m3": 1},
    )
    assert forbidden_plan.status_code == 403

    forbidden_setting = client.put(
        "/api/supply/ecological?site_id=%s" % site_id,
        headers=viewer_headers,
        json={"min_flow_m3s": 0.4},
    )
    assert forbidden_setting.status_code == 403

    deleted = client.delete(f"/api/supply/releases/{record['id']}", headers=manager_headers)
    assert deleted.status_code == 200


def test_ecological_setting_updates(client, manager_headers, site_id):
    updated = client.put(
        f"/api/supply/ecological?site_id={site_id}",
        headers=manager_headers,
        json={"min_flow_m3s": 0.5, "note": "测试核定值"},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["min_flow_m3s"] == 0.5
    assert body["configured"] is True
    assert body["sample_count"] > 0
    assert body["rate"] is not None


def test_release_measure_evidence_and_ecological_approval(client, manager_headers, site_id):
    created = client.post(
        "/api/supply/releases",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "purpose": "irrigation",
            "target": "计量测试渠段",
            "volume_wan_m3": 8.0,
            "measured": True,
            "measure_method": "weir",
            "note": "量水堰计量",
        },
    )
    assert created.status_code == 201, created.text
    release_id = created.json()["id"]
    assert created.json()["measure_method"] == "weir"

    evidence = client.post(
        f"/api/supply/releases/{release_id}/attachment",
        headers=manager_headers,
        files={"file": ("量水堰记录.pdf", b"%PDF-1.4 release-evidence", "application/pdf")},
    )
    assert evidence.status_code == 200, evidence.text
    rows = client.get(f"/api/supply/releases?site_id={site_id}", headers=manager_headers).json()
    row = next(item for item in rows if item["id"] == release_id)
    assert row["evidence_name"] == "量水堰记录.pdf"

    inconsistent = client.post(
        "/api/supply/releases",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "purpose": "irrigation",
            "volume_wan_m3": 1,
            "measured": True,
            "measure_method": "estimate",
        },
    )
    assert inconsistent.status_code == 422

    updated = client.put(
        f"/api/supply/ecological?site_id={site_id}",
        headers=manager_headers,
        json={
            "min_flow_m3s": 0.35,
            "approval_no": "临水〔2026〕12号",
            "approved_on": "2026-06-01",
            "note": "批复文件",
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["approval_no"] == "临水〔2026〕12号"
    assert updated.json()["approved_on"] == "2026-06-01"

    approval = client.post(
        f"/api/supply/ecological/attachment?site_id={site_id}",
        headers=manager_headers,
        files={"file": ("生态流量批复.pdf", b"%PDF-1.4 eco-approval", "application/pdf")},
    )
    assert approval.status_code == 200, approval.text
    status = client.get(f"/api/supply/ecological?site_id={site_id}", headers=manager_headers).json()
    assert status["file_name"] == "生态流量批复.pdf"
    assert status["approval_no"] == "临水〔2026〕12号"
