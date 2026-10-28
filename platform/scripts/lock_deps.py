"""把 requirements.txt 的直接依赖锁定为当前环境精确版本。"""

from __future__ import annotations

import importlib.metadata as metadata
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 依赖行形如 "pydantic-ai-slim[openai,mcp]>=2.62,<3"；extras 必须保留进 lock，
# 否则按 lock 安装的环境缺 fastmcp/openai，服务端 import 直接失败。
_REQ_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?")


def lock_line(line: str) -> str | None:
    """把 requirements.txt 一行需求转成锁定行；无法解析或未安装时返回 None。"""
    match = _REQ_RE.match(line.strip())
    if match is None:
        return None
    name, extras = match.group(1), match.group(2) or ""
    try:
        version = metadata.version(name)
    except metadata.PackageNotFoundError:
        return None
    return f"{name}{extras}=={version}"


def main() -> int:
    lines = [
        "# 由 scripts/lock_deps.py 生成；用于可复现构建。",
        "# 安装：pip install -r requirements.lock",
    ]
    for raw in (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        name = re.split(r"[<>=!\[;]", line, maxsplit=1)[0].strip()
        locked = lock_line(line)
        if locked is None:
            lines.append(f"# {name}: 当前环境未安装")
            continue
        lines.append(locked)
    (ROOT / "requirements.lock").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {ROOT / 'requirements.lock'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
