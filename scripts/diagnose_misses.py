"""Diagnostic dump for gen100 missed reads: intermediate pipeline values."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import recognizer as rz  # noqa: E402

OUT = ROOT / "test_data" / "water_gauge" / "gen100"


def diagnose(rgb, surface, region):
    info = {}
    anchors, tokens, raw = rz.read_labels(rgb, region)
    info["anchors"] = [(a["text"], round(a["y"])) for a in anchors]
    info["tokens"] = sorted(tokens)
    unit = rz.infer_unit(anchors, tokens)
    if unit is None:
        return info, "unit"
    fit = rz.fit_scale(anchors)
    if fit is None:
        return info, "fit"
    edges = rz.gauge_edges(region, region["_labels"])
    if edges is None:
        return info, "edges"
    aligned = rz.align_ticks(rgb, fit["anchors"], edges)
    refit = rz.fit_scale(aligned)
    use_fit, use_anchors = (refit, aligned) if refit else (fit, fit["anchors"])
    ys = [a["y"] for a in use_anchors]
    gap_px = float(np.median(np.diff(ys))) if len(ys) > 1 else 40.0
    colour = rz._plate_colour(rgb, region)
    prior = rz.water_prior(rgb, region, edges)
    contact = rz.water_contact(rgb, surface, region, edges, gap_px, plate_colour=colour)
    info["gap_px"] = round(gap_px, 1)
    info["prior"] = None if prior is None else [int(c) for c in prior]
    if contact is None:
        # manual candidate scan to see how far it gets
        x, y, w, h = region["box"]
        H = rgb.shape[0]
        run = max(4, int(0.1 * gap_px))
        like = None
        if colour is not None:
            diff = rgb.astype(np.int32) - colour[None, None, :]
            like = (np.sqrt((diff ** 2).sum(axis=2)) < 60).astype(np.uint8)
        counts = []
        for pl, name in ((like, "plate"), (surface, "surface")):
            prof, rows_out = [], []
            for row in range(max(0, y + 2), min(H - 2, y + h + run + 20)):
                l, r = [float(np.polyval(e, row)) for e in edges]
                m = (r - l) * 0.12
                left, right = int(l + m), int(r - m)
                if right - left < 6:
                    continue
                prof.append(float(pl[row, left:right].mean()))
                rows_out.append(row)
            if len(prof) < run * 4:
                counts.append((name, "short", len(prof)))
                continue
            prof = rz._smooth(np.asarray(prof))
            n = 0
            for k in range(run, len(prof) - run):
                before = float(prof[k - run:k].mean())
                after = float(prof[k:k + run].mean())
                if before >= 0.5 and after <= 0.5 and before - after >= 0.22:
                    n += 1
            counts.append((name, "cands", n, "maxwhite", round(float(max(prof)), 2), "minwhite", round(float(min(prof)), 2)))
        info["scan"] = counts
        return info, "waterline"
    value = rz.model_v(use_fit["theta"], contact["y"])
    values = [a["value"] for a in use_anchors]
    gap = use_fit["median_gap"]
    info["contact_y"] = round(contact["y"])
    info["value"] = None if value is None else round(float(value), 3)
    info["range"] = [round(min(values) - 1.2 * gap, 3), round(max(values) + 0.3 * gap, 3)]
    if value is None or np.isnan(value) or value > info["range"][1] or value < info["range"][0]:
        return info, "range"
    return info, "OK"


def main():
    rows = json.load(open(OUT / "results" / "rows.json"))
    misses = [r for r in rows if r["vlm_readable"] and r["status"] != "estimated"]
    print(f"{len(misses)} missed reads")
    for r in misses:
        path = OUT / "images" / f"{r['id']}.png"
        rgb = rz.prepare(np.asarray(Image.open(path).convert("RGB")))
        regions, surface = rz.gauge_regions(rgb)
        best = None
        for region in regions:
            info, stage = diagnose(rgb, surface, region)
            if stage == "OK":
                best = (region["box"], info, stage)
                break
            if best is None or len(info.get("anchors", [])) > len(best[1].get("anchors", [])):
                best = (region["box"], info, stage)
        box, info, stage = best
        print(f"{r['id']:30s} region={box} stage={stage} {json.dumps(info, ensure_ascii=False)[:220]}")


if __name__ == "__main__":
    main()
