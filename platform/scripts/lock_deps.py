"""把 requirements.txt 的直接依赖锁定为当前环境精确版本。"""

from __future__ import annotations

import importlib.metadata as metadata
import re
from pathlib import Path

from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

ROOT = Path(__file__).resolve().parents[1]

# 依赖行形如 "pydantic-ai-slim[openai,mcp]>=2.62,<3"；extras 必须保留进 lock，
# 否则按 lock 安装的环境缺 fastmcp/openai，服务端 import 直接失败。
_REQ_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?(.*)$")
_LOCK_RE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?==([^\s;]+)")


def parse_requirement(line: str) -> tuple[str, str, str] | None:
    """拆分需求行为 (name, extras, specifier)。"""
    match = _REQ_RE.match(line.strip())
    if match is None:
        return None
    name, extras, specifier = match.group(1), match.group(2) or "", (match.group(3) or "").strip()
    return name, extras, specifier


def lock_line(line: str, version: str | None = None) -> str | None:
    """把 requirements.txt 一行需求转成锁定行；可传版本，否则取当前环境版本。"""
    parsed = parse_requirement(line)
    if parsed is None:
        return None
    name, extras, _specifier = parsed
    if version is None:
        try:
            version = metadata.version(name)
        except metadata.PackageNotFoundError:
            return None
    return f"{name}{extras}=={version}"


def _lock_entries(lock_text: str) -> dict[str, tuple[str, str, str]]:
    entries: dict[str, tuple[str, str, str]] = {}
    for raw in lock_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        match = _LOCK_RE.match(line)
        if match is None:
            continue
        name, extras, version = match.group(1), match.group(2) or "", match.group(3)
        entries[name.lower()] = (name, extras, version)
    return entries


def verify_lock(requirements_text: str, lock_text: str) -> list[str]:
    """校验 lock 与 requirements 是否一致：名称/extras 对应、版本满足约束。

    只比对文件，不读取当前环境版本——CI 安装的是满足范围的最新版，
    和环境比对会让测试随发布节奏随机变红。
    """
    entries = _lock_entries(lock_text)
    problems: list[str] = []
    expected: set[str] = set()
    for raw in requirements_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parsed = parse_requirement(line)
        if parsed is None:
            problems.append(f"无法解析需求：{line}")
            continue
        name, extras, specifier = parsed
        key = name.lower()
        expected.add(key)
        entry = entries.get(key)
        if entry is None:
            problems.append(f"{name} 缺少锁定行")
            continue
        locked_name, locked_extras, version = entry
        if locked_extras != extras:
            problems.append(f"{name} extras 不一致：需求 {extras or '-'} / lock {locked_extras or '-'}")
        if specifier:
            try:
                spec = SpecifierSet(specifier)
            except InvalidSpecifier:
                problems.append(f"{name} 版本约束无法解析：{specifier}")
                continue
            try:
                parsed_version = Version(version)
            except InvalidVersion:
                problems.append(f"{name} 锁定版本非法：{version}")
                continue
            if not spec.contains(parsed_version):
                problems.append(f"{name}=={version} 不满足 {specifier}")
    for key, (name, _extras, _version) in entries.items():
        if key not in expected:
            problems.append(f"lock 中存在 requirements 未声明的依赖：{name}")
    return problems


def main() -> int:
    lines = [
        "# 由 scripts/lock_deps.py 生成；用于可复现构建。",
        "# 安装：pip install -r requirements.lock",
    ]
    for raw in (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parsed = parse_requirement(line)
        name = parsed[0] if parsed else line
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
