"""Stress an existing photograph with resolution loss and projective warps.

Warp severity is an image parameter, not a measured camera angle. The
unchanged photograph's reading is a baseline, never a measurement truth.
"""
import csv
import hashlib
import html
import json
import sys
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognizer import analyze, annotate, prepare

DATA = ROOT / "test_data" / "water_gauge" / "camera_geometry"
OUT = DATA / "results"
WIDTHS = (1600, 1200, 800, 500, 320)
WARPS = {
    "front": ("原始视角", [[0, 0], [1, 0], [1, 1], [0, 1]]),
    "side_mild": ("轻度侧向透视", [[.05, .02], [.88, .10], [.88, .90], [.05, .98]]),
    "side_strong": ("强侧向透视", [[.18, .02], [.72, .24], [.72, .76], [.18, .98]]),
    "pitch": ("俯视梯形透视", [[.02, .04], [.98, .04], [.70, .93], [.30, .93]]),
    "combined": ("侧向与俯视组合", [[.04, .05], [.89, .22], [.70, .82], [.34, .98]]),
}


def main():
    DATA.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(exist_ok=True)
    source_path = ROOT / "摄像头图1.jpg"
    with Image.open(source_path) as im:
        source = ImageOps.exif_transpose(im).convert("RGB")
        source.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    rgb = np.asarray(source)
    reference = analyze(rgb)
    reference_value = reference["level_m"]
    OUT.joinpath("baseline.json").write_text(json.dumps(reference, ensure_ascii=False, indent=2))
    baseline_source = ROOT.joinpath("recognizer.py").read_bytes()
    OUT.joinpath("recognizer_snapshot.py").write_bytes(baseline_source)
    rows = []
    height, width = rgb.shape[:2]
    corners = np.float32([[0, 0], [width-1, 0], [width-1, height-1], [0, height-1]])
    for name, (label, target) in WARPS.items():
        matrix = cv2.getPerspectiveTransform(corners, np.float32(target) * np.float32([width-1, height-1]))
        warped = cv2.warpPerspective(rgb, matrix, (width, height), borderValue=(100, 100, 100))
        for target_width in WIDTHS:
            # Actual information is discarded; recognition sees the low-res image.
            ratio = target_width / width
            small = cv2.resize(warped, (target_width, round(height*ratio)), interpolation=cv2.INTER_AREA)
            identity = f"{name}_{target_width}px"
            Image.fromarray(small).save(DATA / f"{identity}.png")
            result = analyze(small)
            delta = round(result["level_m"] - reference_value, 4) if result["level_m"] is not None and reference_value is not None else None
            prepared = prepare(small)
            projected_boxes, numeral_heights = [], []
            for anchor in reference["anchors"]:
                pts = cv2.perspectiveTransform(np.float32(anchor["box"]).reshape(1, -1, 2), matrix)[0] * ratio
                projected_boxes.append(pts.tolist())
                numeral_heights.append(float(np.ptp(pts[:, 1])))
            marked = annotate(small, result)
            Image.fromarray(marked).save(OUT / f"{identity}.jpg", quality=94)
            row = {"id": identity, "source": source_path.name, "origin": "provided_real_image_transform",
                   "warp": name, "warp_label": label, "target_corners_normalized": target,
                   "image_width_px": int(prepared.shape[1]), "image_height_px": int(prepared.shape[0]),
                   "median_projected_numeral_height_px": round(float(np.median(numeral_heights)), 1) if numeral_heights else None,
                   "status": result["status"], "level_m": result["level_m"],
                   "baseline_candidate_m": reference_value, "delta_to_baseline_m": delta,
                   "truth_m": None, "camera_distance_m": None, "camera_angle_degrees": None,
                   "reason": result["reason"], "ocr_texts": [a["text"] for a in result["anchors"]]}
            OUT.joinpath(f"{identity}.json").write_text(json.dumps({"sample": row, "result": result}, ensure_ascii=False, indent=2))
            rows.append(row)
            print(f"{identity}: {result['status']} {result['level_m']} delta={delta}", flush=True)
    summary = {"created_at": datetime.now().astimezone().isoformat(), "total": len(rows),
               "returned": sum(r["level_m"] is not None for r in rows),
               "baseline_candidate_m": reference_value, "source_sha256": hashlib.sha256(source_path.read_bytes()).hexdigest(),
               "recognizer_sha256": hashlib.sha256(baseline_source).hexdigest()}
    OUT.joinpath("summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    OUT.joinpath("results.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    DATA.joinpath("manifest.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    with OUT.joinpath("results.csv").open("w", encoding="utf-8-sig", newline="") as file:
        keys = ["id", "warp_label", "image_width_px", "median_projected_numeral_height_px", "status", "level_m", "delta_to_baseline_m", "reason"]
        writer = csv.DictWriter(file, fieldnames=keys, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    render(rows, summary)


def render(rows, summary):
    lines = ["# 摄像头距离与角度的图像压力测试", "", f"原始照片候选基线 {summary['baseline_candidate_m']} m，无现场水位真值。",
             f"5种图像透视条件 × 5档分辨率，共 {summary['total']} 张；有输出 {summary['returned']} 张。",
             "数字像素高度由原图OCR框经已知变换投影估算，仅描述图像大小，不代表正确识别。", "",
             "|透视条件|输入宽度(px)|数字高度(px)|输出(m)|相对基线变化(m)|", "|---|---:|---:|---:|---:|"]
    cards = []
    for r in rows:
        lines.append(f"|{r['warp_label']}|{r['image_width_px']}|{r['median_projected_numeral_height_px']}|{r['level_m']}|{r['delta_to_baseline_m']}|")
        cards.append(f'''<article><h2>{r['warp_label']} · {r['image_width_px']} px</h2><a href="../{r['id']}.png"><img src="{r['id']}.jpg" alt="{r['id']}"></a>
<p>输出：{r['level_m'] if r['level_m'] is not None else '无法读数'} m · 相对基线：{r['delta_to_baseline_m']} m</p>
<p>数字高度约 {r['median_projected_numeral_height_px']} px；{html.escape(r['reason'])}</p><a href="{r['id']}.json">完整结果</a></article>''')
    lines.extend(["", "## 结论边界", "", "- 该测试对同一实拍照片进行降采样和单应透视变换，不是GPT-image生成，没有改变原图水位。",
                  "- 降采样模拟数字占像素减少，不等价于特定米数的拍摄距离；单应变换只近似平面投影，不模拟真实水尺与水面的三维遮挡。",
                  "- 变换强度不是现场角度值，不能据此承诺可用距离或偏角。",
                  "- 输出与基线相同可能共同读错；无输出表示拒绝读数，不能当正常水位。",
                  "- 远距离会减少数字/最小刻线像素，俯仰透视会让刻度间距不均匀，圆柱会有曲面畸变；现场还存在压缩、抖动、波纹、遮挡。",
                  "- 验收应记录固定机位距离、俯仰与水平夹角、水尺可见像素、真实水位；独立测水位后计算偏差、拒绝率和超限漏报/误报。",
                  "- 自动透视纠正能改善可见刻度的映射；看不清或遮挡导致的信息丢失无法靠算法恢复保证。", "",
                  f"算法 SHA256：`{summary['recognizer_sha256']}`；本轮没有修改识别算法。",
                  "复现：`.venv/bin/python scripts/evaluate_camera_geometry.py`。"])
    OUT.joinpath("report.md").write_text("\n".join(lines))
    OUT.joinpath("gallery.html").write_text(f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>摄像头视角与分辨率测试</title>
<style>body{{font:15px system-ui;background:#f3f6f8;color:#193548;margin:30px}}h1{{font-size:26px}}h2{{font-size:17px}}.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}}article{{background:white;border-radius:10px;padding:16px}}img{{width:100%;height:250px;object-fit:contain}}p{{line-height:1.6}}a{{color:#187fac}}</style>
<h1>摄像头视角与分辨率压力测试 · 25 张</h1><p>源自用户实拍照片的图像变换；非GPT-image生成。原图候选基线 {summary['baseline_candidate_m']} m，未核验真实水位。</p>
<p>输出 {summary['returned']} 张，无法读数 {summary['total']-summary['returned']} 张。相对基线变化衡量稳定性，不等于测量误差。图像透视条件不等同于实际角度，输入分辨率不等同于现场距离。</p>
<a href="report.md">详细报告</a> · <a href="../../gpt_image/camera_prompts.json">待生成的GPT-image视角提示词</a><div class="grid">{''.join(cards)}</div></html>''')
    canvas = Image.new("RGB", (1250, 5*230), "#edf2f5")
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 14)
    for i,r in enumerate(rows):
        x,y=i%5*250,i//5*230
        im=Image.open(OUT/f"{r['id']}.jpg");im.thumbnail((240,185));canvas.paste(im,(x+(250-im.width)//2,y))
        draw.text((x+5,y+188),r['id'],font=font,fill="#234052")
        draw.text((x+5,y+208),f"out={r['level_m']} delta={r['delta_to_baseline_m']}",font=font,fill="#234052")
    canvas.save(OUT/"overview.jpg",quality=93)


if __name__ == "__main__":
    main()
