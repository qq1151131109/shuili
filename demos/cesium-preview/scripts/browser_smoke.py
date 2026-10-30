"""Check a running preview with real Chromium; save screenshots and request evidence."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--url', default='http://127.0.0.1:8796/cesium-preview/')
parser.add_argument('--chromium')
parser.add_argument('--output', default='/tmp/cesium-acceptance')
args = parser.parse_args()
out = Path(args.output)
out.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=args.chromium, headless=True,
                               args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
    page = browser.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    page.emulate_media(reduced_motion='reduce')
    errors, failures, requests = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('requestfailed', lambda r: failures.append([r.url, r.failure]))
    page.on('request', lambda r: requests.append(r.url))
    page.goto(args.url, wait_until='networkidle')
    page.locator('#loading').wait_for(state='hidden', timeout=30000)
    page.wait_for_timeout(2800)
    assert page.evaluate("() => document.documentElement.dataset.sceneReady === 'true'")
    page.screenshot(path=str(out / 'overview.png'))
    images = []
    for name, filename in [('大坝', 'dam.png'), ('库湾', 'cove.png')]:
        page.get_by_role('button', name=name, exact=True).click()
        page.wait_for_timeout(2000)
        assert page.get_by_role('button', name=name, exact=True).get_attribute('aria-pressed') == 'true'
        images.append(page.locator('canvas').screenshot())
        page.screenshot(path=str(out / filename))
    assert images[0] != images[1], 'Camera controls did not change the rendered scene'
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(2000)
    before = page.locator('canvas').screenshot()
    slider = page.get_by_role('slider')
    slider.focus()
    slider.press('End')
    page.wait_for_timeout(500)
    assert page.locator('#level-output').inner_text() == '153.0 m'
    assert before != page.locator('canvas').screenshot(), 'Water level did not change the rendered scene'
    page.screenshot(path=str(out / 'high-water.png'))
    slider.press('Home')
    page.wait_for_timeout(500)
    assert page.locator('#level-output').inner_text() == '131.0 m'
    page.screenshot(path=str(out / 'low-water.png'))
    page.get_by_role('button', name='图层', exact=True).click()
    checkbox = page.get_by_role('checkbox', name='演示库面')
    before = page.locator('canvas').screenshot()
    checkbox.uncheck()
    page.wait_for_timeout(500)
    assert before != page.locator('canvas').screenshot(), 'Layer control did not change the rendered scene'
    checkbox.check()
    page.get_by_role('checkbox', name='对象标注').check()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'layers.png'))
    page.keyboard.press('Escape')
    assert not page.locator('#layers-panel').is_visible()
    page.get_by_role('button', name='帮助', exact=True).click()
    assert page.get_by_role('region', name='操作帮助').is_visible()
    page.keyboard.press('Escape')
    assert not page.locator('#help-panel').is_visible()
    assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')
    before = page.locator('canvas').screenshot()
    page.locator('[data-object=gate]').click()
    page.wait_for_timeout(700)
    assert page.locator('#detail-title').inner_text() == '闸房'
    assert before != page.locator('canvas').screenshot()
    page.screenshot(path=str(out / 'gate-detail.png'))
    page.locator('[data-object=camera]').click()
    assert page.locator('#video-unavailable').is_visible()
    assert '未接入' in page.locator('#detail-status').inner_text()
    page.screenshot(path=str(out / 'camera-detail.png'))
    page.get_by_role('button', name='关闭对象详情').click()
    page.get_by_role('button', name='收起对象列表').click()
    assert page.get_by_role('button', name='场景对象', exact=True).is_visible()
    page.set_viewport_size({'width':1280,'height':720})
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'desktop-1280.png'))
    assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')
    origin = args.url.split('/cesium-preview/')[0] + '/'
    external = [u for u in requests if not u.startswith(origin)]
    report = {'viewport': '1440x900', 'errors': errors, 'failed_requests': failures,
              'external_requests': external, 'camera_switch': True, 'water_level': True,
              'layers': True, 'help': True, 'object_focus': True, 'video_unavailable': True, 'desktop_1280': True, 'overflow': False}
    (out / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
    browser.close()
    assert not errors and not failures and not external
