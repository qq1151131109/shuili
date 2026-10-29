#!/usr/bin/env python3
"""浏览器端冒烟：登录、逐页渲染与指标接口。

依赖：playwright（python -m playwright install chromium）。
脚本会自行启动临时 SQLite 服务，不污染开发库。
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import httpx

PLATFORM_DIR = Path(__file__).resolve().parents[1]
VIEWS = {
    "overview": "当前水位",
    "gis": "工程一张图",
    "risk": "危险源",
    "dike": "堤防",
    "operations": "运维健康分",
    "profile": "一库一档",
    "forecast": "预报",
    "alarms": "待处理",
    "reports": "整编报告",
    "inspection": "巡检工作台",
    "twin": "定位测点",
    "video-gauge": "水尺点位",
    "capacity": "库容曲线",
    "monitoring/gate": "当前开度",
    "forecast/capacity": "纳雨能力",
    "forecast/inversion": "正反演分析",
    "devices/video": "绑定测站",
    "devices/ingest": "接入批次",
    "registry": "水库名录",
    "duty": "叫应台账",
    "dispatch": "调度计划",
    "monitoring/weather": "接入清单",
    "emergency": "预案与演练资料",
    "duty/briefing": "值班一页纸",
    "supply": "生态流量核定",
    "multi-site": "多库总览",
    "assessment": "历史存档",
    "supervision": "问题清单",
    "monitoring/termite": "监测点",
    "monitoring/intrusion": "告警记录",
    "forecast/dambreak": "溃坝影响",
    "dangerous": "病险",
    "decommission": "降等报废",
    "monitoring/quality": "质量",
    "management": "管理台账",
    "knowledge": "知识库",
}


# 布局冒烟只挑表格密集或含多按钮操作列的页面：列宽挤压、操作按钮折行、
# 页面级横向溢出这三类缺陷都只在这几页真实出现过，全量跑 36 页徒增耗时。
LAYOUT_VIEWS = {
    "overview": "当前水位",
    "monitoring/rain": "过程线",
    "alarms": "待处理",
    "inspection": "巡检工作台",
    "dispatch": "调度计划",
    "operations": "运维健康分",
    "devices": "设备运行监控",
    "users": "账号",
    "duty": "叫应台账",
    "supervision": "问题清单",
    "management": "管理台账",
    "multi-site": "多库总览",
}

# 页面横向溢出时，找出真正把文档撑宽的元素。横向滚动容器（宽表）里的子元素
# 属于正常滚动，必须排除，否则每张宽表都会误报。
LAYOUT_PROBE = """
() => {
  const vw = window.innerWidth;
  const doc = document.scrollingElement || document.documentElement;
  const overflow = doc.scrollWidth - vw;
  const scrollable = (el) => {
    const style = getComputedStyle(el);
    if (!['auto', 'scroll', 'hidden'].includes(style.overflowX)) return false;
    return el.scrollWidth > el.clientWidth + 1;
  };
  const offenders = [];
  if (overflow > 1) {
    for (const el of document.querySelectorAll('body *')) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.right <= vw + 1) continue;
      let clipped = false;
      for (let parent = el.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (scrollable(parent)) { clipped = true; break; }
      }
      if (!clipped) {
        const tag = el.tagName.toLowerCase();
        const cls = (el.className && typeof el.className === 'string' ? el.className : '').split(' ').filter(Boolean).slice(0, 3).join('.');
        offenders.push(`${tag}${cls ? '.' + cls : ''} right=${Math.round(rect.right)} w=${Math.round(rect.width)} text=${(el.textContent || '').trim().slice(0, 24)}`);
      }
      if (offenders.length >= 6) break;
    }
  }
  // antd 会给两字中文按钮自动插空格（「关 闭」）；ConfigProvider 关掉后不应再出现。
  const spacedButtons = [];
  for (const button of document.querySelectorAll('.ant-btn')) {
    const text = (button.textContent || '').trim();
    if (/^[\\u4e00-\\u9fa5]\\s[\\u4e00-\\u9fa5]$/.test(text)) spacedButtons.push(text);
  }
  // 操作列按钮被挤成一列排开，是列宽不足最直观的症状。
  let actionRows = 0, actionSample = '';
  for (const cell of document.querySelectorAll('.ant-table-tbody .ant-table-cell')) {
    const buttons = cell.querySelectorAll('.ant-btn');
    if (buttons.length < 2) continue;
    const tops = new Set([...buttons].map((b) => Math.round(b.getBoundingClientRect().top)));
    if (tops.size > actionRows) {
      actionRows = tops.size;
      actionSample = (cell.textContent || '').trim().slice(0, 40);
    }
  }
  // 窄屏不按文案等待，就得防「绿着但白屏」：量正文长度并检测错误边界。
  const content = document.querySelector('.console-content');
  const textLength = content ? (content.innerText || '').trim().length : 0;
  const resultTitle = ((content && content.querySelector('.ant-result-title')?.textContent) || '').trim();
  return { overflow, offenders, spacedButtons: [...new Set(spacedButtons)], actionRows, actionSample, textLength, resultTitle };
}
"""


async def check_layout(page, view: str, marker: str | None, label: str, issues: list, enforce_action_rows: bool) -> dict:
    await page.goto(f"{page.url.split('#')[0]}#/{view}", wait_until="domcontentloaded")
    # 等外壳装载完成再量，否则量到的是「正在加载模块…」这种占位态。
    await page.wait_for_function("() => !document.querySelector('.boot-screen')", timeout=15000)
    if marker is None:
        # 窄屏会把表格换成卡片，表头文案不再出现，只能靠上面的装载等待兜底。
        await page.locator(".console-content").first.wait_for(timeout=15000)
    else:
        await page.locator(".console-content", has_text=marker).first.wait_for(timeout=15000)
    # 表格与卡片按需渲染，等一拍让布局稳定，避免量到过渡中的宽度。
    await page.wait_for_timeout(350 if marker else 600)
    probe = await page.evaluate(LAYOUT_PROBE)
    if probe["overflow"] > 1:
        issues.append(f"{label} #/{view} 页面横向溢出 {probe['overflow']}px：{' | '.join(probe['offenders']) or '未定位到具体元素'}")
    if probe["spacedButtons"]:
        issues.append(f"{label} #/{view} 两字中文按钮被插入空格：{'、'.join(probe['spacedButtons'])}")
    if probe["resultTitle"]:
        issues.append(f"{label} #/{view} 渲染到错误边界：{probe['resultTitle']}")
    elif probe["textLength"] < 40:
        issues.append(f"{label} #/{view} 正文只有 {probe['textLength']} 字，疑似白屏")
    # 只在桌面宽度断言折行：390 下操作按钮堆成两三行是宽度所限的合理结果，不算缺陷。
    if enforce_action_rows and probe["actionRows"] > 1:
        issues.append(f"{label} #/{view} 操作列按钮折成 {probe['actionRows']} 行：{probe['actionSample']}")
    return probe


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def start_server(port: int, database: Path) -> subprocess.Popen:
    env = {
        **os.environ,
        "DATABASE_URL": f"sqlite:///{database}",
        "SEED_DEMO": "1",
        "USE_ALEMBIC": "0",
        "JWT_SECRET": "e2e-secret-please-override-0123456789abcdef",
        "INGEST_API_KEY": "e2e-ingest-key",
        "UPLOAD_DIR": str(database.parent / "uploads"),
    }
    process = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=PLATFORM_DIR,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    deadline = time.time() + 60
    while time.time() < deadline:
        if process.poll() is not None:
            output = process.stdout.read() if process.stdout else ""
            raise RuntimeError(f"服务启动失败：{output[-2000:]}")
        try:
            response = httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=1.0)
            if response.status_code == 200:
                return process
        except Exception:
            pass
        time.sleep(0.5)
    process.terminate()
    raise RuntimeError("服务启动超时")


async def run_browser(base_url: str) -> dict:
    from playwright.async_api import async_playwright

    result = {"views": [], "console_errors": []}
    async with async_playwright() as playwright:
        try:
            browser = await playwright.chromium.launch(headless=True)
        except Exception:
            # 本地未下载 Playwright 浏览器时，退回系统 Chrome；CI 仍用自带 Chromium
            browser = await playwright.chromium.launch(headless=True, channel="chrome")
        page = await browser.new_page(viewport={"width": 1440, "height": 900})
        page.on(
            "console",
            lambda message: result["console_errors"].append(
                f"{message.text} @ {message.location.get('url', '')}"
            )
            if message.type == "error"
            else None,
        )
        page.on("pageerror", lambda error: result["console_errors"].append(str(error)))
        await page.goto(base_url, wait_until="domcontentloaded")
        await page.locator('input[type="password"]').fill("admin123")
        await page.locator('form button[type="submit"]').click()
        # 登录后的默认入口是三维大屏，控制台要显式打开控制台路由。
        await page.wait_for_selector(".twin-screen", timeout=20000)
        if "#/twin-screen" not in page.url:
            raise AssertionError(f"登录后未默认进入大屏：{page.url}")
        result["default_landing"] = "twin-screen"
        await page.goto(f"{base_url}/#/overview", wait_until="domcontentloaded")
        await page.wait_for_selector(".console-header", timeout=20000)

        for view, marker in VIEWS.items():
            await page.goto(f"{base_url}/#{view}", wait_until="domcontentloaded")
            # 等目标文案真正出现，不用固定延时：lazy chunk 慢一点就会误报（实测同一次跑
            # 会随机停在闸门页或视频通道页）。
            try:
                await page.locator(".console-content", has_text=marker).first.wait_for(timeout=15000)
            except Exception:
                text = await page.locator(".console-content").inner_text()
                raise AssertionError(f"页面 {view} 未出现预期内容：{marker}；实际前 300 字：{text[:300]}")
            result["views"].append(view)

        await page.goto(f"{base_url}/#/meeting", wait_until="domcontentloaded")
        try:
            # 不能拿 body 的可见性判断：会商页整页 fixed 定位，body 高度是 0，
            # Playwright 会判成 hidden（实测会偶发超时）。
            await page.locator(".meeting-shell", has_text="会商视图").first.wait_for(timeout=15000)
        except Exception:
            raise AssertionError("会商视图未渲染")
        result["meeting"] = True

        # 布局回归：桌面抽查表格密集页，390 扫全部页面。视口用 set_viewport_size
        # 复用同一个 page，避免新开上下文丢掉内存里的访问令牌。
        layout_issues: list[str] = []
        action_rows = {}
        desktop_overflow: list[int] = []
        mobile_overflow: list[int] = []
        for view, marker in LAYOUT_VIEWS.items():
            probe = await check_layout(page, view, marker, "1440×900", layout_issues, True)
            action_rows[view] = probe["actionRows"]
            desktop_overflow.append(probe["overflow"])
        await page.set_viewport_size({"width": 390, "height": 844})
        # 390 扫全部页面：溢出最容易藏在没被桌面抽查到的页里；折行不在此处断言。
        for view in VIEWS:
            probe = await check_layout(page, view, None, "390×844", layout_issues, False)
            mobile_overflow.append(probe["overflow"])
        await page.set_viewport_size({"width": 1440, "height": 900})
        result["layout_issues"] = layout_issues
        result["action_rows"] = action_rows
        # 把扫描范围和最大溢出写进结果，避免门禁空跑时看起来一样是绿的。
        result["layout_scanned"] = {"1440×900": len(desktop_overflow), "390×844": len(mobile_overflow)}
        result["max_overflow"] = {"1440×900": max(desktop_overflow), "390×844": max(mobile_overflow)}

        # 顶栏常驻入口直接进全屏大屏，整屏只有三维画面。
        await page.goto(f"{base_url}/#/overview", wait_until="domcontentloaded")
        await page.wait_for_timeout(600)
        entry = page.locator('[data-testid="twin-entry"]')
        if not await entry.count():
            raise AssertionError("控制台顶栏缺少数字孪生入口")
        await entry.click()
        await page.wait_for_timeout(900)
        if "#/twin-screen" not in page.url:
            raise AssertionError(f"顶栏入口未进入大屏：{page.url}")
        if not await page.locator(".twin-screen").count():
            raise AssertionError("大屏页面未渲染")
        if not await page.locator(".twin-screen-frame").count():
            raise AssertionError("大屏未挂载三维 iframe")
        if await page.locator(".console-sider, .console-header").count():
            raise AssertionError("大屏仍渲染了控制台外壳")
        # 大屏的「返回后台」回到控制台，不留在三维里。
        await page.keyboard.press("Escape")
        await page.wait_for_selector(".console-header", timeout=10000)
        if "#/overview" not in page.url:
            raise AssertionError(f"大屏退出后未回控制台：{page.url}")
        result["twin_screen"] = True

        metrics = await page.request.get(f"{base_url}/api/metrics")
        result["metrics_status"] = metrics.status
        result["metrics_has_http"] = "ros_http_requests_total" in await metrics.text()
        await browser.close()
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--keep-server", action="store_true")
    args = parser.parse_args()

    port = free_port()
    with tempfile.TemporaryDirectory(prefix="ros-e2e-") as tmp:
        database = Path(tmp) / "e2e.db"
        process = start_server(port, database)
        try:
            import asyncio

            summary = asyncio.run(run_browser(f"http://127.0.0.1:{port}"))
            print(json.dumps(summary, ensure_ascii=False, indent=2))
            if summary["console_errors"]:
                raise SystemExit(f"浏览器控制台错误：{summary['console_errors']}")
            if summary["metrics_status"] != 200 or not summary["metrics_has_http"]:
                raise SystemExit("指标接口校验失败")
            if summary["layout_issues"]:
                raise SystemExit("布局回归：" + "\n".join(summary["layout_issues"]))
        finally:
            if not args.keep_server:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()


if __name__ == "__main__":
    main()
