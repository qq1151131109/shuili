from __future__ import annotations


def test_root_serves_react_console(client):
    res = client.get("/")
    assert res.status_code == 200
    assert 'id="root"' in res.text
    assert "/console/assets/" in res.text


def test_console_path_still_serves_assets(client):
    res = client.get("/console/index.html")
    assert res.status_code == 200
    assert 'id="root"' in res.text


def test_legacy_entry_is_archived(client):
    res = client.get("/legacy/")
    assert res.status_code == 200
    assert 'id="login-form"' in res.text
    assert "/app.js" in res.text


def test_favicon_is_available(client):
    res = client.get("/favicon.ico")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
