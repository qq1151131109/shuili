"""No site coordinates or sample-specific readings are stored in this module.

Pretrained PP-OCRv4 locates decimal labels on bright staff gauges. Geometric
checks establish the scale; a brightness transition proposes the water contact.
This is a single-frame heuristic prototype, not a validated water segmentation
model. Decimal E-style staff labels are interpreted as metres by convention.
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


def prepare(image):
    if image.ndim != 3 or image.shape[2] != 3 or min(image.shape[:2]) < 80:
        raise ValueError("请提供宽高至少 80 像素的 RGB 图片")
    ratio = min(1.0, 1600 / max(image.shape[:2]))
    return cv2.resize(image, None, fx=ratio, fy=ratio) if ratio < 1 else image.copy()


def gauge_regions(rgb):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    white = ((hsv[:, :, 1] < 95) & (hsv[:, :, 2] > 165)).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(white)
    height, width = white.shape
    regions = []
    for label in range(1, count):
        x, y, w, h, area = map(int, stats[label])
        if h > 120 and w > 30 and h / w > 1.2 and area > height * width * 0.002:
            regions.append({"label": label, "box": [x, y, w, h], "area": area})
    return sorted(regions, key=lambda r: -r["area"])[:6], white, labels


def decimal_labels(rgb, region):
    x, y, w, h = region["box"]
    left, right = max(0, x - 8), min(rgb.shape[1], x + w + 8)
    found = []
    for top in range(y, y + h, max(40, w // 2)):
        bottom = min(top + w, y + h)
        if bottom - top < 30:
            continue
        crop = cv2.cvtColor(rgb[top:bottom, left:right], cv2.COLOR_RGB2BGR)
        rows, _ = get_ocr()(crop)
        for box, text, score in rows or []:
            text = text.strip().replace(",", ".").replace(" ", "")
            if not re.fullmatch(r"\d{1,2}\.\d{1,2}", text) or score < 0.85:
                continue
            points = np.asarray(box, dtype=float) + [left, top]
            bh = float(np.ptp(points[:, 1]))
            bw = float(np.ptp(points[:, 0]))
            if bh > w * 0.7 or bw > w * 0.85:
                continue
            item = {"value": float(text), "text": text, "ocr_score": float(score),
                    "box": points.tolist(), "y": float(points[:, 1].max())}
            # Overlapping strips often see the same label twice.
            duplicate = next((a for a in found if a["value"] == item["value"]
                              and abs(a["y"] - item["y"]) < bh), None)
            if duplicate is None:
                found.append(item)
            elif item["ocr_score"] > duplicate["ocr_score"]:
                found[found.index(duplicate)] = item
    return sorted(found, key=lambda a: a["y"])


def valid_scale(anchors):
    if len(anchors) < 3:
        return None
    ys = np.array([a["y"] for a in anchors])
    values = np.array([a["value"] for a in anchors])
    best = []
    for i in range(len(anchors)):
        for j in range(i + 1, len(anchors)):
            if ys[j] - ys[i] < 35 or values[i] <= values[j]:
                continue
            slope = (values[j] - values[i]) / (ys[j] - ys[i])
            predicted = values[i] + slope * (ys - ys[i])
            mask = np.abs(predicted - values) < 0.018
            subset = [a for a, keep in zip(anchors, mask) if keep]
            if len(subset) > len(best):
                best = subset
    if len(best) < 3:
        return None
    ys = np.array([a["y"] for a in best])
    values = np.array([a["value"] for a in best])
    if len(set(values)) != len(values) or np.any(np.diff(values) >= 0):
        return None
    pixels_per_m = np.diff(ys) / -np.diff(values)
    if np.ptp(pixels_per_m) > np.median(pixels_per_m) * 0.35:
        return None
    return best


def gauge_edges(region, labels, anchors):
    x, y, w, h = region["box"]
    rows, lefts, rights = [], [], []
    for row in range(max(y, int(anchors[0]["y"])), min(y + h, int(anchors[-1]["y"]) + 1), 3):
        columns = np.flatnonzero(labels[row, x:x + w] == region["label"])
        if len(columns) > w * 0.3:
            rows.append(row)
            lefts.append(x + columns[0])
            rights.append(x + columns[-1])
    if len(rows) < 8:
        return None
    fits = []
    for samples in [lefts, rights]:
        fit = np.polyfit(rows, samples, 1)
        residual = np.abs(np.polyval(fit, rows) - samples)
        keep = residual < max(4, w * 0.08)
        fits.append(np.polyfit(np.asarray(rows)[keep], np.asarray(samples)[keep], 1)
                    if keep.sum() >= 5 else fit)
    return fits


def align_ticks(rgb, anchors, edges):
    """Align numeric boxes to long horizontal tick strokes on the opposite side."""
    spacing = float(np.median(np.diff([a["y"] for a in anchors])))
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    aligned = []
    for anchor in anchors:
        label_x = np.mean(np.asarray(anchor["box"])[:, 0])
        expected = anchor["y"]
        l, r = [float(np.polyval(edge, expected)) for edge in edges]
        mid = (l + r) / 2
        if label_x > mid:
            x1, x2 = int(l + (r - l) * 0.06), int(mid - (r - l) * 0.04)
        else:
            x1, x2 = int(mid + (r - l) * 0.04), int(r - (r - l) * 0.06)
        lo = max(0, int(expected - spacing * 0.19))
        hi = min(gray.shape[0], int(expected + spacing * 0.13))
        dark = (gray[lo:hi, max(0, x1):min(gray.shape[1], x2)] < 110).mean(axis=1)
        out = dict(anchor)
        if dark.size and dark.max() > 0.55:
            band = np.flatnonzero(dark >= max(0.55, dark.max() * 0.9))
            # The bottom edge of the E's long stroke is the reference level.
            out["y"] = float(lo + band.max())
        aligned.append(out)
    return aligned


def water_contact(rgb, white, region, anchors, edges):
    last = anchors[-1]
    spacing = float(np.median(np.diff([a["y"] for a in anchors])))
    lo = max(0, int(last["y"] + 3))
    hi = min(rgb.shape[0] - 10, int(last["y"] + spacing * 1.15))
    run = max(6, int(spacing * 0.12))
    if hi - lo < run * 2:
        return None
    profile = []
    for row in range(lo, hi):
        l, r = [float(np.polyval(edge, row)) for edge in edges]
        margin = (r - l) * 0.12
        left, right = max(0, int(l + margin)), min(rgb.shape[1], int(r - margin))
        profile.append(float(white[row, left:right].mean()) if right > left else 0)
    profile = np.asarray(profile)
    candidates = []
    for k in range(run, len(profile) - run):
        before = float(profile[k - run:k].mean())
        after = float(profile[k:k + run].mean())
        if before > 0.55 and after < 0.4 and before - after > 0.3:
            candidates.append((before - after, lo + k))
    if not candidates:
        return None
    strength, row = max(candidates)
    if row > rgb.shape[0] * 0.96:
        return None
    l, r = [float(np.polyval(edge, row)) for edge in edges]
    depth = max(12, int(spacing * 0.25))
    below = rgb[row + run:row + run + depth, max(0, int(l)):min(rgb.shape[1], int(r))]
    if not below.size or float(np.median(below)) < 75:
        return None
    return {"y": row, "x1": l, "x2": r, "transition_strength": round(strength, 3)}


def analyze(image):
    started = time.perf_counter()
    rgb = prepare(image)
    regions, white, labels = gauge_regions(rgb)
    result = {"status": "unreadable", "level_m": None,
              "reason": "未找到清晰、连续的白底水尺", "anchors": [],
              "regions": [r["box"] for r in regions], "waterline": None,
              "image_size": [rgb.shape[1], rgb.shape[0]],
              "unit_note": "标准小数水尺按米解释；未核验现场单位与高程基准",
              "method": "PP-OCRv4 + 自动刻度映射 + 亮度边界候选"}
    proposals = []
    for region in regions:
        anchors = decimal_labels(rgb, region)
        if len(anchors) > len(result["anchors"]):
            result["anchors"] = anchors
        selected = valid_scale(anchors)
        if selected is None:
            result["reason"] = "没有识别到至少三个一致的小数刻度；整数柱尺的单位和分段关系暂不支持"
            continue
        edges = gauge_edges(region, labels, selected)
        if edges is None:
            result["reason"] = "无法稳定定位水尺边缘"
            continue
        aligned = align_ticks(rgb, selected, edges)
        if valid_scale(aligned) is None:
            result["reason"] = "刻线与数字映射不一致"
            continue
        contact = water_contact(rgb, white, region, aligned, edges)
        if contact is None:
            result["reason"] = "识别到了刻度，但未找到稳定水线候选；可能是遮挡、裁切或未接触水面"
            continue
        lower, upper = aligned[-1], aligned[-2]
        slope = (lower["value"] - upper["value"]) / (lower["y"] - upper["y"])
        value = lower["value"] + slope * (contact["y"] - lower["y"])
        if not 0 <= value or lower["value"] - value > abs(lower["value"] - upper["value"]):
            result["reason"] = "水线超出可可靠换算的刻度范围"
            continue
        proposals.append({"level_m": round(float(value), 2), "anchors": aligned,
                          "waterline": contact, "gauge": region["box"],
                          "scale_fit_error_m": round(float(np.std([
                              a["value"] - np.polyval(np.polyfit(
                                  [b["y"] for b in aligned], [b["value"] for b in aligned], 1), a["y"])
                              for a in aligned])), 4)})
    if len(proposals) == 1:
        result.update(proposals[0])
        result["regions"] = [proposals[0]["gauge"]]
        result.update(status="estimated", reason="得到单帧参考读数；水线为视觉候选，尚未经现场精度验证")
    elif len(proposals) > 1:
        result["reason"] = "多根水尺同时产生候选读数，无法自动确认当前有效柱尺"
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
    if waterline:
        y = int(waterline["y"])
        cv2.line(rgb, (int(waterline["x1"] - 30), y), (int(waterline["x2"] + 30), y), (255, 91, 86), 3)
        cv2.putText(rgb, f"candidate {result['level_m']:.2f} m", (int(waterline["x2"] + 15), max(25, y - 10)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 91, 86), 2)
    return rgb
