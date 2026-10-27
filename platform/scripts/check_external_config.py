"""检查语音、GB28181 与证据窗口配置是否就绪。

只读取环境变量/`.env` 是否存在，不打印值、不发起网络请求，也不代表已完成接入。
退出码：0=全部就绪；2=缺少必填项；3=仍是占位值。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

PLACEHOLDERS = ("replace", "example", "change-me", "please", "your-", "xxx", "...", "<", ">")


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("'\"")
        if key:
            values[key] = value
    return values


def classify(value: str | None) -> str:
    if value is None or not value.strip():
        return "missing"
    lowered = value.strip().lower()
    if lowered in PLACEHOLDERS or any(marker in lowered for marker in PLACEHOLDERS):
        return "placeholder"
    return "set"


def voice_required(env: dict[str, str]) -> list[str]:
    provider = (env.get("VOICE_PROVIDER") or "").strip().lower()
    if provider == "aliyun":
        return ["VOICE_PROVIDER", "VOICE_RECEIVERS", "VOICE_CALLER_ID", "ALIYUN_VOICE_ACCESS_KEY_ID", "ALIYUN_VOICE_ACCESS_KEY_SECRET"]
    return ["VOICE_PROVIDER", "VOICE_RECEIVERS", "VOICE_WEBHOOK_URL", "VOICE_API_KEY", "VOICE_CALLER_ID"]


def groups_for(env: dict[str, str]) -> dict[str, dict[str, list[str]]]:
    return {
        "voice": {
            "label": "语音电话叫应",
            "required": voice_required(env),
            "optional": ["VOICE_TEMPLATE_ID", "VOICE_TIMEOUT_SECONDS", "ALIYUN_VOICE_REGION"],
        },
        "gb28181": {
            "label": "GB28181/WVP 视频水尺",
            "required": [
                "GB28181_WVP_URL",
                "GB28181_WVP_USERNAME",
                "GB28181_WVP_PASSWORD",
                "GB28181_SIP_ID",
                "GB28181_SIP_DOMAIN",
                "GB28181_DEVICE_ID",
                "GB28181_CHANNEL_ID",
            ],
            "optional": ["GB28181_TRANSPORT", "GB28181_ZLM_URL"],
        },
        "evidence": {
            "label": "误报统计与浸泡窗口",
            "required": [
                "FALSE_ALARM_WINDOW_START",
                "FALSE_ALARM_WINDOW_END",
                "FALSE_ALARM_OWNER",
                "SOAK_WINDOW_START",
                "SOAK_WINDOW_END",
                "SOAK_OWNER",
            ],
            "optional": ["FALSE_ALARM_TRUTH_SOURCE", "SOAK_ACCEPTANCE"],
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="检查外部接入配置是否就绪（不联网、不打印值）")
    parser.add_argument("--env-file", default=str(Path(__file__).resolve().parents[1] / ".env"), help="可选 .env 文件")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    args = parser.parse_args()

    file_values = read_env_file(Path(args.env_file))
    env = {**file_values, **os.environ}
    groups = groups_for(env)
    report: dict[str, dict] = {}
    missing: list[str] = []
    placeholders: list[str] = []
    for key, spec in groups.items():
        entries = {}
        for name in spec["required"] + spec["optional"]:
            state = classify(env.get(name))
            entries[name] = {"state": state, "required": name in spec["required"]}
            if state == "missing" and name in spec["required"]:
                missing.append(name)
            if state == "placeholder" and name in spec["required"]:
                placeholders.append(name)
        report[key] = {"label": spec["label"], "entries": entries}

    ready = not missing and not placeholders
    if args.json:
        print(json.dumps({"ready": ready, "groups": report, "missing": missing, "placeholders": placeholders}, ensure_ascii=False, indent=2))
    else:
        print("外部接入配置检查（只检查存在性，不联网，不打印值）")
        print(f"配置文件：{args.env_file}" + ("" if Path(args.env_file).exists() else "（不存在，仅检查环境变量）"))
        for key, item in report.items():
            states = [entry["state"] for entry in item["entries"].values() if entry["required"]]
            status = "就绪" if all(state == "set" for state in states) else "未就绪"
            print(f"\n[{item['label']}] {status}")
            for name, entry in item["entries"].items():
                mark = "✓" if entry["state"] == "set" else ("!" if entry["state"] == "placeholder" else "✗")
                suffix = "（必填）" if entry["required"] else "（可选）"
                print(f"  {mark} {name} {suffix}：{entry['state']}")
        if missing:
            print("\n缺少必填项：" + "、".join(missing))
        if placeholders:
            print("仍为占位值：" + "、".join(placeholders))
        if ready:
            print("\n结论：配置项已齐全；仍需逐项联调验证，不能仅凭配置判断接入成功。")

    if placeholders:
        return 3
    if missing:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
