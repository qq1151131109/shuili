from __future__ import annotations


def test_knowledge_document_accepts_and_serves_attachment(client, manager_headers, admin_headers, site_id):
    created = client.post(
        "/api/knowledge/docs",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "category": "system",
            "title": "附件测试制度",
            "content": "正文用于检索，原件用于迎检。",
        },
    )
    assert created.status_code == 201, created.text
    doc_id = created.json()["id"]

    uploaded = client.post(
        f"/api/knowledge/docs/{doc_id}/attachment",
        headers=manager_headers,
        files={"file": ("防汛值班制度.pdf", b"%PDF-1.4 attachment-test", "application/pdf")},
    )
    assert uploaded.status_code == 200, uploaded.text
    body = uploaded.json()
    assert body["name"] == "防汛值班制度.pdf"
    assert body["url"].startswith("/uploads/knowledge/")

    docs = client.get(f"/api/knowledge/docs?site_id={site_id}", headers=manager_headers).json()
    doc = next(item for item in docs if item["id"] == doc_id)
    assert doc["file_url"] == body["url"]
    assert doc["file_name"] == "防汛值班制度.pdf"

    fetched = client.get(body["url"], headers=admin_headers)
    assert fetched.status_code == 200
    assert fetched.content.startswith(b"%PDF")


def test_attachment_rejects_executable_and_viewer(client, manager_headers, viewer_headers, site_id):
    created = client.post(
        "/api/knowledge/docs",
        headers=manager_headers,
        json={"site_id": site_id, "category": "plan", "title": "附件类型测试", "content": "x"},
    )
    assert created.status_code == 201, created.text
    doc_id = created.json()["id"]

    rejected = client.post(
        f"/api/knowledge/docs/{doc_id}/attachment",
        headers=manager_headers,
        files={"file": ("payload.exe", b"MZ", "application/octet-stream")},
    )
    assert rejected.status_code == 422

    forbidden = client.post(
        f"/api/knowledge/docs/{doc_id}/attachment",
        headers=viewer_headers,
        files={"file": ("制度.pdf", b"%PDF-1.4", "application/pdf")},
    )
    assert forbidden.status_code == 403


def test_management_record_attachment(client, manager_headers, site_id):
    created = client.post(
        "/api/management-records",
        headers=manager_headers,
        json={
            "site_id": site_id,
            "category": "plan",
            "title": "附件测试台账",
            "status": "registered",
        },
    )
    assert created.status_code == 201, created.text
    record_id = created.json()["id"]

    uploaded = client.post(
        f"/api/management-records/{record_id}/attachment",
        headers=manager_headers,
        files={"file": ("调度规程.docx", b"PK\x03\x04 test", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert uploaded.status_code == 200, uploaded.text
    rows = client.get(f"/api/management-records?site_id={site_id}", headers=manager_headers).json()
    row = next(item for item in rows if item["id"] == record_id)
    assert row["file_name"] == "调度规程.docx"
    assert row["file_url"].startswith("/uploads/management/")
