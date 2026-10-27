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


def test_legacy_entry_is_removed(client):
    assert client.get("/legacy/").status_code == 404
    assert client.get("/app.js").status_code == 404


def test_favicon_is_available(client):
    res = client.get("/favicon.ico")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"


def test_video_gauge_sample_is_offline_and_available(client):
    res = client.get("/video-gauge/sample.json")
    assert res.status_code == 200
    payload = res.json()
    assert payload["sample_id"] == "gauge-camera-01"
    assert payload["level_m"] == 0.36
    assert payload["status"] == "estimated"
    assert payload["captured_at"] is None
    assert "曹家河" in payload["sample_location"]
    assert "离线样例" in payload["note"]
    assert "不是实时视频" in payload["note"]
    for path in (payload["original_image"], payload["annotated_image"]):
        image = client.get(path)
        assert image.status_code == 200
        assert image.headers["content-type"].startswith("image/")
        assert len(image.content) > 10_000
