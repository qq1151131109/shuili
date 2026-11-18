#!/usr/bin/env python3
"""localStorage 写满时的兜底：用真实配额打满，验证各处写入失败都不炸、不丢数据。

- 在线打满后刷新：水库列表/巡检工作台照常可用（持久化失败只影响下次离线记忆）；
- 断网打满后填报：保存被拒但有明确提示，弹窗与已填内容保留，队列不被破坏；
- 释放空间后重试：同一条记录成功入队并同步。

依赖 playwright；服务与数据库都是临时目录，不污染开发库。
"""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))
from e2e_smoke import block_api_offline, free_port, start_server, unblock_api_offline  # noqa: E402

FAILURES: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("PASS" if ok else "FAIL"), "|", name, "|", detail, flush=True)
    if not ok:
        FAILURES.append(name)


FILL_JS = """
() => {
  // 递降块粒度(512KB→1B)把 localStorage 打到真实配额：粗粒度会留下几百 KB
  // 空隙，草稿/队列这类小写入照样成功，测不到配额路径。
  const keys = [];
  let seq = 0;
  for (const size of [512 * 1024, 64 * 1024, 1024, 64, 1]) {
    try {
      for (let i = 0; i < 4096; i++) {
        const key = 'ros_quota_filler_' + (seq++);
        localStorage.setItem(key, 'x'.repeat(size));
        keys.push(key);
      }
    } catch (e) { /* 该粒度写满，换更细的 */ }
  }
  // 逐字节确认：连 1 字节的新键都写不进去才算真满
  let full = false;
  try { localStorage.setItem('ros_quota_probe', 'x'); } catch (e) { full = true; }
  if (!full) { localStorage.removeItem('ros_quota_probe'); }
  return { keys, full };
}
"""

RELEASE_JS = """
() => {
  const removed = [];
  for (let i = 0; i < 256; i++) {
    const key = 'ros_quota_filler_' + i;
    if (localStorage.getItem(key) !== null) { localStorage.removeItem(key); removed.push(key); }
  }
  return removed;
}
"""


async def run(base: str) -> None:
    from playwright.async_api import async_playwright

    async with async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(headless=True, channel="chromium")
        except Exception:
            browser = await playwright.chromium.launch(headless=True, channel="chrome")
        context = await browser.new_context(viewport={"width": 1440, "height": 900})
        page = await context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))
        await page.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
        await page.locator('input[type="text"]').first.fill("inspector")
        await page.locator('input[type="password"]').fill("inspector123")
        await page.locator('form button[type="submit"]').click()
        await page.wait_for_selector(".console-header", timeout=20000)
        await page.wait_for_timeout(1200)
        await page.evaluate("() => navigator.serviceWorker.ready")
        await page.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
        await page.wait_for_selector(".console-content", timeout=20000)
        await page.wait_for_timeout(1500)

        # 1) 在线打满存储后整页刷新：控制台必须照常可用
        filler = await page.evaluate(FILL_JS)
        check("已把 localStorage 打到真实配额", filler["full"] is True and len(filler["keys"]) > 0, f"chunks={len(filler['keys'])}")
        try:
            await page.reload(wait_until="domcontentloaded", timeout=20000)
        except Exception as exc:  # noqa: BLE001
            print("reload 异常：", str(exc)[:120], flush=True)
        await page.wait_for_timeout(2500)
        check("在线+存储满：刷新后仍是控制台", await page.locator(".console-header").count() == 1)
        check("在线+存储满：不是登录页", await page.locator('input[type="password"]').count() == 0)
        check("在线+存储满：巡检工作台可用(有填报入口)", await page.locator("button", has_text="填报").count() > 0)

        # 2) 断网打满后填报：保存被明确拒绝，内容保留，队列不被破坏
        await context.set_offline(True)
        await block_api_offline(context)
        try:
            await page.reload(wait_until="domcontentloaded", timeout=20000)
        except Exception as exc:  # noqa: BLE001
            print("离线 reload 异常：", str(exc)[:120], flush=True)
        await page.wait_for_timeout(3000)
        check("断网+存储满：离线会话仍可用", await page.locator('[data-offline="true"]').count() == 1)
        before = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")

        fill = page.locator("button", has_text="填报").first
        if not await fill.count():
            check("断网+存储满：仍能打开填报", False, "任务缓存来自本机，应有填报入口")
            await browser.close()
            return
        await fill.click()
        modal = page.locator(".ant-modal").filter(has_text="填报 ·").first
        await modal.wait_for(timeout=15000)
        await modal.locator(".ant-select").first.click()
        await page.locator(".ant-select-item-option").first.wait_for(timeout=8000)
        await page.locator(".ant-select-item-option").first.click()
        await modal.get_by_role("button", name="下一步").click()
        await page.wait_for_timeout(400)
        await modal.locator(".ant-radio-button-wrapper").first.click()
        await modal.locator("textarea").first.fill("存储写满时填的记录")
        await modal.get_by_role("button", name="下一步").click()
        await page.wait_for_timeout(400)
        await modal.get_by_role("button", name="保存记录").click()
        await page.wait_for_timeout(1200)

        alert = modal.locator(".ant-alert").filter(has_text="写入失败")
        check("保存被拒时有明确提示", await alert.count() >= 1, f"alerts={await modal.locator('.ant-alert').count()}")
        check("弹窗保留已填内容", await modal.locator("textarea").first.input_value() == "存储写满时填的记录")
        after = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
        check("队列原文未被破坏", (after or "[]") == (before or "[]"), f"before={before and 'kept'} after={after and 'kept'}")

        # 3) 释放空间后重试保存：成功入队
        await page.evaluate(RELEASE_JS)
        await modal.get_by_role("button", name="保存记录").click()
        await page.wait_for_timeout(1500)
        raw = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
        queue = json.loads(raw) if raw else []
        uuid = queue[0].get("client_uuid") if queue else ""
        check("释放空间后重试入队成功", len(queue) == 1 and bool(uuid), f"count={len(queue)}")

        # 4) 联网同步
        await context.set_offline(False)
        await unblock_api_offline(context)
        for _ in range(30):
            await page.wait_for_timeout(500)
            raw = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
            if raw and not json.loads(raw):
                break
        left = json.loads(raw) if raw else []
        check("联网后队列清空", len(left) == 0, f"remaining={len(left)}")
        token = httpx.post(
            f"{base}/api/auth/login", json={"username": "inspector", "password": "inspector123"}, timeout=10
        ).json()["access_token"]
        records = httpx.get(
            f"{base}/api/inspection/tasks/1/records", headers={"Authorization": f"Bearer {token}"}, timeout=10
        ).json()
        hits = [row for row in records if row.get("client_uuid") == uuid]
        check("服务端该 client_uuid 只落一条", len(hits) == 1, f"count={len(hits)}")
        if hits:
            print("服务端记录：", {key: hits[0].get(key) for key in ("id", "note", "is_backfill")}, flush=True)
        check("全程无页面崩溃", not errors, "; ".join(errors[:3]))
        await browser.close()


def main() -> int:
    port = free_port()
    tmp = Path(tempfile.mkdtemp(prefix="ros-offline-quota-"))
    server = start_server(port, tmp / "quota.db")
    base = f"http://127.0.0.1:{port}"
    print("server:", base, flush=True)
    try:
        asyncio.run(run(base))
    finally:
        server.terminate()
        try:
            server.wait(timeout=15)
        except Exception:
            server.kill()
    print(f"\nSUMMARY fail={len(FAILURES)}", flush=True)
    return 0 if not FAILURES else 1


if __name__ == "__main__":
    sys.exit(main())
