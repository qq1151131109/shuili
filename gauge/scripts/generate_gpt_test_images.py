"""Generate actual GPT-image fixtures through the installed skill, sequentially."""
import json
import subprocess
import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "test_data" / "water_gauge" / "gpt_image"
SKILL = Path("/Users/shenglin/.agents/skills/gpt-image-2/scripts/gen.sh")
BASE = """生成一张水利水位摄像头测试照片合集，用于测试不同水尺样式的图像识别。不是图解或矢量绘图，要像真实河道现场照片，能看见水面与水尺相交的位置。
画面严格为2列3行、6个等尺寸独立照片，无间隙、无拼贴重叠、无文字标题、无装饰边框。每个格子的水尺都占该格宽度的约25%和高度的70%，数字足够清晰。尽量高分辨率。
从左到右、从上到下分别是以下6种水尺，每个格子仅一根有效水尺：
1. 白底蓝黑色E型水尺，刻度标为米的小数，向上依次0.4、0.5、0.6、0.7、0.8、0.9、1.0、1.1，水面位于0.4与0.5之间，尺上明确印有m。
2. 白底红黑交替的E型水尺，同样是米的小数刻度，水面位于0.6与0.7之间，至少露出3个完整数字，尺上有m。
3. 黄色底黑色普通长短横刻线的厘米尺，整数标签40、50、60、70、80、90、100、110，水面位于40与50之间，尺上明确印有cm。
4. 白底黑色普通长短横刻线尺，刻度标签0.4、0.5、0.6、0.7、0.8、0.9、1.0、1.1，水面位于0.5与0.6之间，尺上明确印有m。
5. 白底黑色英尺水尺，标签1.0、2.0、3.0、4.0、5.0、6.0，水面位于2.0与3.0之间，尺上醒目印有ft，不要改成米。
6. 白底红色分米整数水尺，标签4、5、6、7、8、9、10、11，水面位于5与6之间，尺上明确印有dm。
水位越高的刻度越在上方，所有数值顺序与刻线关系保持合理。水尺下段浸入水中，不要出现悬空的水尺底端。背景为混凝土河岸、桥墩、绿色植被和河水，各格背景自然不同。
"""
PROMPTS = {"daylight": BASE + "整体条件：白天阴天散射光、较正面固定摄像头视角、正常清晰度，水面轻微波纹。",
           "challenging": BASE + "整体条件：雨后傍晚、较低照度、湿润尺面、轻微斜视透视与水面反光，保持大部分数字可见，不要变成黑乎乎的夜景。"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--camera", action="store_true", help="Generate the six camera geometry photographs instead of style sheets")
    args = parser.parse_args()
    DATA.mkdir(parents=True, exist_ok=True)
    if args.camera:
        spec = json.loads(DATA.joinpath("camera_prompts.json").read_text())
        jobs, size = spec["prompts"], spec.get("size", "1536x1024")
    else:
        DATA.joinpath("prompts.json").write_text(json.dumps(PROMPTS, ensure_ascii=False, indent=2))
        jobs, size = PROMPTS, "1024x1536"
    for name, prompt in jobs.items():
        target = DATA / f"{'camera' if args.camera else 'sheet'}_{name}.png"
        if target.exists():
            print(f"Already generated: {target}", flush=True)
            continue
        print(f"Generating GPT-image: {name}", flush=True)
        result = subprocess.run(["bash", str(SKILL), "--prompt", prompt, "--out", str(target),
                                 "--size", size, "--quality", "high", "--timeout-sec", "600"], cwd=ROOT)
        if result.returncode:
            raise SystemExit(result.returncode)
        print(f"Saved: {target}", flush=True)
