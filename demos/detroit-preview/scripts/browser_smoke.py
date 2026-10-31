"""Browser acceptance for the Detroit Dam aerial-video reconstruction preview."""
import json, hashlib
from pathlib import Path
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:8798/detroit-preview/'
CHROME = '/Users/shenglin/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
OUT = Path('/tmp/detroit-acceptance'); OUT.mkdir(exist_ok=True)
report = {}

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, headless=True,
                                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
    context = browser.new_context(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    page = context.new_page()
    errors, failed, requests = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('requestfailed', lambda r: failed.append([r.url, r.failure]))
    page.on('request', lambda r: requests.append(r.url))
    page.goto(URL, wait_until='load', timeout=120000)
    page.locator('#loading').wait_for(state='hidden', timeout=90000)
    page.wait_for_timeout(1500)
    page.screenshot(path=str(OUT / 'overview-1440.png'))
    canvas = page.locator('#scene')

    def shot():
        return hashlib.sha1(canvas.screenshot()).hexdigest()[:12]

    slider = page.get_by_role('slider')
    slider.focus(); slider.press('Home'); page.wait_for_timeout(800)
    early = page.locator('#hourOut').inner_text()
    early_shot = shot()
    page.screenshot(path=str(OUT / 'dawn-light.png'))
    slider.press('End'); page.wait_for_timeout(800)
    late = page.locator('#hourOut').inner_text()
    late_shot = shot()

    page.evaluate("() => { const el = document.getElementById('hour'); el.value = '11'; el.dispatchEvent(new Event('input', { bubbles: true })) }")
    page.wait_for_timeout(600)
    page.get_by_role('button', name='复位视角').click(); page.wait_for_timeout(600)
    before = shot()
    box = canvas.bounding_box()
    cx, cy = box['width'] / 2, box['height'] / 2
    page.mouse.move(cx, cy); page.mouse.down()
    page.mouse.move(cx + 200, cy + 60, steps=12); page.mouse.up()
    page.wait_for_timeout(700)
    rotated = shot()
    page.mouse.move(cx, cy); page.mouse.wheel(0, -260)
    page.wait_for_timeout(700)
    zoomed = shot()
    page.screenshot(path=str(OUT / 'rotated.png'))


    # Preset views must move the camera and tour must run without errors.
    tour_button = page.get_by_role('button', name='巡游')
    for view in ['坝面', '溢洪道', '库区', '全景']:
        page.get_by_role('button', name=view).click()
        page.wait_for_timeout(2100)
    preset_shot = shot()
    tour_button.click(); page.wait_for_timeout(7200)
    page.screenshot(path=str(OUT / 'tour.png'))
    assert shot() != preset_shot
    tour_button.click(); page.wait_for_timeout(400)
    markers = page.locator('#markers .marker:not(.hidden)').count()
    overview_markers = markers

    page.get_by_role('button', name='帮助').click()
    assert page.locator('#helpPanel').is_visible()
    page.keyboard.press('Escape')
    page.get_by_role('button', name='复位视角').click(); page.wait_for_timeout(700)

    page.set_viewport_size({'width': 1280, 'height': 720}); page.wait_for_timeout(600)
    page.get_by_role('button', name='复位视角').click(); page.wait_for_timeout(700)
    page.screenshot(path=str(OUT / 'overview-1280.png'))
    overflow = page.evaluate('() => document.documentElement.scrollWidth > innerWidth')

    external = [u for u in requests if not (u.startswith('http://127.0.0.1:8798/') or u.startswith('blob:') or u.startswith('data:'))]
    report = {
        'errors': errors, 'failed_requests': failed, 'external_requests': external,
        'canvas_moves': before != rotated, 'zoom_moves': rotated != zoomed,
        'light_hours': [early, late], 'light_moves': early_shot != late_shot,
        'help': True, 'overflow_1280': overflow, 'preset_moves': preset_shot != before,
        'markers_visible': overview_markers > 0,
    }
    (OUT / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
    browser.close()
    assert not errors and not failed and not external
    assert report['canvas_moves'] and report['zoom_moves']
    assert early != late
    assert report['light_moves']
    assert not overflow
    assert report['preset_moves']
    assert report['markers_visible'] > 0 if isinstance(report['markers_visible'], bool) else report['markers_visible'] > 0
