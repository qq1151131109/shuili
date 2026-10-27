"""Freeze recognizer version, evaluate once, and produce an inspectable gallery."""
import csv
import hashlib
import html
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from html.parser import HTMLParser

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognizer import analyze, annotate

DATA = ROOT / "test_data" / "water_gauge"
OUT = DATA / "results"


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_data(self, text):
        self.parts.append(text)


def plain(text):
    parser = PlainText()
    parser.feed(text)
    return "".join(parser.parts).strip()


def evaluate():
    OUT.mkdir(exist_ok=True)
    manifest = json.loads(DATA.joinpath("manifest.json").read_text())
    baseline = ROOT.joinpath("recognizer.py").read_bytes()
    OUT.joinpath("recognizer_snapshot.py").write_bytes(baseline)
    rows = []
    for i, item in enumerate(manifest, 1):
        im = ImageOps.exif_transpose(Image.open(DATA / item["path"])).convert("RGB")
        result = analyze(np.asarray(im))
        Image.fromarray(annotate(np.asarray(im), result)).save(OUT / f"{item['id']}.jpg", quality=90)
        row = {**item, "status": result["status"], "level_m": result["level_m"],
               "reason": result["reason"], "elapsed_s": result["elapsed_s"], "error_m": None}
        if item["truth_m"] is not None and result["level_m"] is not None:
            row["error_m"] = round(abs(item["truth_m"] - result["level_m"]), 4)
        row["outcome"] = ("correct_rejection" if result["status"] == "unreadable" else "false_reading") if item["expect"] == "reject" else (
            "unverified_estimate" if result["status"] == "estimated" else "unreadable") if item["truth_m"] is None else (
            "unreadable" if row["error_m"] is None else "within_2cm" if row["error_m"] <= .02 else "error_over_2cm")
        OUT.joinpath(f"{item['id']}.json").write_text(json.dumps({"sample": item, "result": result, "evaluation": row["outcome"]}, ensure_ascii=False, indent=2))
        rows.append(row)
        print(f"{i}/{len(manifest)} {item['id']}: {row['outcome']} value={row['level_m']}", flush=True)

    truth = [r for r in rows if r["truth_m"] is not None]
    returned = [r for r in truth if r["error_m"] is not None]
    negative = [r for r in rows if r["expect"] == "reject"]
    summary = {"created_at": datetime.now().astimezone().isoformat(),
               "recognizer_sha256": hashlib.sha256(baseline).hexdigest(), "total": len(rows),
               "groups": {k: dict(Counter(r["outcome"] for r in rows if r["kind"] == k)) for k in sorted(set(r["kind"] for r in rows))},
               "known_truth": len(truth), "known_truth_returned": len(returned),
               "within_2cm": sum(r["error_m"] <= .02 for r in returned),
               "mae_on_returned_m": round(float(np.mean([r["error_m"] for r in returned])), 4) if returned else None,
               "false_readings_on_negatives": sum(r["outcome"] == "false_reading" for r in negative),
               "negative_total": len(negative), "public_real_count": sum(r["kind"] == "public_real" for r in rows),
               "provided_photo_families": 2}
    OUT.joinpath("summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    OUT.joinpath("results.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    fields = ["id", "kind", "family", "condition", "expect", "truth_m", "status", "level_m", "error_m", "outcome", "elapsed_s", "reason"]
    with OUT.joinpath("results.csv").open("w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    gallery(rows, summary)
    report(rows, summary)
    contact_sheet(rows)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def gallery(rows, summary):
    labels = {"within_2cm": "误差≤2厘米", "error_over_2cm": "误差>2厘米", "unreadable": "无法读数",
              "correct_rejection": "正确拒绝", "false_reading": "反例误读", "unverified_estimate": "候选值，真值未知"}
    cards = []
    for r in rows:
        esc = html.escape
        cards.append(f'''<article data-kind="{r['kind']}" data-outcome="{r['outcome']}">
<a href="../{esc(r['path'])}" target="_blank"><img loading="lazy" src="{r['id']}.jpg" alt="{r['id']}"></a>
<h3>{esc(r['id'])}</h3><strong class="{r['outcome']}">{labels[r['outcome']]}</strong>
<p>真值：{r['truth_m'] if r['truth_m'] is not None else '未知 / 不适用'} m · 输出：{r['level_m'] if r['level_m'] is not None else '无'} m</p>
<p>{esc(r['condition'])} · {esc(r['reason'])}</p>
<a href="{r['id']}.json">完整结果</a> {f'<a href="{esc(r["source_page"])}" target="_blank">原始来源及授权</a>' if r.get('source_page') else ''}</article>''')
    page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>水尺识别测试图库</title>
<style>body{{font:15px system-ui;margin:32px;background:#f3f5f7;color:#172536}}h1{{font-size:26px}}.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:20px}}article{{background:white;border-radius:12px;padding:16px}}img{{width:100%;height:260px;object-fit:contain;background:#e8edf1}}h3{{font-size:16px}}p{{line-height:1.6}}a{{color:#147aa5}}select{{padding:10px;margin:8px 10px 22px 0}}.false_reading,.error_over_2cm{{color:#c13d33}}.within_2cm,.correct_rejection{{color:#16784e}}.unreadable{{color:#81610a}}</style>
<h1>水尺识别测试图库 · {summary['total']} 张</h1><p>固定当前算法批量测试，无新增训练、无调参。点击图片查看原图，当前展示为算法标注。</p>
<p>有真值合成图 {summary['known_truth']} 张：输出 {summary['known_truth_returned']} 张，误差≤2厘米 {summary['within_2cm']} 张；反例 {summary['negative_total']} 张，误读 {summary['false_readings_on_negatives']} 张。</p>
<p>公开实拍 {summary['public_real_count']} 张 + 用户两张照片及其增强；实拍没有人工核定真值，不计算准确率。合成图与增强图具有相关性，不代表现场精度。</p>
<select id="kind"><option value="">全部类型</option><option>synthetic</option><option>negative</option><option>provided_real</option><option>public_real</option></select>
<select id="outcome"><option value="">全部结果</option>{''.join(f'<option value="{k}">{v}</option>' for k,v in labels.items())}</select>
<span id="count"></span><div class="grid">{''.join(cards)}</div>
<script>function filter(){{let n=0;document.querySelectorAll('article').forEach(x=>{{x.hidden=!!((kind.value&&kind.value!==x.dataset.kind)||(outcome.value&&outcome.value!==x.dataset.outcome));if(!x.hidden)n++}});document.getElementById('count').textContent=n+' 张';}}document.querySelectorAll('select').forEach(x=>x.onchange=filter);filter();</script></html>'''
    OUT.joinpath("gallery.html").write_text(page)


def report(rows, s):
    lines = ["# 水尺识别测试报告", "", f"生成时间：{s['created_at']}", "",
             f"共 {s['total']} 张。算法版本 SHA256：`{s['recognizer_sha256']}`，保存于 recognizer_snapshot.py。",
             "测试前后未调整识别算法，也没有用这批图训练模型。", "",
             "## 样本和结果", "", "|类型|数量|结果|", "|---|---:|---|"]
    for kind, counts in s["groups"].items():
        lines.append(f"|{kind}|{sum(counts.values())}|{json.dumps(counts, ensure_ascii=False)}|")
    lines.extend(["", f"40 张有真值合成图来自 5 个基础水位，每个水位 8 种条件。有输出 {s['known_truth_returned']} 张，其中误差≤2 cm 有 {s['within_2cm']} 张；拒绝读数也计入总样本，不能从分母剔除。",
                  f"仅有输出样本的平均绝对误差：{s['mae_on_returned_m']} m。这不是全场景准确率。",
                  f"8 张反例中错误输出水位 {s['false_readings_on_negatives']} 张。", "",
                  "|合成条件|样本数|输出数|误差≤2cm|", "|---|---:|---:|---:|"])
    for condition in sorted(set(r["condition"] for r in rows if r["truth_m"] is not None)):
        group = [r for r in rows if r["truth_m"] is not None and r["condition"] == condition]
        lines.append(f"|{condition}|{len(group)}|{sum(r['level_m'] is not None for r in group)}|{sum(r['outcome']=='within_2cm' for r in group)}|")
    lines.extend(["", "## 需要优先处理的失败", ""])
    for r in rows:
        if r["outcome"] in ("false_reading", "error_over_2cm"):
            lines.append(f"- {r['id']}：真值 {r['truth_m']}，输出 {r['level_m']} m，{r['outcome']}。")
    lines.extend(["", "## 使用边界", "", "- 程序化图有精确水位真值，但几何、背景和刻度形式简单；是回归/压力测试，不是独立现场测试。",
                  "- 同一基础图的增强变体不是独立现场样本。provided_real 的 14 张仅来自用户提供的 2 张原始照片。",
                  "- 弱光、反光、遮挡等为模拟变体，不能替代实拍雨夜、污渍、镜头水滴。",
                  "- 公开图没有人工核对水位与单位。estimated 只代表输出候选值，unreadable 也不能一概视作正确或错误。",
                  "- 当前水线检测依赖白尺消失处，不能可靠区分水面、尺子末端、污渍。反例误读意味着尚不能直接接真实预警。",
                  "- 下一步优先评估水体/水线识别，并采集固定机位的独立真实照片；应按不同时间、天气划分训练和测试。", "",
                  "## 公开图片来源及授权", ""])
    for r in rows:
        if r["kind"] == "public_real":
            meta = r.get("metadata", {})
            get = lambda key: plain(meta.get(key, {}).get("value", "未提供"))
            lines.extend([f"- [{r['title']}]({r['source_page']})", f"  - 作者：{get('Artist')}；授权：{get('LicenseShortName')}；授权链接：{get('LicenseUrl')}。"])
    lines.extend(["", "完整授权元数据及下载失败记录见 ../public_sources.json；本次 2 个下载请求被限流，未计入测试。",
                  "公开图片对应的标注图仅添加识别框，沿用各自原图的 CC BY 2.0 / CC BY-SA 2.0 授权及作者归属。",
                  "", "## 复现", "", "```bash", "cd /Users/shenglin/Developer/code/shuili",
                  ".venv/bin/python scripts/generate_test_images.py", ".venv/bin/python scripts/evaluate_images.py", "```",
                  "", "manifest.json 为图片及真值清单；results.csv / results.json 为结果；gallery.html 为可筛选图库。"])
    OUT.joinpath("report.md").write_text("\n".join(lines))


def contact_sheet(rows):
    chosen = [r for r in rows if r['condition'] in ('clean', 'dry_staff_end', 'mud_band_without_water', 'original_public_photo')][:16]
    canvas = Image.new("RGB", (1200, ((len(chosen)+3)//4)*250), "#edf2f5")
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 14)
    draw = ImageDraw.Draw(canvas)
    for i, r in enumerate(chosen):
        x, y = i % 4 * 300, i // 4 * 250
        im = Image.open(OUT / f"{r['id']}.jpg")
        im.thumbnail((288, 205))
        canvas.paste(im, (x + (300-im.width)//2, y))
        draw.text((x+8, y+209), r['id'], fill="#243748", font=font)
        draw.text((x+8, y+227), f"true={r['truth_m']} output={r['level_m']}", fill="#243748", font=font)
    canvas.save(OUT / "overview.jpg", quality=92)


if __name__ == "__main__":
    evaluate()
