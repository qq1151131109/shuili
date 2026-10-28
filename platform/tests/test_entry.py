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


def test_console_entry_is_never_heuristically_cached(client):
    """入口 HTML 两个路径都必须 no-cache，否则发新版后旧 index 会挡住新构建。"""
    for path in ("/console/", "/console/index.html"):
        res = client.get(path)
        assert res.status_code == 200
        assert res.headers["cache-control"] == "no-cache, must-revalidate"


def test_legacy_entry_is_removed(client):
    assert client.get("/legacy/").status_code == 404
    assert client.get("/app.js").status_code == 404


def test_favicon_is_available(client):
    res = client.get("/favicon.ico")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"


def test_video_gauge_sample_assets_are_available(client):
    camera = client.get("/video-gauge/camera.json")
    assert camera.status_code == 200
    payload = camera.json()
    assert payload["sample_id"] == "camera"
    assert payload["status"] == "estimated"
    assert 0.33 <= payload["level_m"] <= 0.38
    assert payload["anchors_count"] >= 3
    assert payload["waterline_y"] is not None

    pillars = client.get("/video-gauge/pillars.json")
    assert pillars.status_code == 200
    refused = pillars.json()
    assert refused["status"] == "unreadable"
    assert refused["level_m"] is None
    assert "单位" in refused["reason"]

    assert client.get("/video-gauge/sample.json").status_code == 404
    for sample in ("camera", "pillars"):
        for kind in ("original", "annotated"):
            image = client.get(f"/video-gauge/{sample}-{kind}.jpg")
            assert image.status_code == 200
            assert image.headers["content-type"].startswith("image/")
            assert len(image.content) > 10_000
    for path in ("/video-gauge/simulated-gauge.jpg", "/video-gauge/simulated-annotated.jpg"):
        image = client.get(path)
        assert image.status_code == 200
        assert image.headers["content-type"].startswith("image/")
    video = client.get("/video-gauge/demo-camera.mp4")
    assert video.status_code == 200
    assert video.headers["content-type"] == "video/mp4"
    assert len(video.content) > 200_000
