"""10 万要素地图渲染基准：本地 Leaflet + Canvas renderer，不请求在线瓦片。

这是地图库容量测试，不是当前“一张图”页面的真实数据量；当前页面没有 10 万要素图层。
"""

from __future__ import annotations

import argparse
import gzip
import json
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PLATFORM = Path(__file__).resolve().parents[1]
LEAFLET = PLATFORM / "frontend" / "node_modules" / "leaflet" / "dist"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def build_features(count: int) -> dict:
    side = int(count**0.5) + 1
    features = []
    for index in range(count):
        row, col = divmod(index, side)
        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [round(119.6 + col * 0.002, 6), round(29.9 + row * 0.002, 6)],
                },
                "properties": {"id": index, "kind": "station"},
            }
        )
    return {"type": "FeatureCollection", "features": features}


def main() -> int:
    parser = argparse.ArgumentParser(description="10 万要素 Leaflet 渲染基准")
    parser.add_argument("--features", type=int, default=100_000)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    if not (LEAFLET / "leaflet.js").exists():
        print(f"缺少 Leaflet 资源：{LEAFLET}", file=sys.stderr)
        return 1

    work = Path(tempfile.mkdtemp(prefix="ros-gis-bench-"))
    shutil.copy2(LEAFLET / "leaflet.js", work / "leaflet.js")
    shutil.copy2(LEAFLET / "leaflet.css", work / "leaflet.css")
    features = build_features(args.features)
    data_path = work / "data.geojson"
    started = time.perf_counter()
    data_path.write_text(json.dumps(features, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    write_seconds = time.perf_counter() - started
    raw_bytes = data_path.stat().st_size
    started = time.perf_counter()
    gzip_bytes = len(gzip.compress(data_path.read_bytes(), 6))
    gzip_seconds = time.perf_counter() - started

    (work / "index.html").write_text(
        """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<link rel="stylesheet" href="leaflet.css">
<style>html,body,#map{height:100%;margin:0;background:#dcebf0}</style>
</head><body><div id="map"></div>
<script src="leaflet.js"></script>
<script>
const map = L.map('map', { preferCanvas: true, zoomControl: true }).setView([30.1, 119.9], 9);
const canvas = L.canvas({ padding: 0.5 });
const started = performance.now();
fetch('data.geojson').then((response) => response.json()).then((data) => {
  const parsed = performance.now();
  const layer = L.geoJSON(data, {
    renderer: canvas,
    pointToLayer: (_feature, latlng) => L.circleMarker(latlng, { radius: 2, stroke: false, fillOpacity: 0.55, fillColor: '#0f6b87' })
  }).addTo(map);
  const rendered = performance.now();
  window.__result = {
    features: data.features.length,
    parse_ms: Math.round(parsed - started),
    render_ms: Math.round(rendered - parsed),
    total_ms: Math.round(rendered - started),
    layers: layer.getLayers().length,
    heap_bytes: performance.memory ? performance.memory.usedJSHeapSize : null
  };
  window.__done = true;
}).catch((error) => {
  window.__result = { error: String(error) };
  window.__done = true;
});
</script></body></html>
""",
        encoding="utf-8",
    )

    port = free_port()
    server = subprocess.Popen(
        [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(work)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    result: dict = {}
    try:
        time.sleep(0.5)
        from playwright.sync_api import sync_playwright

        with sync_playwright() as playwright:
            try:
                browser = playwright.chromium.launch(headless=True)
            except Exception:
                browser = playwright.chromium.launch(headless=True, channel="chrome")
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded", timeout=30_000)
            page.wait_for_function("window.__done === true", timeout=300_000)
            result = page.evaluate("window.__result")
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)

    summary = {
        "features": args.features,
        "raw_bytes": raw_bytes,
        "raw_mb": round(raw_bytes / 1024 / 1024, 2),
        "gzip_bytes": gzip_bytes,
        "gzip_mb": round(gzip_bytes / 1024 / 1024, 2),
        "write_seconds": round(write_seconds, 3),
        "gzip_seconds": round(gzip_seconds, 3),
        "browser": result,
        "renderer": "Leaflet Canvas, circleMarker radius=2",
        "note": "合成点要素，用于地图库容量测试；不是当前一张图页面真实数据，也未做聚合优化。",
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
