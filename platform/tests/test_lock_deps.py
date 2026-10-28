from __future__ import annotations

import importlib.metadata as metadata
import importlib.util
import sys
from pathlib import Path

_lock_deps_path = Path(__file__).resolve().parents[1] / "scripts" / "lock_deps.py"
_spec = importlib.util.spec_from_file_location("lock_deps", _lock_deps_path)
lock_deps = importlib.util.module_from_spec(_spec)
sys.modules.setdefault("lock_deps", lock_deps)
_spec.loader.exec_module(lock_deps)


def test_lock_line_keeps_extras():
    version = metadata.version("pydantic-ai-slim")
    assert lock_deps.lock_line("pydantic-ai-slim[openai,mcp]>=2.62,<3") == (
        f"pydantic-ai-slim[openai,mcp]=={version}"
    )


def test_lock_line_plain_requirement():
    version = metadata.version("fastapi")
    assert lock_deps.lock_line("fastapi>=0.115") == f"fastapi=={version}"


def test_lock_line_uninstalled_package_returns_none():
    assert lock_deps.lock_line("definitely-not-installed-xyz>=1.0") is None


def test_generated_lock_matches_requirements_txt():
    """lock 里的锁定行必须能由 requirements.txt 现行内容重新生成（extras 不丢）。"""
    root = _lock_deps_path.parents[1]
    requirements = [
        line.strip()
        for line in (root / "requirements.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    locked = [
        line
        for line in (root / "requirements.lock").read_text(encoding="utf-8").splitlines()
        if line and not line.startswith("#")
    ]
    assert locked == [lock_deps.lock_line(line) for line in requirements]
