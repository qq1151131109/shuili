from __future__ import annotations


def _site_id(client, headers):
    return client.get("/api/sites", headers=headers).json()[0]["id"]


def _appraisal_rows(client, headers, site_id):
    return client.get(f"/api/ops/appraisals?site_id={site_id}", headers=headers).json()


def test_appraisal_create_trims_and_rejects_bad_dates(client, admin_headers):
    site_id = _site_id(client, admin_headers)
    created = client.post(
        "/api/ops/appraisals",
        json={
            "site_id": site_id, "category": "appraisal", "title": "  2026 年安全鉴定  ",
            "organization": "测试机构", "appraisal_date": "2026-01-01",
            "valid_until": "2027-01-01", "conclusion": "一类坝",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["title"] == "2026 年安全鉴定"

    blank = client.post(
        "/api/ops/appraisals",
        json={"site_id": site_id, "category": "appraisal", "title": "   "},
        headers=admin_headers,
    )
    assert blank.status_code == 422

    reversed_dates = client.post(
        "/api/ops/appraisals",
        json={
            "site_id": site_id, "category": "appraisal", "title": "日期倒置",
            "appraisal_date": "2026-01-01", "valid_until": "2025-01-01",
        },
        headers=admin_headers,
    )
    assert reversed_dates.status_code == 422


def test_appraisal_patch_updates_attachment_and_guards_stale_values(client, admin_headers, viewer_headers):
    site_id = _site_id(client, admin_headers)
    created = client.post(
        "/api/ops/appraisals",
        json={
            "site_id": site_id, "category": "appraisal", "title": "可编辑鉴定",
            "appraisal_date": "2026-01-01", "valid_until": "2027-01-01", "conclusion": "一类坝",
        },
        headers=admin_headers,
    )
    assert created.status_code == 201, created.text
    record_id = created.json()["id"]

    patched = client.patch(
        f"/api/ops/appraisals/{record_id}",
        json={"conclusion": "二类坝", "file_url": "/uploads/appraisals/2026.pdf", "valid_until": "2028-01-01"},
        headers=admin_headers,
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["conclusion"] == "二类坝"
    assert patched.json()["file_url"] == "/uploads/appraisals/2026.pdf"
    assert patched.json()["valid_until"] == "2028-01-01"

    assert client.patch(
        f"/api/ops/appraisals/{record_id}", json={"title": "   "}, headers=admin_headers
    ).status_code == 422
    assert client.patch(
        f"/api/ops/appraisals/{record_id}", json={"category": "bogus"}, headers=admin_headers
    ).status_code == 422
    assert client.patch(
        f"/api/ops/appraisals/{record_id}", json={"valid_until": "2025-01-01"}, headers=admin_headers
    ).status_code == 422
    assert client.patch(
        f"/api/ops/appraisals/{record_id}", json={"conclusion": "三类坝"}, headers=viewer_headers
    ).status_code == 403
    assert client.patch(
        "/api/ops/appraisals/999999", json={"conclusion": "二类坝"}, headers=admin_headers
    ).status_code == 404

    current = next(row for row in _appraisal_rows(client, admin_headers, site_id) if row["id"] == record_id)
    assert current["valid_until"] == "2028-01-01"
    assert current["conclusion"] == "二类坝"
