"""Agent 技能包：SKILL.md 渐进披露加载（agentskills.io 规范的轻量实现）。

- 内置技能随代码交付（platform/skills/），上传技能落 uploads/skills/。
- 只读取 SKILL.md 的 frontmatter（name/description）与 Markdown 正文；
  不执行技能目录中的任何脚本，不加载捆绑资源。
- 系统提示只注入技能清单（名称+描述），模型按需调用 load_skill 读取全文。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...config import settings
from ...models import AgentSkill

SKILL_FILE = "SKILL.md"
NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$")


@dataclass
class SkillContent:
    name: str
    title: str
    description: str
    body: str
    directory: Path


def builtin_skills_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "skills"


def uploaded_skills_dir() -> Path:
    return Path(settings.upload_dir) / "skills"


def parse_skill_md(text: str) -> tuple[dict, str]:
    """解析 frontmatter 与正文；frontmatter 缺失或非法时按无元数据处理。"""
    if text.startswith("---"):
        parts = text.split("---", 2)
        if len(parts) >= 3:
            try:
                meta = yaml.safe_load(parts[1]) or {}
            except yaml.YAMLError:
                meta = {}
            if isinstance(meta, dict):
                return meta, parts[2].strip()
    return {}, text.strip()


def load_skill_from_disk(directory: Path) -> SkillContent | None:
    skill_file = directory / SKILL_FILE
    if not skill_file.is_file():
        return None
    try:
        text = skill_file.read_text(encoding="utf-8")
    except OSError:
        return None
    meta, body = parse_skill_md(text)
    name = str(meta.get("name") or directory.name)
    description = str(meta.get("description") or "").strip()
    if not NAME_PATTERN.match(name) or not description:
        return None
    title = str(meta.get("title") or name)
    return SkillContent(name=name, title=title[:200], description=description[:500], body=body, directory=directory)


def sync_builtin_skills(db: Session) -> int:
    """把 platform/skills/ 下的内置技能登记进数据库；目录为空时跳过。"""
    root = builtin_skills_dir()
    if not root.is_dir():
        return 0
    existing = {
        name: (name,)
        for name in db.scalars(select(AgentSkill.name).where(AgentSkill.source == "builtin")).all()
    }
    added = 0
    for child in sorted(root.iterdir()):
        if not child.is_dir():
            continue
        skill = load_skill_from_disk(child)
        if skill is None or skill.name in existing:
            continue
        db.add(
            AgentSkill(
                name=skill.name,
                title=skill.title,
                description=skill.description,
                directory=str(child),
                source="builtin",
                enabled=True,
            )
        )
        added += 1
    if added:
        db.commit()
    return added


def active_skills(db: Session, site_id: int | None = None) -> list[SkillContent]:
    """读取已启用且站点匹配的技能内容；目录缺失或解析失败时跳过该条。"""
    stmt = select(AgentSkill).where(AgentSkill.enabled.is_(True))
    rows = db.scalars(stmt).all()
    result: list[SkillContent] = []
    for row in rows:
        if row.site_id is not None and site_id is not None and row.site_id != site_id:
            continue
        skill = load_skill_from_disk(Path(row.directory))
        if skill is None or skill.name != row.name:
            continue
        result.append(skill)
    return result


def skills_catalog_text(skills: list[SkillContent]) -> str:
    if not skills:
        return ""
    lines = ["可用技能包（调用 load_skill 工具按名称加载全文后再回答）："]
    lines += [f"- {skill.name}：{skill.description}" for skill in skills]
    return "\n".join(lines)
