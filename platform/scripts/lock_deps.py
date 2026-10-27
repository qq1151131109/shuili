"""把 requirements.txt 的直接依赖锁定为当前环境精确版本。"""

from __future__ import annotations

import importlib.metadata as metadata
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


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
        try:
            version = metadata.version(name)
        except metadata.PackageNotFoundError:
            lines.append(f"# {name}: 当前环境未安装")
            continue
        lines.append(f"{name}=={version}")
    (ROOT / "requirements.lock").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"已写入 {ROOT / 'requirements.lock'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
