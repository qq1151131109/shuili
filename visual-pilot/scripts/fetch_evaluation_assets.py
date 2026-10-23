#!/usr/bin/env python3
"""Fetch a small, checksummed CC0 material evaluation kit from Poly Haven."""
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
HEADERS = {"User-Agent": "wave-visual-research/1.0 (personal asset evaluation)"}


def get_json(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=40) as response:
        return json.load(response)


def fetch(asset, relative, entry):
    target = ROOT / "polyhaven" / asset / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        content = target.read_bytes()
    else:
        with urllib.request.urlopen(urllib.request.Request(entry["url"], headers=HEADERS), timeout=120) as response:
            content = response.read()
    digest = hashlib.md5(content).hexdigest()
    if len(content) != entry["size"] or digest != entry["md5"]:
        raise ValueError(f"Checksum or size mismatch: {asset}/{relative}")
    if not target.exists():
        target.write_bytes(content)
    print(f"VERIFIED {asset}/{relative}: {len(content)} bytes", flush=True)
    return {"asset": asset, "path": str(target.relative_to(ROOT)), "source": f"https://polyhaven.com/a/{asset}",
            "license": "CC0-1.0", "url": entry["url"], "bytes": len(content), "md5": digest}


def main():
    records = []
    for asset in ("concrete_panels", "rock_face", "forest_ground_04"):
        data = get_json(f"https://api.polyhaven.com/files/{asset}")
        for channel, fmt in (("Diffuse", "jpg"), ("nor_dx", "png"), ("Rough", "jpg")):
            entry = data[channel]["2k"][fmt]
            records.append(fetch(asset, entry["url"].rsplit("/", 1)[1], entry))
    asset = "kiara_3_morning"
    entry = get_json(f"https://api.polyhaven.com/files/{asset}")["hdri"]["2k"]["hdr"]
    records.append(fetch(asset, entry["url"].rsplit("/", 1)[1], entry))
    asset = "boulder_01"
    entry = get_json(f"https://api.polyhaven.com/files/{asset}")["fbx"]["2k"]["fbx"]
    records.append(fetch(asset, "boulder_01_2k.fbx", entry))
    for relative, texture in entry.get("include", {}).items():
        records.append(fetch(asset, relative, texture))
    (ROOT / "manifest.json").write_text(json.dumps({"license_source": "https://polyhaven.com/license", "files": records}, indent=2), encoding="utf-8")
    print(f"COMPLETE: {len(records)} files, {sum(r['bytes'] for r in records) / 2**20:.1f} MiB", flush=True)


if __name__ == "__main__":
    main()
