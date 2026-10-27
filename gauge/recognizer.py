"""Single-frame water-level reader. No site coordinates or sample-specific
readings are stored in this module.

Pipeline: find bright/yellow gauge plates -> OCR labels (cascade upscale for
small/far gauges) -> infer the unit from printed tokens (integer scales
without an explicit m/cm/dm/ft token are refused rather than guessed) -> fit
a 1-D projective model y=(a*v+b)/(c*v+1) so mild perspective is tolerated ->
scan the whole plate for the water contact using a white-surface drop plus a
water-colour prior. Multi-pole scenes pick the strongest proposal. This is a
heuristic prototype, not a validated measurement product.
"""
from functools import lru_cache
import re
import time

import cv2
import numpy as np
from rapidocr_onnxruntime import RapidOCR


@lru_cache(maxsize=1)
def get_ocr():
    return RapidOCR(intra_op_num_threads=2, inter_op_num_threads=2)


LABEL_RE = re.compile(r"^(\d{1,3})(?:\.(\d{1,2}))?$")
UNIT_FACTORS = {"mm": 0.001, "cm": 0.01, "dm": 0.1, "m": 1.0, "ft": 0.3048}


def prepare(image):
    if image.ndim != 3 or image.shape[2] != 3 or min(image.shape[:2]) < 80:
        raise ValueError("请提供宽高至少 80 像素的 RGB 图片")
    longest = max(image.shape[:2])
    if longest < 900:
        scale = 900 / longest
        return cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    ratio = min(1.0, 1600 / longest)
    return cv2.resize(image, None, fx=ratio, fy=ratio) if ratio < 1 else image.copy()


def _collect_regions(mask, strict, gray=None):
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    height, width = mask.shape
    min_h, min_w, min_ratio, min_area = ((120, 30, 1.2, 0.002) if strict else (70, 20, 0.95, 0.0008))
    regions = []
    for label in range(1, count):
        x, y, w, h, area = map(int, stats[label])
        if h > min_h and w > min_w and h / max(w, 1) > min_ratio and area > height * width * min_area:
            if w > 0.7 * width and h > 0.7 * height:
                continue  # a background-sized blob is scenery, not a gauge
            if gray is not None and float((gray[y:y + h, x:x + w] < 100).mean()) < 0.02:
                continue  # sky or glare has no dark ticks or digits at all
            regions.append({"label": label, "box": [x, y, w, h], "area": area})
    return sorted(regions, key=lambda r: -r["area"])[:6], labels


def gauge_regions(rgb):
    """Candidate gauge plate regions from several detection tiers (white
    strict/permissive/relaxed plus yellow), deduplicated by overlap. Each
    candidate keeps the component labels of its own tier so edges can be
    traced on the same mask that found it. The returned surface is the
    permissive one, used later for the water-contact profile."""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    H = rgb.shape[0]
    hue, sat, val = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    yellow = ((hue >= 14) & (hue <= 33) & (sat > 100) & (val > 110)).astype(np.uint8)
    # Horizontal strokes (yellow cm rules, E patterns) cut the plate into
    # slices; close vertically so region detection sees one component.
    kernel_v = np.ones((max(31, int(0.06 * H)) | 1, 1), np.uint8)
    yellow_closed = cv2.morphologyEx(yellow, cv2.MORPH_CLOSE, kernel_v)
    surface = (((sat < 95) & (val > 165)) | yellow_closed).astype(np.uint8)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    tiers = ((((sat < 80) & (val > 212)).astype(np.uint8), True),
             (yellow_closed, True),
             (((sat < 95) & (val > 165)).astype(np.uint8), True),
             (((sat < 120) & (val > 135)).astype(np.uint8), False))
    candidates, kept_boxes = [], []
    for mask, strict in tiers:
        if not mask.any():
            continue
        for variant in (mask, cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel_v)):
            regions, labels = _collect_regions(variant, strict=strict, gray=gray)
            for region in regions:
                if any(_iou(region["box"], kept) > 0.5 for kept in kept_boxes):
                    continue
                kept_boxes.append(region["box"])
                region["_labels"] = labels
                candidates.append(region)
        if len(candidates) >= 6:
            break
    if not candidates:
        candidates = stroke_band_regions(rgb, gray)
    return candidates[:6], surface


def _iou(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    x1, y1 = max(ax, bx), max(ay, by)
    x2, y2 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    if x2 <= x1 or y2 <= y1:
        return 0.0
    inter = (x2 - x1) * (y2 - y1)
    return inter / float(aw * ah + bw * bh - inter)


def _harvest(rows, scale, left, top, plate_w, anchors, tokens, raw_texts):
    """Fold one OCR pass into the anchor/token sets (dedupe by value+position)."""
    for box, text, score in rows or []:
        clean = text.strip().replace(",", ".").replace("，", "").replace(" ", "").rstrip(".")
        raw_texts.append(clean)
        upper = clean.upper()
        for unit in ("MM", "CM", "DM", "FT", "M"):
            if upper == unit:
                tokens.add(unit.lower())
        for unit in ("CM", "DM", "FT"):
            if unit in upper and len(upper) <= 5:
                tokens.add(unit.lower())
        if upper.endswith("M") and not upper.endswith(("MM", "CM", "DM")) and len(upper) <= 5:
            tokens.add("m")
        match = LABEL_RE.match(clean)
        if not match or score < 0.8:
            continue
        whole, frac = match.groups()
        value = float(f"{whole}.{frac}") if frac is not None else float(whole)
        is_integer = frac is None
        # "0.3" OCR'd with a lost dot reads as "03"; a real integer label
        # never starts with zero, so reinterpret it as a decimal.
        if is_integer and len(whole) == 2 and whole.startswith("0"):
            value = value / 10.0
            is_integer = False
        points = np.asarray(box, dtype=float) / scale + [left, top]
        box_h = float(np.ptp(points[:, 1]))
        box_w = float(np.ptp(points[:, 0]))
        if box_h > plate_w * 0.9 or box_w > plate_w * 0.95 or box_h < 6:
            continue
        item = {"value": value, "text": clean, "ocr_score": float(score),
                "box": points.tolist(), "y": float(points[:, 1].max()),
                "is_integer": is_integer}
        duplicate = next((a for a in anchors if a["value"] == item["value"]
                          and abs(a["y"] - item["y"]) < max(8, box_h)), None)
        if duplicate is None:
            anchors.append(item)
        elif item["ocr_score"] > duplicate["ocr_score"]:
            anchors[anchors.index(duplicate)] = item


def read_labels(rgb, region):
    """OCR the label strip; small strips are upscaled first. Returns anchors,
    unit tokens seen anywhere on the plate, and the raw OCR texts."""
    x, y, w, h = region["box"]
    left, right = max(0, x - 8), min(rgb.shape[1], x + w + 8)
    strip = rgb[y:y + h, left:right]
    if w >= 140:
        scales = [1.0]
    elif w >= 70:
        scales = [1.0, 2.0]
    else:
        scales = [1.0, 2.0, 4.0]
    anchors, tokens, raw_texts = [], set(), []
    for scale in scales:
        plate = cv2.resize(strip, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC) if scale != 1 else strip
        rows, _ = get_ocr()(cv2.cvtColor(plate, cv2.COLOR_RGB2BGR))
        _harvest(rows, scale, left, y, w, anchors, tokens, raw_texts)
    if len(anchors) < 3 and w < 140:
        # Contrast-enhanced second chance helps small far-field digits.
        for scale in scales[-2:]:
            plate = cv2.resize(strip, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
            gray = cv2.cvtColor(plate, cv2.COLOR_RGB2GRAY)
            enhanced = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gray)
            rows, _ = get_ocr()(enhanced)
            _harvest(rows, scale, left, y, w, anchors, tokens, raw_texts)
    if anchors and all(a["is_integer"] for a in anchors) and not (tokens & {"m", "cm", "mm", "dm", "ft"}):
        # The unit is printed near the plate top; give it a dedicated
        # high-magnification pass before refusing an integer scale.
        head = strip[:max(40, int(strip.shape[0] * 0.35))]
        head = cv2.resize(head, None, fx=4.0, fy=4.0, interpolation=cv2.INTER_CUBIC)
        rows, _ = get_ocr()(cv2.cvtColor(head, cv2.COLOR_RGB2BGR))
        _harvest(rows, 4.0, left, y, w, anchors, tokens, raw_texts)
    return sorted(anchors, key=lambda a: a["y"]), tokens, raw_texts


def infer_unit(anchors, tokens):
    """Unit must be evidenced: a printed token (substring only for the
    unambiguous cm/dm/ft) or decimal labels (the E-type decimal-metre
    convention). Bare integer scales stay unreadable."""
    has_decimal = any(not a["is_integer"] for a in anchors)
    for unit in ("ft", "cm", "dm"):
        if unit in tokens:
            return unit
    if has_decimal:
        return "m"
    return None


def model_v(theta, y):
    a, b, c = theta
    denom = c * y - a
    if abs(denom) < 1e-9:
        return None
    return (b - y) / denom


def model_v_array(theta, ys):
    a, b, c = theta
    ys = np.asarray(ys, dtype=float)
    denom = c * ys - a
    safe = np.where(np.abs(denom) > 1e-9, denom, 1.0)
    return np.where(np.abs(denom) > 1e-9, (b - ys) / safe, np.nan)


def fit_scale(anchors):
    """Fit y=(a*v+b)/(c*v+1) over consistent anchors (RANSAC over triples,
    refit on inliers). Tolerates mild perspective, rejects inconsistent OCR."""
    if len(anchors) < 3:
        return None
    ys = np.array([a["y"] for a in anchors])
    vs = np.array([a["value"] for a in anchors])
    median_gap = float(np.median(np.abs(np.diff(vs))))
    tol = max(0.02, 0.015 * median_gap)

    def theta_from(index):
        rows = np.asarray([[vs[i], 1.0, -ys[i] * vs[i]] for i in index])
        theta, *_ = np.linalg.lstsq(rows, ys[list(index)], rcond=None)
        return theta

    def inlier_mask(theta):
        return np.abs(model_v_array(theta, ys) - vs) < tol

    n = len(anchors)
    triples = [(i, j, k) for i in range(n) for j in range(i + 1, n) for k in range(j + 1, n)]
    if len(triples) > 80:
        triples = triples[::max(1, len(triples) // 80)]
    best_idx, best_count = None, 0
    for triple in triples:
        mask = inlier_mask(theta_from(triple))
        count = int(mask.sum())
        if count > best_count:
            best_idx, best_count = np.flatnonzero(mask), count
    if best_idx is None or best_count < 3:
        return None
    theta = theta_from(best_idx)
    for _ in range(2):
        mask = inlier_mask(theta)
        if int(mask.sum()) < 3:
            return None
        idx = np.flatnonzero(mask)
        if np.array_equal(idx, best_idx):
            break
        best_idx = idx
        theta = theta_from(idx)
    mask = inlier_mask(theta)
    if int(mask.sum()) < 3:
        return None
    subset = [a for a, keep in zip(anchors, mask) if keep]
    values = [a["value"] for a in subset]
    if len(set(values)) != len(values):
        return None
    order = np.argsort([a["y"] for a in subset])
    if not np.all(np.diff(np.asarray(values)[order]) < 0):
        return None
    a, b, c = theta
    span = np.linspace(min(values) - 2 * median_gap, max(values) + 0.5 * median_gap, 40)
    if np.any(np.abs(c * span + 1) < 1e-6):
        return None
    residual = float(np.max(np.abs(model_v_array(theta, [a_["y"] for a_ in subset]) - np.asarray(values))))
    if residual > tol:
        return None
    return {"anchors": subset, "theta": theta, "median_gap": median_gap, "residual": residual}


def stroke_band_regions(rgb, gray):
    """Fallback when no mask tier isolates the plate (e.g. blow-out sky
    connects everything): gauges are vertical bands of periodic dark strokes
    on a bright plate, which column/row dark-density exposes directly."""
    H, W = gray.shape
    dark = (gray < 110).astype(np.float32)
    col_density = cv2.blur(dark, (1, 31)).mean(axis=0)
    col_density = np.convolve(col_density, np.ones(9) / 9, mode="same")
    bands, start = [], None
    for x in range(W):
        if col_density[x] > 0.07 and start is None:
            start = x
        elif col_density[x] <= 0.07 and start is not None:
            if x - start >= 18:
                bands.append((start, x))
            start = None
    if start is not None and W - start >= 18:
        bands.append((start, W))
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    regions = []
    for x1, x2 in bands:
        row_density = cv2.blur(dark[:, x1:x2], (1, 9)).mean(axis=1)
        rows = np.flatnonzero(row_density > 0.015)
        if len(rows) < 120:
            continue
        top, bottom = int(rows[0]), int(rows[-1])
        if bottom - top < 120:
            continue
        band = dark[top:bottom, x1:x2]
        stroke_rows = float((band.mean(axis=1) > 0.25).mean())
        if stroke_rows < 0.12:
            continue
        band_val = hsv[top:bottom, x1:x2, 2]
        bright = band_val[band < 0.5]
        if not bright.size or float(np.median(bright)) < 140:
            continue  # dark foliage, not a bright plate with ticks
        # Widen into adjacent bright columns (within the stroke span) so the
        # printed numbers, often beside the ticks, join the strip.
        col_val = hsv[top:bottom, :, 2]
        guard = (x2 - x1)  # never widen further than the band's own width
        moved = 0
        while x1 > 0 and moved < guard and col_val[:, x1 - 1].mean() > 150:
            x1 -= 1
            moved += 1
        moved = 0
        while x2 < W - 1 and moved < guard and col_val[:, x2 + 1].mean() > 150:
            x2 += 1
            moved += 1
        regions.append({"label": -1, "box": [int(x1), top, int(x2 - x1), bottom - top],
                        "area": int(band.sum()), "_labels": None})
    return sorted(regions, key=lambda r: -r["area"])[:6]


def gauge_edges(region, labels):
    x, y, w, h = region["box"]
    if region.get("_labels") is None:
        # Stroke-band fallback: the band bounds are the plate edges.
        return [np.array([0.0, x + w * 0.04]), np.array([0.0, x + w * 0.96])]
    x, y, w, h = region["box"]
    rows, lefts, rights = [], [], []
    for row in range(y + 2, min(y + h, labels.shape[0] - 1), 3):
        columns = np.flatnonzero(labels[row, x:x + w] == region["label"])
        if len(columns) > w * 0.3:
            rows.append(row)
            lefts.append(x + columns[0])
            rights.append(x + columns[-1])
    if len(rows) < 6:
        return None
    rows = np.asarray(rows)
    fits = []
    for samples in (np.asarray(lefts), np.asarray(rights)):
        fit = np.polyfit(rows, samples, 1)
        keep = np.abs(np.polyval(fit, rows) - samples) < max(4, w * 0.1)
        if int(keep.sum()) >= 5:
            fit = np.polyfit(rows[keep], samples[keep], 1)
        fits.append(fit)
    return fits


def align_ticks(rgb, anchors, edges):
    """Optional refinement: snap each label to the bottom of its long stroke.
    Kept only when most strokes are found, so a bad snap never breaks a valid
    numeric fit."""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    gap_px = float(np.median(np.diff([a["y"] for a in anchors])))
    half = max(5.0, 0.22 * gap_px)
    aligned, found = [], 0
    for anchor in anchors:
        expected = anchor["y"]
        l, r = [float(np.polyval(edge, expected)) for edge in edges]
        label_x = float(np.mean(np.asarray(anchor["box"])[:, 0]))
        mid = (l + r) / 2
        if label_x > mid:
            x1, x2 = int(l + (r - l) * 0.06), int(mid - (r - l) * 0.04)
        else:
            x1, x2 = int(mid + (r - l) * 0.04), int(r - (r - l) * 0.06)
        lo = max(0, int(expected - half * 1.2))
        hi = min(gray.shape[0], int(expected + half * 0.8))
        dark = (gray[lo:hi, max(0, x1):max(x1 + 4, x2)] < 110).mean(axis=1)
        out = dict(anchor)
        if dark.size and dark.max() > 0.5:
            band = np.flatnonzero(dark >= 0.5)
            stroke_bottom = float(lo + band.max())
            if abs(stroke_bottom - expected) <= half * 1.15:
                out["y"] = stroke_bottom
                found += 1
        aligned.append(out)
    return aligned if found >= max(3, int(0.6 * len(anchors))) else anchors


def water_prior(rgb, region, edges):
    """Median colour of open water: prefer the image's bottom band away from
    the plate columns, then the band just below the plate, then its side."""
    x, y, w, h = region["box"]
    H, W = rgb.shape[:2]
    l, r = [float(np.polyval(edge, y + h - 1)) for edge in edges]
    band_top = int(H * 0.88)
    if band_top < y + h:
        band_top = min(H - 1, y + h + 5)
    samples = []

    def add(pixels, minimum):
        pixels = pixels[pixels.mean(axis=1) > 15]  # ignore letterbox borders
        if len(pixels) >= minimum:
            samples.append(pixels)

    # Open water first (bottom band away from the plate): a dry plate on a
    # bank must not sample the bank below its own foot as "water".
    left_block = rgb[band_top:H, 0:max(0, int(l - w))]
    right_block = rgb[band_top:H, min(W, int(r + w)):W]
    for block in (left_block, right_block):
        if block.size and block.shape[0] >= 8:
            add(block.reshape(-1, 3), 200)
    if not samples:
        below = rgb[min(H - 1, y + h + 5):min(H, y + h + 40), max(0, int(l - w)):min(W, int(r + w))]
        if below.size:
            add(below.reshape(-1, 3), 100)
    if not samples:
        side = rgb[min(H - 1, y + int(h * 0.85)), max(0, int(l) - 40):max(1, int(l) - 4)]
        if side.size:
            add(side.reshape(-1, 3), 20)
    if not samples:
        return None
    return np.median(np.concatenate(samples), axis=0)


def _smooth(profile):
    return np.convolve(profile, np.ones(3) / 3, mode="same")


def _open_water_fraction(rgb, prior, row, run, depth, plate_span=None):
    """Share of pixels just below `row` that look like open water, sampled
    OUTSIDE the plate's neighbourhood (the pillar behind a close-up plate
    must not drag the fraction down); falls back to full width."""
    H, W = rgb.shape[:2]
    band = None
    if plate_span is not None:
        l, r, w = plate_span
        left_block = rgb[min(H - 1, row + run):min(H, row + run + depth), 0:max(0, int(l - 2 * w))]
        right_block = rgb[min(H - 1, row + run):min(H, row + run + depth), min(W, int(r + 2 * w)):]
        blocks = [b for b in (left_block, right_block) if b.size and b.shape[1] >= 30]
        if blocks:
            band = np.concatenate([b.reshape(-1, 3) for b in blocks])
    if band is None:
        band = rgb[min(H - 1, row + run):min(H, row + run + depth)].reshape(-1, 3)
    if not band.size:
        return 0.0
    flat = band.astype(np.int32)
    if prior is not None:
        close = np.linalg.norm(flat - prior[None, :], axis=1) < 35
    else:
        close = np.zeros(len(flat), dtype=bool)
    return float(np.mean(close | (flat.mean(axis=1) < 90)))


def _plate_colour(rgb, region):
    """Median colour of the bright upper part of the plate (above any water)."""
    x, y, w, h = region["box"]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    band = rgb[y:y + max(20, h // 3), x:x + w].reshape(-1, 3)
    band_gray = gray[y:y + max(20, h // 3), x:x + w].reshape(-1)
    bright = band[band_gray >= 100]
    if not len(bright):
        return None
    return np.median(bright.astype(np.int32), axis=0)


def water_contact(rgb, surface, region, edges, median_gap_px, plate_colour=None, y_top=None):
    """Scan the whole plate (plus a margin below) for the row where the plate
    stops looking like the dry plate and the colour matches open water.

    Two complementary planes are scanned and their candidate pools merged:
    the plate-colour plane adapts to dim/tinted plates, the white-surface
    plane still fires when a water reflection keeps the plate colours going
    below the contact. Among strong candidates the LOWEST row wins: the
    waterline is the lowest white-to-non-white boundary on the plate, while
    old wet stains and shadows on the wall sit higher. The scan starts at the
    topmost numeric anchor (y_top): boundaries above it (sky, plate header)
    are not measurable waterlines."""
    H, W = rgb.shape[:2]
    x, y, w, h = region["box"]
    run = max(4, int(0.1 * median_gap_px))
    start = max(0, y + 2)
    if y_top is not None:
        start = max(0, int(y_top - 0.3 * median_gap_px))
    like = None
    if plate_colour is not None:
        diff = rgb.astype(np.int32) - plate_colour[None, None, :]
        like = (np.sqrt((diff ** 2).sum(axis=2)) < 60).astype(np.uint8)
    planes = [(like if like is not None else surface), surface]
    prior = water_prior(rgb, region, edges)
    candidates = []
    for plane in planes:
        profile, colours, rows_out = [], [], []
        for row in range(start, min(H - 2, y + h + run + 20)):
            l, r = [float(np.polyval(edge, row)) for edge in edges]
            margin = (r - l) * 0.12
            left, right = int(l + margin), int(r - margin)
            if right - left < 6:
                continue
            profile.append(float(plane[row, left:right].mean()))
            colours.append(rgb[row, left:right].reshape(-1, 3).mean(axis=0))
            rows_out.append(row)
        if len(profile) < run * 4:
            continue
        profile = _smooth(np.asarray(profile))
        colours = np.asarray(colours)
        for k in range(run, len(profile) - run):
            before = float(profile[k - run:k].mean())
            after = float(profile[k:k + run].mean())
            if before < 0.5 or after > 0.5 or before - after < 0.22:
                continue
            row = rows_out[k]
            l, r = [float(np.polyval(edge, row)) for edge in edges]
            margin = (r - l) * 0.12
            left, right = int(l + margin), int(r - margin)
            third = max(4, (right - left) // 3)
            drops = []
            for part in range(3):
                above = plane[max(0, row - run):row, left + part * third:left + (part + 1) * third]
                below = plane[row:min(H, row + run), left + part * third:left + (part + 1) * third]
                if above.size and below.size:
                    drops.append(float(above.mean()) - float(below.mean()))
            if sum(drop >= 0.18 for drop in drops) < 2:
                continue
            if prior is not None:
                colour_before = colours[max(0, k - run):k].mean(axis=0)
                colour_after = colours[k:k + run].mean(axis=0)
                if float(np.linalg.norm(colour_after - prior)) > float(np.linalg.norm(colour_before - prior)):
                    continue
            candidates.append((before - after, row))
    if not candidates:
        return None
    max_strength = max(strength for strength, _ in candidates)
    strong = [c for c in candidates if c[0] >= 0.6 * max_strength]
    strength, row = min(strong, key=lambda c: c[1])
    depth = max(10, int(median_gap_px * 0.3))
    l, r = [float(np.polyval(edge, row)) for edge in edges]
    fraction = _open_water_fraction(rgb, prior, row, run, depth,
                                    plate_span=(l, r, r - l))
    if fraction < 0.55:
        return None
    return {"y": row, "x1": l, "x2": r, "transition_strength": round(float(strength), 3),
            "open_water_fraction": round(fraction, 3)}


def analyze(image):
    started = time.perf_counter()
    rgb = prepare(image)
    regions, surface = gauge_regions(rgb)
    result = {"status": "unreadable", "level_m": None,
              "reason": "未找到清晰、连续的水尺尺面",
              "anchors": [], "regions": [r["box"] for r in regions], "waterline": None,
              "image_size": [rgb.shape[1], rgb.shape[0]],
              "unit_note": "小数刻度按米解释；整数刻度必须有 m/cm/dm/ft 标识；未核验高程基准",
              "method": "PP-OCRv4 + 单位推断 + 一维投影刻度映射 + 水色先验水线检测"}
    proposals = []
    best_failure = (-1, None)
    for region in regions:
        anchors, tokens, _ = read_labels(rgb, region)
        if len(anchors) > len(result["anchors"]):
            result["anchors"] = anchors
        report = len(anchors)

        def fail(message):
            nonlocal best_failure
            if report > best_failure[0]:
                best_failure = (report, message)

        unit = infer_unit(anchors, tokens)
        if unit is None:
            fail("整数刻度且尺面缺少 m/cm/dm/ft 标识，拒绝臆测单位")
            continue
        fit = fit_scale(anchors)
        if fit is None:
            fail("没有识别到至少三个相互一致的刻度锚点")
            continue
        edges = gauge_edges(region, region["_labels"])
        if edges is None:
            fail("无法稳定定位水尺边缘")
            continue
        aligned = align_ticks(rgb, fit["anchors"], edges)
        refit = fit_scale(aligned)
        use_fit, use_anchors = (refit, aligned) if refit else (fit, fit["anchors"])
        ys = [a["y"] for a in use_anchors]
        gap_px = float(np.median(np.diff(ys))) if len(ys) > 1 else 40.0
        contact = water_contact(rgb, surface, region, edges, gap_px,
                                plate_colour=_plate_colour(rgb, region),
                                y_top=min(ys))
        if contact is None:
            fail("识别到了刻度，但未找到稳定水线候选；可能是水面未接触尺面、遮挡或污渍干扰")
            continue
        value = model_v(use_fit["theta"], contact["y"])
        values = [a["value"] for a in use_anchors]
        gap = use_fit["median_gap"]
        if value is None or np.isnan(value) or value > max(values) + 0.3 * gap or value < min(values) - 1.2 * gap:
            fail("水线超出刻度可换算范围")
            continue
        theta = use_fit["theta"]
        proj = model_v_array(theta, ys) - np.asarray(values)
        proposals.append({
            "level_m": round(float(value) * UNIT_FACTORS[unit], 3),
            "unit": unit,
            "anchors": use_anchors, "waterline": contact, "gauge": region["box"],
            "scale_fit_error": round(float(np.max(np.abs(proj))), 4),
            "score": len(use_anchors) + 3 * min(1.0, contact["transition_strength"]),
        })
    if not proposals and best_failure[1]:
        result["reason"] = best_failure[1]
    if proposals:
        best = max(proposals, key=lambda p: p["score"])
        result.update(best)
        result["regions"] = [best["gauge"]]
        result.pop("gauge")
        result["scale_fit_error_m"] = result.pop("scale_fit_error") * UNIT_FACTORS[best["unit"]]
        result["status"] = "estimated"
        if len(proposals) == 1:
            result["reason"] = "单帧参考读数；水线为视觉候选，尚未经现场精度验证"
        else:
            result["reason"] = f"多根尺产生候选，已自动选择水线最强的一根（{len(proposals)} 个候选）"
        result["unit_note"] = f"检测单位：{best['unit']}，读数已换算为米；未核验高程基准"
    result["elapsed_s"] = round(time.perf_counter() - started, 2)
    return result


def annotate(image, result):
    rgb = prepare(image)
    for box in result.get("regions", []):
        x, y, w, h = box
        cv2.rectangle(rgb, (x, y), (x + w, y + h), (63, 182, 238), 2)
    for anchor in result.get("anchors", []):
        points = np.asarray(anchor["box"], dtype=np.int32)
        cv2.polylines(rgb, [points], True, (56, 209, 157), 2)
        y = int(anchor["y"])
        cv2.putText(rgb, anchor["text"], (int(points[:, 0].min()), max(15, y - 48)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.5, (56, 209, 157), 2)
    waterline = result.get("waterline")
    if waterline and result.get("level_m") is not None:
        y = int(waterline["y"])
        cv2.line(rgb, (int(waterline["x1"] - 30), y), (int(waterline["x2"] + 30), y), (255, 91, 86), 3)
        cv2.putText(rgb, f"candidate {result['level_m']:.2f} m", (int(waterline["x2"] + 15), max(25, y - 10)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 91, 86), 2)
    return rgb
