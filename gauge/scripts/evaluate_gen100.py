"""Evaluate the recognizer on the gen100 set against VLM annotations.

Correct sample = decision agrees with the VLM annotator AND, when both read
a level, |ours - vlm| <= tolerance (default 2 cm). Accuracy = correct/total.
The VLM is one annotator on AI-generated scenes, not field truth.
"""
import argparse
import html
import json
import sys
import time
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from recognizer import analyze, annotate  # noqa: E402

OUT = ROOT / "test_data" / "water_gauge" / "gen100"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tol", type=float, default=0.02, help="reading tolerance in metres")
    parser.add_argument("--conf", type=float, default=0.5, help="minimum VLM confidence to expect a reading")
    parser.add_argument("--model", default="gpt-4o-mini", help="annotator model name for the caption")
    args = parser.parse_args()
    results_dir = OUT / "results"
    results_dir.mkdir(parents=True, exist_ok=True)
    labels = {}
    for path in (OUT / "labels").glob("*.json"):
        labels[path.stem] = json.loads(path.read_text())
    # gpt-6-luna is the preferred automatic annotator (it refuses negatives
    # correctly); the human audit still takes precedence where present.
    luna_dir = OUT / "labels" / "gpt-6-luna"
    if luna_dir.exists():
        for path in luna_dir.glob("*.json"):
            lab = json.loads(path.read_text())
            if path.stem in labels:
                labels[path.stem]["luna"] = lab
            else:
                labels[path.stem] = {"luna": lab}
    manifest = json.loads((OUT / "manifest.json").read_text())
    categories = {job["id"]: job["category"] for job in manifest["jobs"]}
    rows = []
    for path in sorted((OUT / "images").glob("*.png")):
        label = labels.get(path.stem)
        if label is None:
            print(f"skip {path.stem}: no label")
            continue
        with Image.open(path) as im:
            rgb = np.asarray(im.convert("RGB"))
        result = analyze(rgb)
        annotated = results_dir / f"{path.stem}.jpg"
        Image.fromarray(annotate(rgb, result)).save(annotated, quality=90)
        # Annotator priority: human audit > gpt-6-luna > gpt-4o-mini.
        if "human_readable" in label:
            vlm = label.get("human_reading_m")
            vlm_readable = bool(label["human_readable"])
            tol = float(label.get("human_tolerance_m", args.tol))
            annotator = "human"
        elif isinstance(label.get("luna"), dict):
            lab = label["luna"]
            vlm = lab.get("reading_m")
            vlm_readable = bool(lab.get("waterline_on_gauge")) and vlm is not None and lab.get("confidence", 0) >= args.conf
            tol = args.tol
            annotator = "gpt-6-luna"
        else:
            vlm = label.get("reading_m")
            vlm_readable = bool(label.get("waterline_on_gauge")) and vlm is not None and label.get("confidence", 0) >= args.conf
            tol = args.tol
            annotator = "gpt-4o-mini"
        ours = result.get("level_m")
        if vlm_readable and result["status"] == "estimated" and ours is not None:
            err = abs(ours - vlm)
            correct = err <= tol
        elif not vlm_readable and result["status"] == "unreadable":
            err, correct = None, True
        else:
            err, correct = None, False
        record = {"id": path.stem, "category": categories.get(path.stem, "?"),
                  "status": result["status"], "level_m": ours, "vlm_readable": vlm_readable,
                  "vlm_m": vlm, "vlm_unit": label.get("unit"), "vlm_conf": label.get("confidence"),
                  "annotator": annotator, "tolerance_m": tol,
                  "vlm_note": label.get("note"), "err_m": None if err is None else round(err, 4),
                  "correct": correct, "reason": result["reason"],
                  "elapsed_s": result["elapsed_s"]}
        rows.append(record)
        mark = "OK " if correct else "BAD"
        print(f"{mark} {path.stem:32s} ours={ours} vlm={vlm} err={record['err_m']} {result['status']}", flush=True)
    (results_dir / "rows.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2))
    total = len(rows)
    readable = [r for r in rows if r["vlm_readable"]]
    correct = sum(r["correct"] for r in rows)
    summary = {"generated_at": datetime.now().astimezone().isoformat(), "total": total,
               "accuracy": round(correct / total, 4) if total else 0,
               "correct": correct, "tolerance_m": args.tol,
               "vlm_readable": len(readable),
               "readable_recall": round(sum(1 for r in readable if r["status"] == "estimated") / len(readable), 4) if readable else 0,
               "false_reads": sum(1 for r in rows if not r["vlm_readable"] and r["status"] == "estimated"),
               "missed_reads": sum(1 for r in rows if r["vlm_readable"] and r["status"] != "estimated"),
               "wrong_values": sum(1 for r in rows if r["vlm_readable"] and r["status"] == "estimated" and not r["correct"])}
    (results_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    gallery(rows, summary, args)


def gallery(rows, summary, args):
    esc = html.escape
    cards = []
    for r in rows:
        colour = "#1a7f4b" if r["correct"] else "#b3261e"
        vlm = f"{r['vlm_m']} m" if r["vlm_m"] is not None else "无需读数"
        ours = f"{r['level_m']} m" if r["level_m"] is not None else "无法读数"
        err = f"误差 {r['err_m']*100:.1f}cm" if r["err_m"] is not None else ""
        cards.append(f'''<article data-cat="{esc(r['category'])}" data-bad="{0 if r['correct'] else 1}" style="border-left:6px solid {colour}">'''.rstrip() + f'''
<h2>{esc(r['id'])}</h2><div class="pair">
<a href="../images/{r['id']}.png"><img src="../images/{r['id']}.png" loading="lazy" alt="原图"></a>
<a href="{r['id']}.jpg"><img src="{r['id']}.jpg" loading="lazy" alt="识别标注"></a></div>
<p>算法：<strong>{ours}</strong> ｜ VLM标注：{vlm} ｜ {err} ｜ <strong style="color:{colour}">{"正确" if r["correct"] else "错误"}</strong></p>
<p>{esc(r['reason'] or '')}</p><p class="note">VLM: {esc(str(r['vlm_note']))}</p></article>''')
    page = f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>gen100 评测</title>
<style>body{{font:15px system-ui;background:#f3f6f8;color:#183244;margin:24px}}h1{{font-size:24px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(430px,1fr));gap:16px}}
article{{padding:14px;background:white;border-radius:10px}}.pair{{display:flex;gap:8px}}.pair a{{width:50%}}
img{{width:100%;height:300px;object-fit:contain;background:#edf2f4}}p{{line-height:1.45;margin:6px 0}}
.note{{color:#5a6b78;font-size:13px}}select{{padding:8px;margin:8px 4px}}.kpi{{font-size:15px;background:#fff;padding:12px 16px;border-radius:10px;display:inline-block;margin-right:10px}}</style>
<h1>gen100 多场景评测</h1>
<div><span class="kpi">准确率 <strong>{summary['accuracy']*100:.1f}%</strong>（{summary['correct']}/{summary['total']}，容差 {args.tol*100:.0f}cm）</span>
<span class="kpi">漏读 {summary['missed_reads']}</span><span class="kpi">误读 {summary['false_reads']}</span><span class="kpi">读错值 {summary['wrong_values']}</span></div>
<p>VLM（{esc(args.model)}）标注为唯一真值来源，系 AI 生成场景的单标注员，不代表现场测量真值。</p><div><select id="cat"><option value="">全部分类</option><option value="A_style">A 样式×水位×光照</option><option value="B_geometry">B 机位几何</option><option value="C_adverse">C 恶劣条件</option><option value="D_negative">D 反例</option><option value="E_multipole">E 多柱</option></select>
<select id="verdict"><option value="">全部判定</option><option value="bad">只看错误</option></select></div>
<div class="grid">{''.join(cards)}</div>
<script>function f(){{const c=document.getElementById('cat').value,v=document.getElementById('verdict').value;let n=0;
document.querySelectorAll('article').forEach(a=>{{let show=(!c||a.dataset.cat===c)&&(!v||a.dataset.bad==='1');
a.hidden=!show;if(show)n++}});document.getElementById('count').textContent=n+' 张';}}
document.querySelectorAll('select').forEach(s=>s.onchange=f);f();</script><span id="count"></span></html>'''
    (OUT / "results" / "gallery.html").write_text(page)


if __name__ == "__main__":
    main()
