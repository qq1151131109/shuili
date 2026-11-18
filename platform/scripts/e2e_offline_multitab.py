#!/usr/bin/env python3
"""多标签断网巡检：同一账号开两个标签页，断网各自填报、联网同时同步。

覆盖两条真实场景：
1. 两个标签先后填报不同记录（共享同一个本地队列）；
2. 两个标签**同时**打开填报弹窗——草稿按 (用户,水库,任务) 分区，两边会加载
   同一份草稿；幂等 ID 必须在入队时新铸，否则第二条要么被队列判重拒掉、
   要么联网后被服务端幂等吞掉。

联网瞬间两个标签都会收到 `online` 事件并各自全量同步，靠 Web Locks 串行、
服务端 client_uuid 唯一索引兜底。断言：服务端每个 uuid 恰好一条、两个标签
队列都清空、无页面崩溃。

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


async def open_workbench(context, base: str):
    page = await context.new_page()
    await page.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
    await page.wait_for_selector(".console-content", timeout=20000)
    await page.wait_for_timeout(1500)
    return page


async def editor_step(page) -> int:
    """当前弹窗停在第几步（0 点位 / 1 结果 / 2 照片）。恢复共享草稿时可能不在第 0 步。"""
    labels = ["点位与定位", "结果与说明", "照片与确认"]
    text = (await page.locator(".inspection-steps [aria-current='step']").inner_text()).strip()
    label = text.split(".")[-1].strip()
    return labels.index(label) if label in labels else 0


async def open_editor(page) -> None:
    # 另一标签打开过弹窗后共享草稿会存在，按钮文案变为「恢复草稿」
    fill = page.locator('button:has-text("填报记录"), button:has-text("恢复草稿")').first
    await fill.wait_for(timeout=15000)
    await fill.click()
    modal = page.locator(".ant-modal").filter(has_text="填报 ·").first
    await modal.wait_for(timeout=15000)
    if await editor_step(page) == 0:
        await modal.locator(".ant-select").first.click()
        await page.locator(".ant-select-item-option").first.wait_for(timeout=8000)
        await page.locator(".ant-select-item-option").first.click()
        await modal.get_by_role("button", name="下一步").click()
        await page.wait_for_timeout(400)


async def fill_result(page, note: str) -> None:
    modal = page.locator(".ant-modal").filter(has_text="填报 ·").first
    await modal.wait_for(timeout=15000)
    step = await editor_step(page)
    if step == 0:  # 防御：恢复的草稿理论已在第 1 步，这里兜底推进
        await modal.locator(".ant-select").first.click()
        await page.locator(".ant-select-item-option").first.wait_for(timeout=8000)
        await page.locator(".ant-select-item-option").first.click()
        await modal.get_by_role("button", name="下一步").click()
        await page.wait_for_timeout(400)
    await modal.locator(".ant-radio-button-wrapper").first.click()
    await modal.locator("textarea").first.fill(note)
    await modal.get_by_role("button", name="下一步").click()
    await page.wait_for_timeout(400)


async def save(page) -> None:
    modal = page.locator(".ant-modal").filter(has_text="填报 ·").first
    await modal.get_by_role("button", name="保存记录").click()
    await modal.locator(".ant-modal-close, .ant-modal").wait_for(timeout=15000, state="detached")
    await page.wait_for_timeout(800)


async def queue_of(page):
    raw = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
    return json.loads(raw) if raw else []


async def wait_queue_empty(pages, timeout_s: float = 20.0) -> int:
    for _ in range(int(timeout_s * 2)):
        sizes = []
        for page in pages:
            queue = await queue_of(page)
            sizes.append(len(queue))
        if all(size == 0 for size in sizes):
            return 0
        await asyncio.sleep(0.5)
    return max(sizes)


async def run(base: str) -> None:
    from playwright.async_api import async_playwright

    async with async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(headless=True, channel="chromium")
        except Exception:
            browser = await playwright.chromium.launch(headless=True, channel="chrome")
        context = await browser.new_context(viewport={"width": 1440, "height": 900})
        login = await context.new_page()
        await login.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
        await login.locator('input[type="text"]').first.fill("inspector")
        await login.locator('input[type="password"]').fill("inspector123")
        await login.locator('form button[type="submit"]').click()
        await login.wait_for_selector(".console-header", timeout=20000)
        await login.wait_for_timeout(1200)
        await login.evaluate("() => navigator.serviceWorker.ready")

        tab_a = await open_workbench(context, base)
        tab_b = await open_workbench(context, base)
        errors: list[str] = []
        for page in (tab_a, tab_b):
            page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))
        check("两个标签都进入巡检工作台", await tab_a.locator("button", has_text="填报").count() > 0 and await tab_b.locator("button", has_text="填报").count() > 0)

        await context.set_offline(True)
        await block_api_offline(context)
        # 场景一：两个标签先后填报（共享队列，uuid 各自新铸）
        await open_editor(tab_a)
        await fill_result(tab_a, "多标签先后-标签页A的记录")
        await save(tab_a)
        await open_editor(tab_b)
        await fill_result(tab_b, "多标签先后-标签页B的记录")
        await save(tab_b)
        first = await queue_of(tab_a)
        check("断网时两标签共享队列(2条)", len(first) == 2, f"count={len(first)}")
        uuids = [item.get("client_uuid") for item in first]
        check("两条记录幂等ID不同", len(set(uuids)) == 2, str(uuids))

        # 场景二：两个标签同时打开填报弹窗（共享同一份草稿）
        await open_editor(tab_a)
        await open_editor(tab_b)
        check("同时开弹窗后队列仍为2条", len(await queue_of(tab_a)) == 2)
        await fill_result(tab_a, "同时开窗-标签页A的记录")
        await save(tab_a)
        await fill_result(tab_b, "同时开窗-标签页B的记录")
        try:
            await save(tab_b)
            second_save_ok = True
        except Exception as exc:  # noqa: BLE001
            second_save_ok = False
            print("标签页B第二次保存异常：", str(exc)[:120], flush=True)
        queue_now = await queue_of(tab_b)
        check("共享草稿的两个标签都能各自入队", second_save_ok and len(queue_now) == 4, f"count={len(queue_now)}")
        uuids_all = [item.get("client_uuid") for item in queue_now]
        check("四条记录幂等ID互不相同", len(set(uuids_all)) == 4, f"distinct={len(set(uuids_all))}")
        notes = sorted(item.get("note", "") for item in queue_now)
        check("四条记录内容互不相同", len(set(notes)) == 4, str(notes))

        # 联网：两个标签同时收到 online，各自全量同步同一队列
        await context.set_offline(False)
        await unblock_api_offline(context)
        left = await wait_queue_empty([tab_a, tab_b])
        check("联网后两个标签队列都清空", left == 0, f"remaining={left}")
        check("两个标签都退出离线态", await tab_a.locator('[data-offline="true"]').count() == 0 and await tab_b.locator('[data-offline="true"]').count() == 0)

        token = httpx.post(
            f"{base}/api/auth/login", json={"username": "inspector", "password": "inspector123"}, timeout=10
        ).json()["access_token"]
        records = httpx.get(
            f"{base}/api/inspection/tasks/1/records", headers={"Authorization": f"Bearer {token}"}, timeout=10
        ).json()
        per_uuid = {}
        for row in records:
            per_uuid[row.get("client_uuid")] = per_uuid.get(row.get("client_uuid"), 0) + 1
        hits = {uuid: per_uuid.get(uuid, 0) for uuid in uuids_all}
        check("服务端每条幂等ID恰好落一条", hits and all(count == 1 for count in hits.values()), str(hits))
        saved_notes = sorted(row.get("note", "") for row in records if row.get("client_uuid") in uuids_all)
        check("服务端四条记录内容齐全", saved_notes == notes, str(saved_notes))
        check("全程无页面崩溃", not errors, "; ".join(errors[:3]))
        await browser.close()


def main() -> int:
    port = free_port()
    tmp = Path(tempfile.mkdtemp(prefix="ros-offline-multitab-"))
    server = start_server(port, tmp / "multitab.db")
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
