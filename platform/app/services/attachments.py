"""附件保存：限制类型与大小，按业务和水库分目录。

附件通过 /uploads 的 HttpOnly Cookie 鉴权提供，不返回可长期外链的地址。
"""

from __future__ import annotations

from pathlib import Path
import uuid

from fastapi import HTTPException, UploadFile

from ..config import settings

ALLOWED_EXTENSIONS = {
    ".pdf",
    ".doc",
    ".docx",
    ".xls",
    ".xlsx",
    ".ppt",
    ".pptx",
    ".txt",
    ".csv",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
}
MAX_NAME_LENGTH = 120


async def save_attachment(file: UploadFile, category: str, site_id: int | None) -> dict:
    original = (file.filename or "附件").strip() or "附件"
    extension = Path(original).suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=422, detail="仅支持 PDF、Office 文档、图片或文本文件")
    max_bytes = max(1, settings.max_upload_mb) * 1024 * 1024
    data = await file.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail=f"附件不能超过 {settings.max_upload_mb}MB")
    if not data:
        raise HTTPException(status_code=422, detail="附件为空")
    folder = Path(settings.upload_dir) / category / (str(site_id) if site_id is not None else "global")
    folder.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid.uuid4().hex}{extension}"
    (folder / filename).write_bytes(data)
    return {
        "url": f"/uploads/{category}/{site_id if site_id is not None else 'global'}/{filename}",
        "name": original[:MAX_NAME_LENGTH],
    }
