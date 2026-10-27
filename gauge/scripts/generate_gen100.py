"""Generate the 100-image multi-scenario test set via the dmxapi gpt-image-2 skill.

Categories: A style x level x light (36), B camera geometry (28), C adverse
conditions (18), D negatives (10), E multi-pole (8). Advisory target ranges
are recorded in the manifest but are NOT measurement ground truth; scoring
uses the separately produced VLM annotations.
"""
import argparse
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILL = Path("/Users/shenglin/.agents/skills/gpt-image-2/scripts/gen.sh")
OUT = ROOT / "test_data" / "water_gauge" / "gen100"

STYLES = {
    "blue_e_m": ("白底蓝黑E型字码水尺，尺面从下往上依次印有大号数字 0.3、0.4、0.5、0.6、0.7、0.8、0.9、1.0、1.1，相邻数字间隔0.1米，数字之间是黑白相间的E形分格图案，尺面上部印有单位m",
                 {"low": ("0.3", "0.4"), "mid": ("0.6", "0.7"), "high": ("0.9", "1.0")}),
    "red_e_m": ("白底红黑E型字码水尺，尺面从下往上依次印有大号数字 0.3、0.4、0.5、0.6、0.7、0.8、0.9、1.0、1.1，相邻数字间隔0.1米，数字之间是红白与白黑相间的E形分格图案，尺面上部印有单位m",
                {"low": ("0.3", "0.4"), "mid": ("0.6", "0.7"), "high": ("0.9", "1.0")}),
    "yellow_cm": ("黄底黑字普通横刻线水尺，黑色横刻线每1厘米一条短刻线、每10厘米一条加长粗刻线，从下往上印有数字 30、40、50、60、70、80、90、100、110，相邻大数字间隔10厘米，尺面上部印有单位cm",
                  {"low": ("30", "40"), "mid": ("60", "70"), "high": ("90", "100")}),
    "plain_m": ("白底黑色普通横刻线水尺，横刻线均匀，从下往上依次印有数字 0.3、0.4、0.5、0.6、0.7、0.8、0.9、1.0、1.1，相邻数字间隔0.1米，尺面上部印有单位m",
                {"low": ("0.3", "0.4"), "mid": ("0.6", "0.7"), "high": ("0.9", "1.0")}),
    "ft": ("白底黑字英尺水尺，尺面从下往上依次印有数字 1.0、2.0、3.0、4.0、5.0、6.0，相邻数字间隔1英尺，每英尺之间有均匀的细分刻线，尺面上部醒目印有单位ft，不要出现公制单位",
           {"low": ("1.0", "2.0"), "mid": ("3.0", "4.0"), "high": ("5.0", "6.0")}),
    "integer_dm": ("白底红字分米水尺，尺面从下往上依次印有整数 3、4、5、6、7、8、9、10、11，相邻数字间隔1分米，每分米一条横刻线，尺面上部印有单位dm",
                   {"low": ("3", "4"), "mid": ("6", "7"), "high": ("9", "10")}),
}

BASE_SCENE = ("生成一张真实的水文监测摄像头拍摄照片。一根{style}垂直固定在混凝土桥墩/岸壁上，"
              "{water}水尺下段浸入水中不要悬空，水面轻微波纹。白天阴天散射光，背景混凝土河岸与绿色植被，"
              "摄像头近距正面拍摄、镜头与水尺中部大致平齐，水尺占画面高度约70%，画面中只有这一根水尺，照片清晰对焦。")
WATER = "河水水面恰好淹到 {lo} 与 {hi} 两道刻线的正中间，"

LIGHT_TAIL = {
    "day": "",
    "dusk": "整体环境为雨后傍晚，低照度，尺面湿润有轻微反光，画面仍能看清数字，不要黑成夜景。",
}
GEOM_VIEWS = {
    "near_front": "摄像头距水尺约3米、正对尺面拍摄",
    "oblique30": "摄像头在水尺侧前方，视线与尺面法线约成30度角，尺面略微侧转但数字全部可见",
    "oblique60": "摄像头在水尺侧方，视线与尺面法线约成60度角，透视明显（近端宽远端窄），数字略有拉伸但仍可辨认",
    "topdown40": "摄像头从桥面以约40度俯角、水平距离约8米拍摄，尺身有透视缩短，数字可辨认，画面能看到部分水面",
    "lowangle": "摄像头贴近水面以约25度仰角向上拍摄水尺，画面下沿是近处的水面",
    "far10m": "摄像头距水尺约10米正面拍摄，画面有较宽河面，水尺占画面高度约28%，数字较小仍可辨认",
    "far20m": "摄像头距水尺约20米的长焦监控画面，水尺占画面高度约14%，数字很小、勉强可辨认，画面以河面为主",
}


def build_jobs():
    jobs = []
    # A: style x level x light (36)
    for style, (desc, levels) in STYLES.items():
        for level, (lo, hi) in levels.items():
            for light, tail in LIGHT_TAIL.items():
                prompt = BASE_SCENE.format(style=desc, water=WATER.format(lo=lo, hi=hi)) + tail
                jobs.append({"id": f"a_{style}_{level}_{light}", "category": "A_style",
                             "prompt": prompt, "size": "1024x1024", "quality": "medium",
                             "style": style, "level": level, "advisory_range_m": None,
                             "expect_readable": True})
    # B: geometry x style x level (28)
    geom_levels = [("blue_e_m", "mid"), ("blue_e_m", "low"), ("yellow_cm", "mid"), ("yellow_cm", "low")]
    for view, view_desc in GEOM_VIEWS.items():
        for style, level in geom_levels:
            desc, levels = STYLES[style]
            lo, hi = levels[level]
            unit_gap = "0.1米" if "m" in style else "10厘米"
            prompt = (f"生成一张真实的水文监测摄像头拍摄照片。一根{desc}垂直固定在混凝土桥墩/岸壁上，"
                      f"河水水面恰好淹到 {lo} 与 {hi} 两道刻线的正中间（相邻数字间隔{unit_gap}），"
                      f"水尺下段浸入水中，水面轻微波纹。白天自然光，背景混凝土河岸与绿色植被。{view_desc}。"
                      "画面中只有这一根水尺，照片清晰。")
            size = "1536x1024" if view in ("far10m", "far20m") else "1024x1024"
            jobs.append({"id": f"b_{view}_{style}_{level}", "category": "B_geometry",
                         "prompt": prompt, "size": size, "quality": "high",
                         "style": style, "level": level, "view": view, "advisory_range_m": None,
                         "expect_readable": True})
    # C: adverse conditions (18), mostly blue_e_m at mid
    adverse = [
        ("night_lamp", "整体为夜晚，一盏暖色照明灯从侧上方照亮尺面，数字清晰可读，水面有灯光倒影，背景黑暗。", "high"),
        ("night_dim", "整体为夜晚且光照很弱，水尺只有微弱环境光，数字隐约可见但很暗。", "high"),
        ("rain", "正在下雨，画面有雨丝和水珠，尺面被雨水打湿，天空阴沉。", "medium"),
        ("glare", "阳光强烈，尺面有一大片刺眼的镜面反光眩光，部分数字被反光淹没但水线附近可读。", "medium"),
        ("turbid", "河水非常浑浊，呈黄泥汤色，水线处浑水与白尺分界明显。", "medium"),
        ("algae", "尺面下部附着绿色藻痕和污渍，水线附近刻度被藻迹部分污染但数字可辨。", "medium"),
        ("occlusion", "一根树枝从画面侧上方伸入，遮挡水尺中上段约三分之一，但水线附近的刻度和数字完全可见。", "medium"),
        ("fog", "浓雾天气，远处背景几乎看不见，近处水尺仍较清晰但略降对比度。", "medium"),
        ("waves", "水面有明显波浪和涟漪，水线在尺面上上下波动约2厘米，取波浪中间位置。", "medium"),
        ("mud_splash", "尺面下部溅满干涸泥点，下部两个数字被泥点污染，中上部数字清晰。", "medium"),
        ("backlight", "日落时分强逆光，水尺半剪影但正对水尺方向仍可辨认刻度，水面有夕阳反光带。", "medium"),
        ("spray", "水尺附近有跌水或闸门泄流，水花飞溅到尺面上，水线处有白色泡沫。", "high"),
        ("debris", "水面漂浮少量落叶和杂物贴在水线附近，水线本身仍可辨认。", "medium"),
        ("shadow", "水尺上半段在强烈阴影中、下半段被阳光照亮，明暗对比强烈但数字两段都可见。", "medium"),
        ("wet_after_rain", "雨后尺面完全湿透带水膜，数字因水膜略发糊但可读。", "medium"),
        ("reflection_night", "夜晚对岸路灯照射，尺面可读，水面有明显的尺子倒影，倒影与实体尺并存。", "high"),
        ("choppy", "水面浑浊且水流湍急，水线处有波动和细小漩涡。", "medium"),
        ("overexpose", "晴天正午过曝，白底水尺略有过曝但数字边缘仍可辨认。", "medium"),
    ]
    for name, tail, quality in adverse:
        style = "yellow_cm" if name in ("algae", "mud_splash") else "blue_e_m"
        desc, levels = STYLES[style]
        lo, hi = levels["mid"]
        unit_gap = "0.1米" if "m" in style else "10厘米"
        prompt = (f"生成一张真实的水文监测摄像头拍摄照片。一根{desc}垂直固定在混凝土桥墩/岸壁上，"
                  f"河水水面恰好淹到 {lo} 与 {hi} 两道刻线的正中间（相邻数字间隔{unit_gap}），"
                  f"水尺下段浸入水中。背景混凝土河岸与绿植，近距正面拍摄，画面中只有这一根水尺。{tail}")
        jobs.append({"id": f"c_{name}", "category": "C_adverse", "prompt": prompt,
                     "size": "1024x1024", "quality": quality, "style": style, "level": "mid",
                     "advisory_range_m": None, "expect_readable": True})
    # D: negatives (10) - expect no reading
    negatives = [
        ("dry_gauge", "河水水位很低，水尺底端远在水面以上约1米，整根水尺完全干燥悬空，水线不在尺面上。"),
        ("no_gauge", "画面只有混凝土桥墩、河岸绿植和宽阔河面，没有任何水尺、刻度或标尺。"),
        ("far_illegible", "摄像头距水尺约40米，水尺在画面中只占高度约5%，数字完全无法辨认只是白色细条。"),
        ("pillar_only", "画面只有混凝土桥墩立柱和水面，柱子上没有任何水尺或刻度标记。"),
        ("high_above_water", "水尺安装在离水面很高的岸壁上，水尺底端距水面约2米，水面与尺面完全不相交。"),
        ("reflection_only", "平静水面倒映着岸边建筑，画面里没有任何真实水尺，只有波纹和高光。"),
        ("blur_motion", "画面严重运动模糊和失焦，水尺和数字都糊成一片无法辨认。"),
        ("mud_covered", "水尺尺面被厚厚的干泥和污垢覆盖，数字和刻线基本看不出来。"),
        ("night_pitch", "深夜几乎全黑，没有照明，水尺隐约有个轮廓但完全无法辨认任何数字。"),
        ("weeds_cover", "水尺下半段被茂密的挺水植物和杂草完全遮挡，只露出顶端一小截数字，水面与尺面相交处被植物挡住。"),
    ]
    for name, tail in negatives:
        prompt = (f"生成一张真实的水文监测摄像头拍摄照片。白天自然光，河道场景，混凝土河岸背景。{tail}"
                  "近距正面拍摄，照片真实。")
        jobs.append({"id": f"d_{name}", "category": "D_negative", "prompt": prompt,
                     "size": "1024x1024", "quality": "medium", "style": None, "level": None,
                     "advisory_range_m": None, "expect_readable": False})
    # E: multi-pole (8)
    multi = [
        ("two_poles", "画面中有两根相同的{style}并排相距约1.5米，左边一根完全在水面以上，右边一根下段浸入水中，水面恰好淹到 {lo} 与 {hi} 两道刻线正中间。"),
        ("three_poles", "画面中有三根{style}并排，只有中间一根下段浸入水中，水面恰好淹到 {lo} 与 {hi} 正中间，左右两根底部高于水面。"),
        ("pole_pillar", "一根{style}贴在粗混凝土桥墩侧面，桥墩本身无刻度，水尺下段浸水，水面恰好淹到 {lo} 与 {hi} 正中间。"),
        ("behind_grass", "两根{style}，前面一根浸水读数（水面在 {lo} 与 {hi} 正中间），后面一根被前景虚化的草叶部分遮挡但未接触水面。"),
        ("far_two_poles", "距离约10米的画面中有两根{style}，左边一根浸水（水面在 {lo} 与 {hi} 正中间），右边一根完全干燥高于水面。"),
        ("uneven_pair", "画面中有两根不同类型的水尺：一根{style}浸水（水面在 {lo} 与 {hi} 正中间），旁边一根黄色厘米尺完全悬空在岸上。"),
        ("wet_and_dry_zone", "同一画面中，一根{style}在水中（水面在 {lo} 与 {hi} 正中间），同一根尺的更远岸边还立着一根完全一样的干尺。"),
        ("group_cluster", "一组三根不同高度的{style}组成水尺组，只有最左边一根与水面相交（水面在 {lo} 与 {hi} 正中间），其余两根立在 higher 台阶上未接触水。"),
    ]
    for name, template in multi:
        desc, levels = STYLES["blue_e_m"]
        lo, hi = levels["mid"]
        prompt = ("生成一张真实的水文监测摄像头拍摄照片。" + template.format(style="白底蓝黑E型字码水尺（数字0.3至1.1，间隔0.1米，尺面印有m）", lo=lo, hi=hi) +
                  "白天自然光，近距正面拍摄，照片清晰，除水尺外无其他文字标注。")
        jobs.append({"id": f"e_{name}", "category": "E_multipole", "prompt": prompt,
                     "size": "1024x1024", "quality": "high", "style": "blue_e_m", "level": "mid",
                     "advisory_range_m": None, "expect_readable": True})
    return jobs


def run_one(job, retries=1):
    target = OUT / "images" / f"{job['id']}.png"
    if target.exists() and target.stat().st_size > 10000:
        return job["id"], "cached"
    for attempt in range(retries + 1):
        result = subprocess.run(
            ["bash", str(SKILL), "--prompt", job["prompt"], "--out", str(target),
             "--size", job["size"], "--quality", job["quality"], "--timeout-sec", "600"],
            cwd=ROOT, capture_output=True, text=True)
        if result.returncode == 0 and target.exists() and target.stat().st_size > 10000:
            return job["id"], "ok"
        print(f"FAIL {job['id']} attempt {attempt + 1}: {result.stderr.strip()[:200]}", flush=True)
    return job["id"], "failed"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--only", help="comma-separated job ids to regenerate")
    args = parser.parse_args()
    jobs = build_jobs()
    if args.only:
        keep = set(args.only.split(","))
        jobs = [j for j in jobs if j["id"] in keep]
    (OUT / "images").mkdir(parents=True, exist_ok=True)
    manifest_path = OUT / "manifest.json"
    if not manifest_path.exists():
        manifest_path.write_text(json.dumps(
            {"count": len(build_jobs()), "note": "advisory ranges are not ground truth; scoring uses VLM labels",
             "jobs": build_jobs()}, ensure_ascii=False, indent=2))
    print(f"total jobs: {len(jobs)}", flush=True)
    done = failed = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {pool.submit(run_one, job): job for job in jobs}
        for future in as_completed(futures):
            job_id, status = future.result()
            done += 1
            if status == "failed":
                failed += 1
            print(f"[{done}/{len(jobs)}] {job_id}: {status}", flush=True)
    print(f"finished, failed={failed}", flush=True)


if __name__ == "__main__":
    main()
