"""Fetch files found with Commons MediaSearch; preserve attribution metadata."""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1] / "test_data" / "water_gauge"
TITLES = [
    "Water level gauge on the river.jpg",
    "Water level measurement gauge used to monitor the water levels.jpg",
    "Water level gauge, Wakefield Beck - geograph.org.uk - 2647934.jpg",
    "Water level gauge board - geograph.org.uk - 1050628.jpg",
    "Water level gauge board - geograph.org.uk - 867429.jpg",
    "Water level gauge, Traitor's Ford - geograph.org.uk - 3563876.jpg",
    "River Loxley Water Level Gauge, Hillsborough - geograph.org.uk - 1054778.jpg",
    "Water Level Gauge, River Teviot - geograph.org.uk - 1455303.jpg",
]


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "WaterGaugeDemoTest/1.0 (local educational evaluation)"})
    with urllib.request.urlopen(req, timeout=30) as response:
        return response.read()


def download(pair):
    i, title = pair
    params = {"action": "query", "format": "json", "titles": "File:" + title,
              "prop": "imageinfo", "iiprop": "url|extmetadata", "iiurlwidth": 1600}
    payload = json.loads(fetch("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(params)))
    info = next(iter(payload["query"]["pages"].values()))["imageinfo"][0]
    url = info.get("thumburl", info["url"])
    data = fetch(url)
    relative = f"real/commons_{i:02d}.jpg"
    (ROOT / relative).write_bytes(data)
    record = {"id": f"commons_{i:02d}", "path": relative, "kind": "public_real",
              "family": f"commons_{i:02d}", "condition": "original_public_photo",
              "truth_m": None, "expect": "unknown", "title": title,
              "source_page": info["descriptionurl"], "download_url": url,
              "original_url": info["url"], "sha256": hashlib.sha256(data).hexdigest(),
              "metadata": info.get("extmetadata", {})}
    print(f"Downloaded {record['id']}: {title}", flush=True)
    return record


if __name__ == "__main__":
    ROOT.joinpath("real").mkdir(parents=True, exist_ok=True)
    records, failures = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(download, pair): pair for pair in enumerate(TITLES, 1)}
        for future in concurrent.futures.as_completed(futures):
            pair = futures[future]
            try:
                records.append(future.result())
            except Exception as exc:
                failures.append({"title": pair[1], "error": str(exc)})
                print(f"Failed {pair[1]}: {exc}", flush=True)
    ROOT.joinpath("public_sources.json").write_text(json.dumps({"images": sorted(records, key=lambda r: r['id']),
                                                               "failures": failures}, ensure_ascii=False, indent=2))
