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


def test_lock_matches_requirements_constraints():
    """lock 必须覆盖 requirements 的全部直接依赖，且版本满足约束。

    只比对两个文件，不读当前环境版本：CI 会安装满足范围的最新版，
    和环境逐版本比对会让测试随上游发布随机变红。
    """
    root = _lock_deps_path.parents[1]
    requirements = (root / "requirements.txt").read_text(encoding="utf-8")
    locked = (root / "requirements.lock").read_text(encoding="utf-8")
    assert lock_deps.verify_lock(requirements, locked) == []


def test_lock_verification_catches_version_and_extras_drift():
    assert lock_deps.verify_lock("fastapi>=0.115\n", "fastapi==0.1.0\n")
    assert lock_deps.verify_lock("pydantic-ai-slim[openai,mcp]>=2.62,<3\n", "pydantic-ai-slim==2.62.0\n")
    assert lock_deps.verify_lock("fastapi>=0.115\n", "fastapi==0.115.0\nextra-pkg==1.0\n")
