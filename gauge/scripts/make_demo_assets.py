"""Generate the offline video-gauge demo assets.

Produces, under platform/app/static/video-gauge/:
- simulated-gauge.jpg / simulated-annotated.jpg / simulated.json
  A clearly labelled synthetic gauge frame, recognized by the real
  recognizer (not a manual number).
- demo-camera.mp4
  A recognition-process animation assembled from frames of the real
  sample photo.  It is a composed demo video, not live footage.

Run from gauge/:  ../.venv/bin/python scripts/make_demo_assets.py
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT.parent / "platform" / "app" / "static" / "video-gauge"
FONT = "/System/Library/Fonts/Hiragino Sans GB.ttc"
FONT_ASCII = "/System/Library/Fonts/Supplemental/Arial.ttf"

sys.path.insert(0, str(ROOT))
from recognizer import analyze, annotate  # noqa: E402

WATER_LEVEL_M = 0.72
W, H = 1600, 1200
STAFF_X0, STAFF_X1 = 660, 920
TOP_LABEL_Y = 200
PX_PER_0M1 = 120


def label_y(value: float) -> int:
    return int(round(TOP_LABEL_Y + (1.1 - value) / 0.1 * PX_PER_0M1))


def draw_scene() -> Image.Image:
    rng = np.random.default_rng(7)
    # Concrete / rock bank with a little texture so the frame is not flat.
    base = np.zeros((H, W, 3), dtype=np.float32)
    for row in range(H):
        shade = 86 + 26 * (row / H)
        base[row, :, :] = (shade * 0.86, shade * 0.82, shade * 0.74)
    noise = rng.normal(0, 9, (H, W, 1))
    base = np.clip(base + noise, 0, 255).astype(np.uint8)
    image = Image.fromarray(base)
    draw = ImageDraw.Draw(image)

    # Gauge plate.
    # A concrete spillway wall behind the staff.
    draw.rectangle((520, 0, 1120, H), fill=(122, 118, 108))
    draw.rectangle((STAFF_X0 - 20, 60, STAFF_X1 + 20, 1140), fill=(196, 194, 186))
    draw.rectangle((STAFF_X0, 70, STAFF_X1, 1130), fill=(247, 246, 240))
    draw.rectangle((STAFF_X0, 70, STAFF_X1, 1130), outline=(150, 148, 140), width=3)
    label_font = ImageFont.truetype(FONT_ASCII, 46)
    # Vertical spine of the E-shaped staff.
    draw.rectangle((700, label_y(1.15), 714, 1130), fill=(18, 22, 26))
    for index in range(8):
        value = round(1.1 - index * 0.1, 1)
        y = label_y(value)
        draw.line((714, y, 812, y), fill=(18, 22, 26), width=10)
        for offset in (24, 48, 72, 96):
            draw.line((714, y + offset, 786 if offset in (24, 72) else 800, y + offset), fill=(18, 22, 26), width=7)
        draw.text((STAFF_X1 - 34, y - 30), f"{value:.1f}", font=label_font, fill=(16, 20, 24), anchor="ra")
    draw.text((STAFF_X1 - 70, 92), "m", font=ImageFont.truetype(FONT_ASCII, 34), fill=(20, 24, 28))

    # Water surface; everything below it hides the plate, as in the field.
    water_y = label_y(WATER_LEVEL_M)
    water = Image.new("RGB", (W, H - water_y), (92, 118, 124))
    water_draw = ImageDraw.Draw(water)
    for offset in range(6, H - water_y, 26):
        water_draw.line((0, offset, W, offset + 3), fill=(108, 136, 142), width=3)
    image.paste(water, (0, water_y))
    draw.rectangle((0, water_y - 3, W, water_y + 3), fill=(226, 231, 226))

    # Demonstration watermark, so this frame is never mistaken for a site photo.
    font = ImageFont.truetype(FONT, 40)
    draw.rectangle((28, 28, 470, 100), fill=(18, 36, 46))
    draw.text((50, 40), "模拟演示画面 · 非现场", font=font, fill=(235, 245, 247))
    draw.text((50, 1080), "溢洪道水尺 · 合成样图", font=ImageFont.truetype(FONT, 32), fill=(40, 46, 50))
    return image


def build_simulated() -> None:
    STATIC.mkdir(parents=True, exist_ok=True)
    image = draw_scene()
    rgb = np.array(image)
    result = analyze(rgb)
    if result["status"] != "estimated":
        raise SystemExit(f"synthetic frame was not readable: {result['reason']}")
    if abs(float(result["level_m"]) - WATER_LEVEL_M) > 0.03:
        raise SystemExit(f"synthetic frame read {result['level_m']} m, expected {WATER_LEVEL_M} m")
    image.save(STATIC / "simulated-gauge.jpg", "JPEG", quality=86, optimize=True, progressive=True)
    marked = annotate(rgb, result)
    Image.fromarray(marked).save(STATIC / "simulated-annotated.jpg", "JPEG", quality=84, optimize=True, progressive=True)
    payload = {
        "sample_id": "simulated",
        "source": "gauge/scripts/make_demo_assets.py",
        "status": result["status"],
        "level_m": result["level_m"],
        "method": result["method"],
        "elapsed_s": result["elapsed_s"],
        "anchors_count": len(result.get("anchors") or []),
        "scale_fit_error_m": result.get("scale_fit_error_m"),
        "waterline_y": (result.get("waterline") or {}).get("y"),
        "reason": result["reason"],
        "unit_note": result.get("unit_note", ""),
        "image_size": result["image_size"],
    }
    (STATIC / "simulated.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("simulated:", payload["level_m"], "m", payload["anchors_count"], "anchors")


def build_video() -> None:
    source = Image.open(ROOT / "摄像头图1.jpg").convert("RGB")
    result = analyze(np.array(source))
    marked = Image.fromarray(annotate(np.array(source), result))
    # 16:9 crop that keeps the 1.1 label, the waterline and the river.
    box = (100, 120, 1567, 945)
    base = source.crop(box).resize((1280, 720), Image.LANCZOS)
    annotated = marked.crop(box).resize((1280, 720), Image.LANCZOS)
    reading = f"{float(result['level_m']):.3f} m" if result.get("level_m") is not None else "未出数"
    frames_dir = Path("/tmp/vg-demo-frames")
    if frames_dir.exists():
        shutil.rmtree(frames_dir)
    frames_dir.mkdir(parents=True)
    title_font = ImageFont.truetype(FONT, 30)
    small_font = ImageFont.truetype(FONT, 22)
    reading_font = ImageFont.truetype(FONT_ASCII, 46)
    total = 8 * 24
    for index in range(total):
        t = index / 24
        zoom = 1.0 + 0.06 * min(1.0, t / 8)
        frame = annotated if t >= 2.2 else base
        width, height = frame.size
        crop_w, crop_h = int(width / zoom), int(height / zoom)
        left = (width - crop_w) // 2
        top = int((height - crop_h) * 0.35)
        frame = frame.crop((left, top, left + crop_w, top + crop_h)).resize((1280, 720), Image.LANCZOS)
        draw = ImageDraw.Draw(frame, "RGBA")

        # Scan band during the first two seconds.
        if t < 2.2:
            scan_y = int(40 + (t / 2.2) * 600)
            draw.rectangle((0, max(0, scan_y - 26), 1280, scan_y), fill=(120, 220, 220, 58))
            draw.line((0, scan_y, 1280, scan_y), fill=(120, 230, 230, 210), width=3)
            draw.text((44, 640), "正在识别刻度与水线…", font=small_font, fill=(240, 250, 250, 235))
        else:
            # Reading badge fades in next to the waterline.
            alpha = int(min(1.0, (t - 2.2) / 0.8) * 235)
            draw.rectangle((760, 520, 1180, 660), fill=(8, 34, 44, alpha))
            draw.text((786, 534), "候选尺面读数", font=small_font, fill=(190, 225, 230, alpha))
            draw.text((782, 566), reading, font=reading_font, fill=(245, 252, 252, alpha))
            draw.text((786, 620), f"刻度锚点 {len(result.get('anchors') or [])} 个 · 单帧候选", font=small_font, fill=(190, 225, 230, alpha))

        draw.rectangle((24, 24, 486, 76), fill=(8, 28, 36, 210))
        draw.text((42, 33), "合成演示视频 · 非现场直播", font=title_font, fill=(236, 246, 247, 240))
        draw.text((1000, 664), f"{t:04.1f}s", font=small_font, fill=(238, 248, 248, 210))
        frame.save(frames_dir / f"frame_{index:04d}.png")

    target = STATIC / "demo-camera.mp4"
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error", "-framerate", "24",
            "-i", str(frames_dir / "frame_%04d.png"),
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "25",
            "-movflags", "+faststart", str(target),
        ],
        check=True,
    )
    print("video:", target, target.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    build_simulated()
    build_video()
