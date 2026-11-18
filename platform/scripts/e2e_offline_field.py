#!/usr/bin/env python3
"""断网巡检现场场景：作业中没网/标签被系统杀掉，重新打开还能补填并同步。

与 `e2e_offline_queue.py`（在线→断网保存→联网同步）互补，这条走的是
「离线冷启动」：整页刷新会丢掉内存里的访问令牌，必须靠本地缓存会话进入，
再靠本机缓存的任务与点位填报，最后联网把队列同步回服务端。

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


async def run(base: str) -> None:
    from playwright.async_api import async_playwright

    async with async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(headless=True, channel="chromium")
        except Exception:
            browser = await playwright.chromium.launch(headless=True, channel="chrome")
        context = await browser.new_context(viewport={"width": 1440, "height": 900})
        page = await context.new_page()
        resource_errors = []
        page.on('pageerror', lambda error: resource_errors.append(str(error)))
        page.on('requestfailed', lambda request: resource_errors.append(f'{request.url}: {request.failure}') if '/console/' in request.url else None)
        await page.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
        await page.locator('input[type="text"]').first.fill("inspector")
        await page.locator('input[type="password"]').fill("inspector123")
        await page.locator('form button[type="submit"]').click()
        await page.wait_for_selector(".console-header", timeout=20000)
        await page.wait_for_timeout(1200)
        # 等 service worker 完成预缓存，否则断网后壳不完整
        await page.evaluate("() => navigator.serviceWorker.ready")
        await page.goto(f"{base}/#/inspection", wait_until="domcontentloaded")
        await page.wait_for_selector(".console-content", timeout=20000)
        # 在线填报入口可用意味着任务、路线、点位与记录均已取到；同时确认同一用户/水库缓存完整。
        await page.locator('button', has_text='填报').first.wait_for(state='visible', timeout=20000)
        check("在线时能拿到巡检任务", True)
        await page.wait_for_function(
            """() => {
              const user = JSON.parse(localStorage.getItem('ros_offline_user_v1') || 'null')?.user;
              const site = localStorage.getItem('ros_site_id');
              const cache = JSON.parse(localStorage.getItem(`ros_inspection_cache_v2:${user?.id}:${site}`) || 'null');
              return cache?.tasks?.length && cache?.routes?.length && cache?.points?.length
                && cache.tasks.some(task => Array.isArray(cache.recordsByTask?.[task.id]));
            }""",
            timeout=20000,
        )

        await context.set_offline(True)
        await block_api_offline(context)
        # 冷启动时显式送达离线事件，覆盖查询库已经感知断网的情况；不能碰巧靠默认在线态取缓存。
        await page.add_init_script("window.addEventListener('load', () => window.dispatchEvent(new Event('offline')), { once: true })")
        try:
            await page.reload(wait_until="domcontentloaded", timeout=20000)
        except Exception as exc:  # noqa: BLE001 - 断网刷新本身就允许失败，后面用 DOM 判断
            print("reload 异常：", str(exc)[:120], flush=True)
        await page.wait_for_timeout(3000)
        check("断网重开后控制台外壳仍在", await page.locator(".console-header").count() == 1)
        check("断网重开不是登录页", await page.locator('input[type="password"]').count() == 0)
        check("断网重开显示离线标识", await page.locator('[data-offline="true"]').count() == 1)

        fill = page.locator("button", has_text="填报").first
        try:
            # CI 冷启动要加载缓存壳 + lazy chunk，固定 3 秒不够；等按钮出现。
            await fill.wait_for(timeout=20000)
        except Exception:
            keys = await page.evaluate("() => Object.keys(localStorage)")
            site = await page.evaluate("() => localStorage.getItem('ros_site_id')")
            body = (await page.locator('.console-content').inner_text())[:4000].replace("\n", " / ")
            cache_summary = await page.evaluate("""() => {
              const key = Object.keys(localStorage).find(key => key.startsWith('ros_inspection_cache_v2'));
              const cache = JSON.parse(localStorage.getItem(key) || 'null');
              return { online: navigator.onLine, cache: cache && {
                tasks: cache.tasks, routes: cache.routes, points: cache.points?.length,
                records: Object.keys(cache.recordsByTask || {})
              }};
            }""")
            check("断网重开后仍能填报", False, f"site={site} keys={keys} cache={cache_summary} errors={resource_errors} body={body}")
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
        await modal.locator("textarea").first.fill("断网重开后补填的记录")
        await modal.get_by_role("button", name="下一步").click()
        await page.wait_for_timeout(400)
        await modal.get_by_role("button", name="保存记录").click()
        await page.wait_for_timeout(1500)

        raw = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
        queue = json.loads(raw) if raw else []
        uuid = queue[0].get("client_uuid") if queue else ""
        check(
            "断网填报进入本地队列",
            len(queue) == 1 and bool(uuid) and queue[0].get("site_id") == 1 and queue[0].get("status") == "normal",
            f"count={len(queue)}",
        )

        await context.set_offline(False)
        await unblock_api_offline(context)
        await page.wait_for_timeout(4000)
        if await page.locator('[data-offline="true"]').count():
            sync = page.get_by_role("button", name="同步我的记录").first
            if await sync.count() and await sync.is_enabled():
                await sync.click()
                await page.wait_for_timeout(2500)
        raw_after = await page.evaluate("() => localStorage.getItem('ros_inspection_queue_v1')")
        left = json.loads(raw_after) if raw_after else []
        check("联网后队列清空", len(left) == 0, f"remaining={len(left)}")
        check("联网后退出离线态", await page.locator('[data-offline="true"]').count() == 0)

        token = httpx.post(
            f"{base}/api/auth/login", json={"username": "inspector", "password": "inspector123"}, timeout=10
        ).json()["access_token"]
        records = httpx.get(
            f"{base}/api/inspection/tasks/1/records", headers={"Authorization": f"Bearer {token}"}, timeout=10
        ).json()
        hits = [row for row in records if row.get("client_uuid") == uuid]
        check("服务端该 client_uuid 只落一条", len(hits) == 1, f"count={len(hits)}")
        if hits:
            print("服务端记录：", {key: hits[0].get(key) for key in ("id", "status", "note", "is_backfill")}, flush=True)
        await browser.close()


def main() -> int:
    port = free_port()
    tmp = Path(tempfile.mkdtemp(prefix="ros-offline-field-"))
    server = start_server(port, tmp / "field.db")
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
