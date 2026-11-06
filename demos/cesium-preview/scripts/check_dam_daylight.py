"""Isolate dam-face pixels by temporary colour and measure their day/night response."""
import argparse
import io
import json
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--url', default='http://127.0.0.1:8825/cesium-preview/real.html?debug=1&dpr=1')
parser.add_argument('--output', default='/tmp/cesium-dam-daylight')
parser.add_argument('--expect-daylight', action='store_true')
parser.add_argument('--quality', choices=['low', 'balanced', 'high'], default='high')
args = parser.parse_args()
out = Path(args.output)
out.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(
        executable_path='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        headless=True, args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.emulate_media(reduced_motion='reduce')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(args.url, wait_until='load', timeout=120000)
    page.wait_for_function("document.documentElement.dataset.sceneReady === 'true'", timeout=60000)
    page.get_by_role('button', name='大坝', exact=True).click()
    page.get_by_role('button', name='环境', exact=True).click()
    page.locator(f'[data-quality="{args.quality}"]').click()
    page.locator('#env-minute').evaluate("el => { el.value = '780'; el.dispatchEvent(new Event('input', {bubbles:true})) }")
    page.keyboard.press('Escape')
    page.wait_for_timeout(700)
    canvas = page.locator('#scene canvas')
    day_bytes = canvas.screenshot()
    (out / 'day.png').write_bytes(day_bytes)

    material = page.evaluate("""() => {
      const scene = window.__sceneDebug.viewer.scene;
      const m = scene.primitives.get(1).appearance.material;
      const c = m.uniforms.baseColor || m.uniforms.color;
      window.__damOriginal = {red:c.red, green:c.green, blue:c.blue};
      c.red = 1; c.green = 0; c.blue = 1;
      scene.requestRender();
      return {type:m.type, uniforms:Object.keys(m.uniforms)};
    }""")
    page.wait_for_timeout(300)
    dyed_bytes = canvas.screenshot()
    (out / 'isolated.png').write_bytes(dyed_bytes)
    page.evaluate("""() => {
      const scene = window.__sceneDebug.viewer.scene;
      const m = scene.primitives.get(1).appearance.material;
      Object.assign(m.uniforms.baseColor || m.uniforms.color, window.__damOriginal);
      scene.requestRender();
    }""")
    page.evaluate("""() => {
      const scene = window.__sceneDebug.viewer.scene;
      scene.primitives.get(0).show = false;
      scene.requestRender();
    }""")
    page.wait_for_timeout(300)
    (out / 'without-photo-terrain.png').write_bytes(canvas.screenshot())
    page.evaluate("""() => {
      const scene = window.__sceneDebug.viewer.scene;
      scene.primitives.get(0).show = true;
      scene.requestRender();
    }""")
    page.get_by_role('button', name='环境', exact=True).click()
    page.locator('#env-minute').evaluate("el => { el.value = '0'; el.dispatchEvent(new Event('input', {bubbles:true})) }")
    page.keyboard.press('Escape')
    page.wait_for_timeout(700)
    night_bytes = canvas.screenshot()
    (out / 'night.png').write_bytes(night_bytes)

    day = list(Image.open(io.BytesIO(day_bytes)).convert('RGB').get_flattened_data())
    dyed = list(Image.open(io.BytesIO(dyed_bytes)).convert('RGB').get_flattened_data())
    night = list(Image.open(io.BytesIO(night_bytes)).convert('RGB').get_flattened_data())
    # Only count pixels changed to magenta by the dam-face material. Terrain,
    # water, labels, and camera framing stay untouched in this isolation pass.
    selected = [i for i, (a, b) in enumerate(zip(day, dyed))
                if b[0] > b[1] + 50 and b[2] > b[1] + 50
                and sum(abs(a[k] - b[k]) for k in range(3)) > 70]
    assert len(selected) > 100, 'dam-face isolation must identify visible pixels'
    luminance = lambda rgb: rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114
    day_luma = sum(luminance(day[i]) for i in selected) / len(selected)
    night_luma = sum(luminance(night[i]) for i in selected) / len(selected)
    result = {'material': material, 'isolated_pixels': len(selected),
              'day_luminance': round(day_luma, 2), 'night_luminance': round(night_luma, 2),
              'night_day_ratio': round(night_luma / day_luma, 3), 'page_errors': errors}
    (out / 'report.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    page.get_by_role('button', name='环境', exact=True).click()
    page.locator('#env-minute').evaluate("el => { el.value = '780'; el.dispatchEvent(new Event('input', {bubbles:true})) }")
    page.keyboard.press('Escape')
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'overview.png'))
    page.get_by_role('button', name='水尺', exact=True).click()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'gauge.png'))
    page.get_by_role('button', name='大坝', exact=True).click()
    page.wait_for_timeout(500)
    box = canvas.bounding_box()
    x, y = box['width'] * 0.55, box['height'] * 0.5
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 100, y + 25, steps=12)
    page.mouse.up()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'oblique.png'))
    print(json.dumps(result, ensure_ascii=False))
    assert not errors
    if args.expect_daylight:
        assert night_luma < day_luma * 0.4, result
    browser.close()
