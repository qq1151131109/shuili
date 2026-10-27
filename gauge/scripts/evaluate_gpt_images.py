"""Crop GPT-generated contact sheets and test each photograph independently.

Requested prompt levels are NOT measurement ground truth. Never compute
accuracy against prompt text; inspect the generated image before judging it.
"""
import csv
import hashlib
import html
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognizer import analyze, annotate

DATA = ROOT / "test_data" / "water_gauge" / "gpt_image"
STYLES = [("blue_e_m", "蓝黑 E 型 · 小数米", "m", [0.4, 0.5]),
          ("red_e_m", "红黑 E 型 · 小数米", "m", [0.6, 0.7]),
          ("yellow_cm", "黄底横刻线 · 整数厘米", "cm", [0.4, 0.5]),
          ("plain_m", "白底普通横刻线 · 小数米", "m", [0.5, 0.6]),
          ("feet", "英尺小数尺 · ft", "ft", [2 * .3048, 3 * .3048]),
          ("integer_dm", "整数分米尺 · dm", "dm", [0.5, 0.6])]


def main():
    out = DATA / "results"
    out.mkdir(parents=True, exist_ok=True)
    source = ROOT.joinpath("recognizer.py").read_bytes()
    out.joinpath("recognizer_snapshot.py").write_bytes(source)
    prompts = json.loads(DATA.joinpath("prompts.json").read_text())
    rows = []
    for condition in ("daylight", "challenging"):
        sheet_path = DATA / f"sheet_{condition}.png"
        with Image.open(sheet_path) as sheet:
            sheet = sheet.convert("RGB")
            w, h = sheet.size
            for index, (style, label, unit, requested_range) in enumerate(STYLES):
                col, row = index % 2, index // 2
                box = [round(col * w / 2), round(row * h / 3), round((col + 1) * w / 2), round((row + 1) * h / 3)]
                im = sheet.crop(box)
                identity = f"gpt_{condition}_{style}"
                path = DATA / f"{identity}.png"
                im.save(path)
                result = analyze(np.asarray(im))
                annotated = out / f"{identity}.jpg"
                Image.fromarray(annotate(np.asarray(im), result)).save(annotated, quality=94)
                record = {"id": identity, "style": style, "style_label": label, "condition": condition,
                          "origin": "GPT-image via gpt-image-2 skill", "generation_family": condition,
                          "source_sheet": sheet_path.name, "sheet_sha256": hashlib.sha256(sheet_path.read_bytes()).hexdigest(),
                          "crop_box": box, "unit_requested": unit, "requested_range_m": requested_range,
                          "truth_m": None, "truth_note": "提示词中的目标范围未经画面核对，不是测量真值",
                          "status": result["status"], "level_m": result["level_m"], "reason": result["reason"],
                          "ocr_texts": [a["text"] for a in result["anchors"]], "elapsed_s": result["elapsed_s"],
                          "human_review": "pending"}
                out.joinpath(f"{identity}.json").write_text(json.dumps({"sample": record, "result": result}, ensure_ascii=False, indent=2))
                rows.append(record)
                print(f"{identity}: {result['status']} {result['level_m']} anchors={record['ocr_texts']}", flush=True)
    camera_path = DATA / "camera_prompts.json"
    if camera_path.exists():
        spec = json.loads(camera_path.read_text())
        labels = spec.get("labels", {})
        for name in spec["prompts"]:
            path = DATA / f"camera_{name}.png"
            if not path.exists():
                continue
            with Image.open(path) as im:
                im = im.convert("RGB")
                identity = f"camera_{name}"
                result = analyze(np.asarray(im))
                Image.fromarray(annotate(np.asarray(im), result)).save(out / f"{identity}.jpg", quality=94)
                record = {"id": identity, "style": name, "style_label": labels.get(name, name),
                          "condition": "camera_geometry", "origin": "GPT-image via dmxapi relay",
                          "generation_family": "camera", "source_sheet": path.name,
                          "sheet_sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "crop_box": None,
                          "unit_requested": "m", "requested_range_m": [0.4, 0.5],
                          "truth_m": None, "truth_note": "机位角度由提示词指定，未经几何核验；水位目标不是测量真值",
                          "status": result["status"], "level_m": result["level_m"], "reason": result["reason"],
                          "ocr_texts": [a["text"] for a in result["anchors"]], "elapsed_s": result["elapsed_s"],
                          "human_review": "pending"}
                out.joinpath(f"{identity}.json").write_text(json.dumps({"sample": record, "result": result}, ensure_ascii=False, indent=2))
                rows.append(record)
                print(f"{identity}: {result['status']} {result['level_m']} anchors={record['ocr_texts']}", flush=True)
    out.joinpath("results.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    DATA.joinpath("manifest.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    summary = {"generated_at": datetime.now().astimezone().isoformat(), "total": len(rows),
               "generation_calls": len(prompts), "recognizer_sha256": hashlib.sha256(source).hexdigest(),
               "returned": sum(r["level_m"] is not None for r in rows), "unreadable": sum(r["level_m"] is None for r in rows),
               "ground_truth_available": False, "accuracy": None}
    out.joinpath("summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    with out.joinpath("results.csv").open("w", encoding="utf-8-sig", newline="") as file:
        keys = ["id", "style_label", "condition", "unit_requested", "status", "level_m", "ocr_texts", "reason", "human_review"]
        writer = csv.DictWriter(file, fieldnames=keys, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    render(rows, summary)


def render(rows, summary):
    cards = []
    for r in rows:
        esc = html.escape
        value = f"{r['level_m']} m（候选）" if r['level_m'] is not None else "无法读数"
        cards.append(f'''<article data-style="{r['style']}" data-condition="{r['condition']}">
<h2>{esc(r['style_label'])} · {r['condition']}</h2><div class="pair">
<a href="../{r['id']}.png"><img src="../{r['id']}.png" alt="AI生成原图"></a>
<a href="{r['id']}.jpg"><img src="{r['id']}.jpg" alt="识别标注"></a></div>
<strong>算法：{value}</strong><p>OCR 数字：{esc(str(r['ocr_texts']))}</p><p>{esc(r['reason'])}</p>
<p>画面核对：{esc(r.get('review_note', '待人工核对；不计算读数准确率'))}</p><a href="{r['id']}.json">完整结果</a></article>''')
    page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>GPT-image 水尺样式测试</title>
<style>body{{font:15px system-ui;background:#f3f6f8;color:#183244;margin:30px}}h1{{font-size:26px}}h2{{font-size:18px}}.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(450px,1fr));gap:20px}}article{{padding:18px;background:white;border-radius:12px}}.pair{{display:flex;gap:10px}}.pair a{{width:50%}}img{{width:100%;height:380px;object-fit:contain;background:#edf2f4}}p{{line-height:1.5}}select{{padding:10px;margin:10px}}a{{color:#167da7}}[hidden]{{display:none!important}}</style>
<h1>GPT-image 生成 · 6种水尺 × 2种环境 + 6种机位几何 · {len(rows)}张</h1>
<p>通过 dmxapi 中转调用 gpt-image-2 生成。两张六宫格按原布局裁成12张样式照片；另有6张机位几何照片（近/中/远景、侧视、俯拍），检验大角度与远距离下的识别表现。未使用程序绘制水尺或替换数字。</p>
<p>左侧生成原图，右侧识别标注。算法输出 {summary['returned']} 张，无法读数 {summary['unreadable']} 张。数字可见不代表单位/水位换算正确。</p>
<p>AI可能画错数字、刻度顺序和间距。提示词目标水位不是测量真值，本批不计算准确率，也不代表真实现场效果。</p>
<a href="../sheet_daylight.png">白天完整生成图</a> · <a href="../sheet_challenging.png">复杂环境完整生成图</a> · <a href="../prompts.json">原始提示词</a> · <a href="report.md">测试报告</a>
<div><select id="style"><option value="">全部样式</option>{''.join(f'<option value="{style}">{label}</option>' for style,label,unit,interval in STYLES)}</select>
<select id="condition"><option value="">全部环境</option><option value="daylight">白天</option><option value="challenging">雨后傍晚</option><option value="camera_geometry">机位几何</option></select><span id="count"></span></div>
<div class="grid">{''.join(cards)}</div><script>function filter(){{let n=0;const s=document.getElementById('style'),c=document.getElementById('condition');document.querySelectorAll('article').forEach(x=>{{x.hidden=!!((s.value&&s.value!==x.dataset.style)||(c.value&&c.value!==x.dataset.condition));if(!x.hidden)n++}});document.getElementById('count').textContent=n+' 张';}}document.querySelectorAll('select').forEach(x=>x.onchange=filter);filter();</script></html>'''
    DATA.joinpath("results/gallery.html").write_text(page)
    lines = ["# GPT-image 水尺样式与机位测试", "", "来源：dmxapi 中转 gpt-image-2。两张六宫格裁成12张样式样本；另6张机位几何照片（近/中/远景正面、侧视60°、俯拍45°、远景+侧视组合）用于检验大角度与远距离。",
             "原始完整生成图、提示词、裁切位置与图片SHA256均保存。没有重绘数字或刻度。",
             f"当前算法返回 {summary['returned']} 张候选值，{summary['unreadable']} 张无法读数。", "",
             "|样式|环境|候选读数(m)|OCR数字|画面核对|", "|---|---|---|---|---|"]
    for r in rows:
        lines.append(f"|{r['style_label']}|{r['condition']}|{r['level_m']}|{', '.join(r['ocr_texts'])}|{r.get('review_note', '待人工核对')}|")
    lines.extend(["", "提示词目标范围不是读数真值；不对AI图计算测量准确率。两张合集内的裁切图存在相关性，不是12个独立真实现场。",
                  "数字、单位、透视、刻度对应关系均可能生成错误；区分生成缺陷与算法失败后，再决定是否扩展识别模型。",
                  "画面核对为本轮人工视觉检查，没有独立测量设备或标注人员，不可替代现场验收。", "",
                  f"算法 SHA256：`{summary['recognizer_sha256']}`，本轮不修改识别算法。", "",
                  "复现：先运行 scripts/generate_gpt_test_images.py 与 scripts/generate_gpt_test_images.py --camera，再运行 scripts/evaluate_gpt_images.py。已存在的生成图片不会重复生成。"])
    DATA.joinpath("results/report.md").write_text("\n".join(lines))


if __name__ == "__main__":
    main()
