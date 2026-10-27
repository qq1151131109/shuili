"""Deterministic test scenes with independently specified water levels.

These are software fixtures, not simulated field accuracy benchmarks.
"""
import io
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "test_data" / "water_gauge"
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
RNG = np.random.default_rng(20261013)


def scene(level=None, left=250, width=240, end=665, background=(90, 96, 84), integer=False):
    im = Image.new("RGB", (800, 720), background)
    d = ImageDraw.Draw(im)
    # A simple wall, measuring staff, and horizontal water surface.
    for y in range(0, 720, 80):
        d.line((0, y, 799, y), fill=(100, 104, 92), width=2)
    d.rectangle((left, 20, left + width, end), fill=(246, 246, 240))
    font = ImageFont.truetype(FONT, round(width * .1625))
    for i in range(6):
        y, value = 100 + i * 100, .9 - i * .1
        text = str(9 - i) if integer else f"{value:.1f}"
        d.text((left + width * .542, y - 8), text, font=font, fill=(12, 25, 42), anchor="ls")
        d.rectangle((left + 20, y - 5, left + width * .445, y), fill=(12, 25, 42))
        for offset in (20, 40, 60, 80):
            if y + offset <= end:
                d.rectangle((left + 20, y + offset - 4, left + width * .27, y + offset), fill=(12, 25, 42))
    if level is not None:
        water_y = round((1.0 - level) * 1000)
        d.rectangle((0, water_y, 799, 719), fill=(95, 118, 126))
        for y in range(water_y + 8, 720, 17):
            for x in range(0, 800, 100):
                d.line((x, y, x + 65, y + 2), fill=(109, 133, 140), width=2)
    return im


def variant(im, name):
    if name == "blur":
        return im.filter(ImageFilter.GaussianBlur(2.5))
    if name == "dim":
        return ImageEnhance.Brightness(im).enhance(.58)
    if name == "bright":
        return ImageEnhance.Brightness(im).enhance(1.3)
    if name == "noise":
        a = np.asarray(im).astype(float) + RNG.normal(0, 12, (*np.asarray(im).shape[:2], 1))
        return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
    if name == "tilt":
        return im.rotate(8, resample=Image.Resampling.BICUBIC, fillcolor=(90, 96, 84))
    if name == "perspective":
        matrix = cv2.getPerspectiveTransform(np.float32([[0, 0], [799, 0], [799, 719], [0, 719]]),
                                             np.float32([[100, 20], [700, 70], [799, 719], [0, 680]]))
        return Image.fromarray(cv2.warpPerspective(np.asarray(im), matrix, im.size, borderValue=(90, 96, 84)))
    if name == "glare":
        overlay = Image.new("RGBA", im.size)
        ImageDraw.Draw(overlay).polygon([(335, 0), (405, 0), (455, 720), (390, 720)], fill=(255, 255, 255, 185))
        return Image.alpha_composite(im.convert("RGBA"), overlay).convert("RGB")
    if name == "occlusion":
        out = im.copy()
        ImageDraw.Draw(out).rectangle((240, 145, 505, 235), fill=(66, 77, 57))
        return out
    if name == "jpeg":
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=15)
        buf.seek(0)
        return Image.open(buf).convert("RGB")
    return im.copy()


def generate():
    records = []
    def save(im, identity, kind, family, condition, truth=None, expect="unknown", **extra):
        path = f"{kind}/{identity}.jpg"
        (DATA / kind).mkdir(exist_ok=True, parents=True)
        im.save(DATA / path, quality=94)
        records.append({"id": identity, "path": path, "kind": kind, "family": family,
                        "condition": condition, "truth_m": truth, "expect": expect, **extra})

    for i, level in enumerate((.38, .46, .54, .62, .68)):
        # Different frame placement and staff widths; never used by recognizer.
        im = scene(level, left=(250, 190, 330, 250, 190)[i], width=(240, 260, 220, 240, 260)[i])
        for name in ("clean", "blur", "dim", "bright", "noise", "tilt", "perspective", "occlusion"):
            save(variant(im, name), f"synth_{i+1}_{name}", "synthetic", f"synth_level_{i+1}", name, level, "read_level")

    negatives = [("blank", Image.new("RGB", (800, 720), (180, 180, 180))),
                 ("plain_white_post", Image.new("RGB", (800, 720), (95, 118, 126))),
                 ("dry_staff_end", scene(end=640)),
                 ("dry_staff_full", scene(end=719)),
                 ("integer_units_unknown", scene(.46, integer=True)),
                 ("cropped_before_water", scene(.38).crop((0, 0, 800, 560))),
                 ("mud_band_without_water", scene(end=719)),
                 ("two_staffs_ambiguous", scene(.46, left=50, width=240))]
    ImageDraw.Draw(negatives[1][1]).rectangle((280, 30, 410, 580), fill="white")
    ImageDraw.Draw(negatives[6][1]).rectangle((245, 530, 495, 570), fill=(105, 105, 90))
    second = scene(.46, left=500, width=240)
    negatives[7][1].paste(second.crop((495, 0, 750, 720)), (495, 0))
    for name, im in negatives:
        save(im, "negative_" + name, "negative", name, name, expect="reject")

    for name, filename in (("camera", "摄像头图1.jpg"), ("pillars", "非摄像头图1.jpg")):
        with Image.open(ROOT / filename) as src:
            im = ImageOps.exif_transpose(src).convert("RGB")
        im.thumbnail((1600, 1600))
        for condition in ("original", "blur", "dim", "bright", "jpeg", "glare", "occlusion"):
            # Real-photo variants have unknown physical truth, including originals.
            output = variant(im, condition)
            if condition in ("glare", "occlusion"):
                # These coordinates only construct stress fixtures; they are never
                # passed to the recognizer. Cover the staff in the camera photo.
                w, h = im.size
                output = im.copy()
                if condition == "occlusion":
                    ImageDraw.Draw(output).rectangle((int(w*.30), int(h*.48), int(w*.47), int(h*.60)), fill=(66, 77, 57))
                else:
                    overlay = Image.new("RGBA", im.size)
                    ImageDraw.Draw(overlay).polygon([(int(w*.34), 0), (int(w*.40), 0),
                                                     (int(w*.46), h), (int(w*.38), h)], fill=(255, 255, 255, 185))
                    output = Image.alpha_composite(im.convert("RGBA"), overlay).convert("RGB")
            save(output, f"{name}_{condition}", "provided_real", name, condition,
                 source_file=filename, expect="unknown")
    public = DATA / "public_sources.json"
    if public.exists():
        records.extend(json.loads(public.read_text())["images"])
    DATA.joinpath("manifest.json").write_text(json.dumps(records, ensure_ascii=False, indent=2))
    print(f"Generated manifest with {len(records)} images.")


if __name__ == "__main__":
    generate()
