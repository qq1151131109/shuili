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
    "devices/config": "设备配置",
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
    "devices/config": "设备配置",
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


async def block_api_offline(context) -> None:
    """Playwright 的 set_offline 不会拦住 Service Worker 发起的 fetch：

    三维/控制台的 SW 会把 /api/ 透传成真实请求，断网模拟下仍可能打到服务端并
    返回 401，触发前端按设计退出离线会话。真实断网是所有请求失败，所以测试里
    显式 abort API 请求，模拟一致的网络条件。
    """
    await context.route("**/api/**", lambda route: route.abort())


async def unblock_api_offline(context) -> None:
    await context.unroute("**/api/**")


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def server_log_tail(database: Path) -> str:
    log_path = database.with_suffix(".server.log")
    with log_path.open("rb") as log:
        log.seek(0, os.SEEK_END)
        log.seek(max(0, log.tell() - 8000))
        return log.read().decode("utf-8", errors="replace")


def start_server(port: int, database: Path) -> subprocess.Popen:
    env = {
        **os.environ,
        "PLATFORM_ENV_FILE": "",
        "DATABASE_URL": f"sqlite:///{database}",
        "SEED_DEMO": "1",
        "USE_ALEMBIC": "0",
        "JWT_SECRET": "e2e-secret-please-override-0123456789abcdef",
        "INGEST_API_KEY": "e2e-ingest-key",
        "UPLOAD_DIR": str(database.parent / "uploads"),
        # 冒烟不依赖外网：显式关闭气象源与后台预报任务，避免 CI 无外网时
        # /api/forecast/weather 返回 502 被当成控制台错误。
        "WEATHER_PROVIDER": "none",
        "WEATHER_AUTO_FETCH": "0",
        "FORECAST_JOB_ENABLED": "0",
    }
    # 离线脚本也复用这个入口：不能把长期运行的访问日志留在无人读取的 PIPE 中，
    # 否则缓冲区写满后 uvicorn 会阻塞，连健康检查/API 都不再响应。
    log_path = database.with_suffix(".server.log")
    with log_path.open("wb") as log:
        process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
            cwd=PLATFORM_DIR,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
    print(f"临时服务 pid={process.pid}，地址=http://127.0.0.1:{port}，日志={log_path}", file=sys.stderr, flush=True)
    deadline = time.monotonic() + 60
    last_health = "尚未请求"
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"服务启动失败（exit={process.returncode}）：\n{server_log_tail(database)}")
        try:
            response = httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=1.0)
            if response.status_code == 200:
                return process
            last_health = f"HTTP {response.status_code}: {response.text[:300]}"
        except httpx.HTTPError as exc:
            last_health = repr(exc)
        time.sleep(0.5)
    process.terminate()
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=10)
    raise RuntimeError(f"服务启动超时；最后健康检查：{last_health}；服务日志：\n{server_log_tail(database)}")


async def wait_twin_frame(page, wait_loaded: bool = True, attempts: int = 40):
    """取同源的三维 iframe。三维按需加载，frame 建立后还要等 HUD 渲染出来才算可用。"""
    for _ in range(attempts):
        frame = next((f for f in page.frames if "/twin-app/" in (f.url or "")), None)
        if frame is not None:
            if not wait_loaded:
                return frame
            try:
                await frame.locator('[data-testid="hud-header"]').wait_for(timeout=1000)
                return frame
            except Exception:
                pass
        await page.wait_for_timeout(500)
    raise AssertionError("三维 iframe 未加载完成（HUD 头未出现）")


async def run_browser(base_url: str) -> dict:
    from playwright.async_api import async_playwright, expect

    result = {"views": [], "console_errors": []}
    # 无头 Chromium 默认可能拿不到 WebGL 上下文，三维 HUD 会整块不渲染。
    # SwiftShader 软件渲染让 CI 与本地都能跑 Three.js 场景。
    launch_args = [
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        "--ignore-gpu-blocklist",
    ]
    async with async_playwright() as playwright:
        headless = not bool(os.environ.get("DISPLAY"))
        try:
            browser = await playwright.chromium.launch(headless=headless, channel="chromium", args=launch_args)
        except Exception:
            # 本地未下载 Playwright 浏览器时，退回系统 Chrome；CI 仍用自带 Chromium
            browser = await playwright.chromium.launch(headless=headless, channel="chrome", args=launch_args)
        page = await browser.new_page(viewport={"width": 1440, "height": 900}, reduced_motion="reduce")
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
        landing_frame = await wait_twin_frame(page)
        await landing_frame.locator('[data-testid="back-to-console"]').click(timeout=30000)
        await expect(page).to_have_url(f"{base_url}/#/overview", timeout=30000)
        try:
            await page.wait_for_selector(".console-header", timeout=20000)
        except Exception:
            print("landing exit failure:", {
                "url": page.url,
                "body": (await page.locator('body').inner_text())[:4000],
                "errors": result['console_errors'],
                "frames": [frame.url for frame in page.frames],
            }, flush=True)
            raise

        for view, marker in VIEWS.items():
            await page.goto(f"{base_url}/#/{view}", wait_until="domcontentloaded")
            # Hash 导航先返回，再等待目标路由的异步模块与业务内容渲染。
            try:
                await page.wait_for_function(
                    # 兼容 #/twin?station= 查询串，以及个别路由去掉斜杠的写法。
                    "expected => { const hash = location.hash; return hash === '#/' + expected"
                    " || hash === '#' + expected || hash.startsWith('#/' + expected); }",
                    arg=view,
                    timeout=15000,
                )
            except Exception:
                current_hash = await page.evaluate("location.hash")
                raise AssertionError(f"页面 {view} 路由未切换：期望 #/{view}，实际 {current_hash}")
            # 等目标文案真正出现，不用固定延时：lazy chunk 慢一点就会误报（实测同一次跑
            # 会随机停在闸门页或视频通道页）。
            try:
                await page.locator(".console-content", has_text=marker).first.wait_for(timeout=45000)
            except Exception:
                text = await page.locator(".console-content").inner_text()
                current_hash = await page.evaluate("location.hash")
                raise AssertionError(
                    f"页面 {view} 未出现预期内容：{marker}；当前 hash={current_hash}；"
                    f"实际前 300 字：{text[:300]}；控制台错误：{result['console_errors'][-3:]}"
                )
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

        # 设备配置中心（客户 2026-11-04 诉求「使用人员能配置摄像头传感器」）：
        # 聚合页五个 Tab 都必须能打开且有内容面板，入口才算真的聚合了。
        await page.goto(f"{base_url}/#/devices/config", wait_until="domcontentloaded")
        await page.wait_for_timeout(800)
        config_tabs = ("测站与仪器", "批量导入", "视频通道", "预警规则", "库容曲线")
        for tab_label in config_tabs:
            tab = page.locator(".ant-tabs-tab", has_text=tab_label).first
            if not await tab.count():
                raise AssertionError(f"设备配置中心缺少「{tab_label}」Tab")
            await tab.click()
            await page.wait_for_timeout(500)
            if not await page.locator(".ant-tabs-tabpane-active").count():
                raise AssertionError(f"设备配置中心 Tab「{tab_label}」没有内容面板")
        result["device_config_tabs"] = len(config_tabs)

        # 顶栏常驻入口直接进全屏大屏，整屏只有三维画面。
        # 先建第二座水库：只有一座时场景内的换库入口不渲染，换库通道就测不到。
        login = httpx.post(f"{base_url}/api/auth/login", json={"username": "admin", "password": "admin123"}, timeout=10).json()
        token = login.get("access_token") or login.get("token")
        second = httpx.post(
            f"{base_url}/api/sites",
            json={"code": "E2E002", "name": "冒烟第二水库", "region": "", "reservoir_type": "small1"},
            headers={"Authorization": f"Bearer {token}"},
            timeout=10,
        )
        if second.status_code != 201:
            raise AssertionError(f"建临时水库失败：{second.status_code} {second.text[:200]}")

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

        # 场景内的三块 HUD 面板、剖面开关、换库与问数这四个入口只有静态检查，
        # 静态检查自己写明「未执行浏览器验收」，这里补上真实点击。
        try:
            frame = await wait_twin_frame(page)
        except AssertionError as exc:
            print("twin frames:", [item.url for item in page.frames])
            print("console errors:", result["console_errors"][-5:])
            raise exc
        for testid in ("tools-panel", "dispatch-panel", "fusion-panel"):
            if not await frame.locator(f'[data-testid="{testid}"]').count():
                raise AssertionError(f"三维场景缺少 {testid}")

        # 面板是折叠的 <details>，按钮要先展开才可点。
        tools_panel = frame.locator('[data-testid="tools-panel"]')
        if await tools_panel.get_attribute("open") is None:
            await tools_panel.locator(":scope > summary").click()
        slice_button = frame.locator('[data-testid="tool-slice"]')
        await slice_button.click()
        if await slice_button.get_attribute("aria-pressed") != "true":
            raise AssertionError("分析工具的剖切开关点击后未生效")
        await slice_button.click()
        result["twin_tools"] = True

        # 洪水演进与控制沙盘是后加的两块面板，之前只有静态编译检查，
        # 没有任何断言确认它们在浏览器里真的能算出结果。
        for testid in ("flood-panel", "sandbox-panel"):
            if not await frame.locator(f'[data-testid="{testid}"]').count():
                raise AssertionError(f"三维场景缺少 {testid}")

        flood_panel = frame.locator('[data-testid="flood-panel"]')
        if await flood_panel.get_attribute("open") is None:
            await flood_panel.locator(":scope > summary").click()
        await frame.locator('[data-testid="flood-start"]').click()
        flood_state = None
        for _ in range(30):
            await page.wait_for_timeout(500)
            if await frame.locator('[data-testid="flood-sections"]').count():
                flood_state = "sections"
                break
            if await frame.locator('[data-testid="flood-unavailable"]').count():
                flood_state = "unavailable"
                break
        if flood_state == "sections":
            if await frame.locator('[data-testid="flood-sections"] tbody tr').count() < 2:
                raise AssertionError("洪水演进的断面表少于 2 行")
        elif flood_state is None:
            raise AssertionError("洪水演进既没有结果，也没说明为什么算不出来")
        result["twin_flood"] = flood_state
        await frame.locator('[data-testid="flood-stop"]').click()
        await page.wait_for_timeout(400)

        sandbox_panel = frame.locator('[data-testid="sandbox-panel"]')
        if await sandbox_panel.get_attribute("open") is None:
            await sandbox_panel.locator(":scope > summary").click()
        await frame.locator('[data-testid="sandbox-start"]').click()
        sandbox_state = None
        for _ in range(30):
            await page.wait_for_timeout(500)
            if await frame.locator(".rt-sandbox-summary").count():
                sandbox_state = "summary"
                break
            if await frame.locator('[data-testid="sandbox-unavailable"]').count():
                sandbox_state = "unavailable"
                break
        if sandbox_state is None:
            raise AssertionError("控制沙盘既没有推演结果，也没说明为什么算不出来")
        result["twin_sandbox"] = sandbox_state
        await frame.locator('[data-testid="sandbox-stop"]').click()
        await page.wait_for_timeout(400)

        # 水位下钻（客户 2026-11-04 反馈）：点库水位站，详情卡里必须有特征水位
        # 对比——柱状图 + 每级库容与当前差值；数据缺失时要有说明，不允许空块。
        await frame.locator('[data-testid="station-level"]').click()
        try:
            await frame.locator('[data-testid="level-reference"]').wait_for(timeout=8000)
        except Exception:
            raise AssertionError("库水位站详情缺少「特征水位对比」块")
        if not await frame.locator('[data-testid="ref-current"]').count():
            raise AssertionError("特征水位对比缺少当前水位行")
        refs = await frame.locator('[data-testid="level-reference"] li[data-testid^="ref-"]').count()
        if refs < 1:
            raise AssertionError("特征水位对比没有任何特征水位行（死/汛限/正常/设计/校核）")
        flood_row = frame.locator('[data-testid="ref-flood_limit_level"]')
        if not await flood_row.count():
            raise AssertionError("特征水位对比缺少汛限水位行")
        flood_text = await flood_row.inner_text()
        if "库容" not in flood_text and "未配置" not in flood_text:
            raise AssertionError(f"汛限行既没有库容也没有缺失说明：{flood_text!r}")
        result["twin_level_reference"] = refs
        await frame.locator('[data-testid="close-detail"]').click()
        await page.wait_for_timeout(300)

        # 浸润线下钻（客户反馈第 2 条）：点渗压站，详情卡必须给出所在断面的
        # 浸润线剖面（设计线+实测连线）与逐测点差值；测点不足时要有原因说明。
        await frame.locator('[data-testid="station-seep"]').click()
        try:
            await frame.locator('[data-testid="phreatic-panel"]').wait_for(timeout=8000)
        except Exception:
            raise AssertionError("渗压站详情缺少「断面浸润线」块")
        phreatic_rows = await frame.locator('[data-testid="phreatic-panel"] li[data-testid^="phreatic-point-"]').count()
        if await frame.locator('[data-testid="phreatic-unavailable"]').count():
            if phreatic_rows:
                raise AssertionError("浸润线同时出现结果与不可用说明")
            reason = await frame.locator('[data-testid="phreatic-unavailable"]').inner_text()
            if not reason.strip():
                raise AssertionError("浸润线不可用时没有给出原因")
        elif phreatic_rows < 2:
            raise AssertionError(f"浸润线测点行不足 2 个（无法连成线）：{phreatic_rows}")
        result["twin_phreatic"] = phreatic_rows if phreatic_rows else "unavailable"
        await frame.locator('[data-testid="close-detail"]').click()
        await page.wait_for_timeout(300)

        # 闸门下钻（客户反馈第 4 条）：开度标尺（0 点/最大开度）+ 全孔列表 + 出库合计流量
        await frame.locator('[data-testid="station-gate"]').click()
        try:
            await frame.locator('[data-testid="gate-panel"]').wait_for(timeout=8000)
        except Exception:
            raise AssertionError("闸门站详情缺少「闸门开度」面板")
        if not await frame.locator('[data-testid="gate-opening"]').count():
            raise AssertionError("闸门面板缺少当前开度数值")
        gate_rows = await frame.locator('[data-testid="gate-rows"] li').count()
        if gate_rows < 2:
            raise AssertionError(f"闸门面板孔位行不足（至少 2 行：孔位+流量）：{gate_rows}")
        flow_text = await frame.locator('[data-testid="gate-flow"]').inner_text()
        if "未接入" not in flow_text and "m³/s" not in flow_text:
            raise AssertionError(f"出库流量行既无数值也无未接入说明：{flow_text!r}")
        result["twin_gate_rows"] = gate_rows
        await frame.locator('[data-testid="close-detail"]').click()
        await page.wait_for_timeout(300)

        # 雨量站多站标示（客户反馈第 6 条）：一个水库多个雨量站都要在列表里可点
        more_button = frame.locator('[data-testid="station-list"] button', has_text="更多")
        if await more_button.count():
            await more_button.first.click()
            await page.wait_for_timeout(300)
        rain_buttons = frame.locator('[data-testid="station-list"] button', has_text="雨量站")
        rain_count = await rain_buttons.count()
        if rain_count < 2:
            raise AssertionError(f"场景测站列表雨量站少于 2 个：{rain_count}（演示库有 3 个）")
        await rain_buttons.last.click()
        await page.wait_for_timeout(500)
        if not await frame.locator('[data-testid="station-detail"]').count():
            raise AssertionError("点击雨量站后详情卡未打开")
        result["twin_rain_stations"] = rain_count
        await frame.locator('[data-testid="close-detail"]').click()
        await page.wait_for_timeout(300)

        # 问数：场景里点按钮 → 父窗口开抽屉 → 发问时把画面上下文带给后端。
        # 拦截聊天请求并直接回一个空事件流，既验证了上下文透传，又不真的调模型。
        captured: dict[str, str] = {}

        async def on_chat(route):
            captured["body"] = route.request.post_data or ""
            await route.fulfill(
                status=200,
                headers={"content-type": "text/event-stream"},
                body='event: text_delta\ndata: {"delta":"冒烟测试回答"}\n\nevent: message_end\ndata: {}\n\n',
            )

        await page.route("**/api/assistant/chat", on_chat)
        # 交互冒烟不验收过渡动画；关闭抽屉动画，保留可见性、遮挡和真实点击检查。
        await page.add_style_tag(content=".ant-drawer, .ant-drawer * { animation: none !important; transition: none !important; }")
        await frame.locator('[data-testid="open-assistant"]').click()
        drawer = page.locator(".ant-drawer", has_text="Agent 助手")
        try:
            await drawer.first.wait_for(timeout=10000)
        except Exception:
            raise AssertionError("三维场景的「问数」没有打开控制台助手抽屉")
        await drawer.locator("textarea").fill("当前水位多少")
        await page.keyboard.press("Enter")
        for _ in range(20):
            if captured.get("body"):
                break
            await page.wait_for_timeout(300)
        await page.unroute("**/api/assistant/chat")
        if not captured.get("body"):
            raise AssertionError("问数请求没有发出")
        payload = json.loads(captured["body"])
        if not str(payload.get("context") or "").startswith("水库："):
            raise AssertionError(f"问数请求没有带上三维画面上下文：{payload.get('context')!r}")
        await expect(drawer).to_contain_text("冒烟测试回答", timeout=10000)
        result["twin_assistant_context"] = True
        # 使用真实点击，Playwright 会等待动画稳定并检查遮挡；关闭失败必须使冒烟失败。
        try:
            await drawer.locator(".ant-drawer-close").click(timeout=15000)
        except Exception as click_error:
            print("drawer close click:", str(click_error), flush=True)
            print("drawer geometry:", await drawer.evaluate("""element => {
              const describe = el => {
                const rect = el.getBoundingClientRect();
                const style = getComputedStyle(el);
                return { class: el.className, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
                  position: style.position, transform: style.transform, overflow: style.overflow,
                  scrollTop: el.scrollTop, scrollHeight: el.scrollHeight };
              };
              return { viewport: [innerWidth, innerHeight], scroll: [scrollX, scrollY],
                elements: [document.documentElement, document.body, element,
                  element.querySelector('.ant-drawer-content-wrapper'), element.querySelector('.ant-drawer-close')]
                  .filter(Boolean).map(describe) };
            }"""), flush=True)
            artifacts = PLATFORM_DIR / 'test-results'
            artifacts.mkdir(exist_ok=True)
            try:
                await page.screenshot(path=str(artifacts / 'drawer-close-failure.png'), timeout=5000, animations='disabled')
            except Exception as screenshot_error:
                print("截图失败：", str(screenshot_error), flush=True)
            raise
        await expect(drawer).to_be_hidden(timeout=10000)
        result["twin_assistant_closed"] = True

        # 换库：场景内选中另一座水库 → 父窗口换 siteId → iframe 按新库重新授权。
        frame = await wait_twin_frame(page)
        site_select = frame.locator('[data-testid="site-switch"]')
        await site_select.wait_for(timeout=10000)
        await site_select.select_option(label="冒烟第二水库")
        last_title = ""
        for _ in range(60):
            await page.wait_for_timeout(1000)
            try:
                frame = await wait_twin_frame(page, wait_loaded=False)
                last_title = await frame.locator('[data-testid="hud-header"] h1').inner_text(timeout=2000)
            except Exception:
                continue
            if "冒烟第二水库" in last_title:
                result["twin_site_switch"] = True
                break
        else:
            raise AssertionError(f"场景内换库后三维标题没有切到新水库（当前：{last_title!r}）")

        # 正常大屏的返回按钮在 iframe HUD 内，父页面的按钮只用于加载失败等状态。
        # 换库后重新取 frame，真实点击并验证消息通道、目标路由与控制台恢复。
        frame = await wait_twin_frame(page)
        await frame.locator('[data-testid="back-to-console"]').click(timeout=30000)
        await expect(page).to_have_url(f"{base_url}/#/overview", timeout=30000)
        await expect(page.locator(".console-header")).to_be_visible(timeout=30000)
        await expect(page.locator(".console-content")).to_contain_text("当前水位", timeout=30000)
        await expect(page.locator(".twin-screen, .twin-screen-frame")).to_have_count(0, timeout=10000)
        result["twin_back_to_console"] = True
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
        except (Exception, SystemExit):
            print(f"冒烟失败，服务日志尾部：\n{server_log_tail(database)}", file=sys.stderr, flush=True)
            raise
        finally:
            if not args.keep_server:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=10)


if __name__ == "__main__":
    main()
