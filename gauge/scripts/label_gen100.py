"""Label the gen100 images with a vision model (via dmxapi chat completions).

The VLM reading is the evaluation ground truth for this AI-generated test
set. It is one annotator, not a field measurement; the report must say so.
"""
import argparse
import base64
import io
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import urllib.error
import urllib.request

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "test_data" / "water_gauge" / "gen100"
KEY_FILE = Path("/Users/shenglin/.agents/skills/gpt-image-2/config/api_key.txt")
_DEFAULT_MODEL = "gpt-4o-mini"
_model = {"name": _DEFAULT_MODEL}
_labels_dir = {"path": OUT / "labels"}


def MODEL_NAME():
    return _model["name"]


def MODEL_OUT():
    return _labels_dir["path"]

PROMPT = """你是水文监测标注员。看这张河道监控照片，完成:
1. 判断画面里是否有可辨认的水尺/刻度尺(尺面有数字或刻线)。
2. 若有,判断水面与尺面是否相交(能确定水面淹到尺上哪个位置)。
3. 若相交,读出水面接触处的尺面读数。注意:
   - 先看清尺面数字的排列方向(数值向上递增)和相邻数字的间隔;
   - 单位以尺面印刷为准(m/cm/dm/ft),最后换算成"米";
   - 水面在两数字之间时按刻度位置估读到 0.01 米;
   - 若水面没有接触尺面(尺子全干/悬空)或无法辨认,reading_m 填 null。
只输出 JSON,不要多余文字:
{"gauge_visible": true/false, "waterline_on_gauge": true/false, "reading_m": 数字或null, "unit": "m/cm/dm/ft/none", "confidence": 0到1, "note": "一句话说明"}"""


def api_key():
    key = KEY_FILE.read_text(encoding="utf-8").strip()
    if not key:
        raise SystemExit("no api key")
    return key


def compress(image_path, max_side=1024):
    with Image.open(image_path) as im:
        im = im.convert("RGB")
        scale = min(1.0, max_side / max(im.size))
        if scale < 1.0:
            im = im.resize((round(im.width * scale), round(im.height * scale)), Image.LANCZOS)
        buffer = io.BytesIO()
        im.save(buffer, format="JPEG", quality=88)
        return base64.b64encode(buffer.getvalue()).decode()


def label_one(path, retries=2):
    target = MODEL_OUT() / f"{path.stem}.json"
    if target.exists():
        return path.stem, "cached", None
    payload = {
        "model": MODEL_NAME(),
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url",
                 "image_url": {"url": f"data:image/jpeg;base64,{compress(path)}"}},
            ],
        }],
        "max_tokens": 2500,
        "temperature": 0,
    }
    req = urllib.request.Request(
        "https://www.dmxapi.cn/v1/chat/completions",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key()}"},
        method="POST")
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode())
            text = data["choices"][0]["message"]["content"].strip()
            match = re.search(r"\{.*\}", text, re.DOTALL)
            label = json.loads(match.group(0))
            label["reading_m"] = None if label.get("reading_m") in (None, "null") else float(label["reading_m"])
            label["confidence"] = float(label.get("confidence", 0))
            target.write_text(json.dumps(label, ensure_ascii=False, indent=2), encoding="utf-8")
            return path.stem, "ok", label
        except Exception as exc:  # noqa: BLE001 - retry any transient failure
            if attempt == retries:
                return path.stem, "failed", str(exc)[:150]
            time.sleep(3 * (attempt + 1))
    return path.stem, "failed", None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--model", default=_DEFAULT_MODEL)
    parser.add_argument("--labels-dir", default=None, help="output directory (default: labels/<auto>)")
    args = parser.parse_args()
    _model["name"] = args.model
    if args.labels_dir:
        _labels_dir["path"] = Path(args.labels_dir)
    else:
        _labels_dir["path"] = OUT / "labels" / args.model.replace("/", "_")
    _labels_dir["path"].mkdir(parents=True, exist_ok=True)
    images = sorted((OUT / "images").glob("*.png"))
    print(f"labelling {len(images)} images with {MODEL_NAME()}")
    ok = failed = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(label_one, path): path for path in images}
        for future in as_completed(futures):
            stem, status, info = future.result()
            if status == "failed":
                failed += 1
                print(f"FAIL {stem}: {info}", flush=True)
            elif status == "ok":
                ok += 1
                reading = info["reading_m"] if info else None
                print(f"[{ok + failed}] {stem}: {reading}", flush=True)
    print(f"done ok={ok} failed={failed}")


if __name__ == "__main__":
    main()
