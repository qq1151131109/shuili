"""Browser acceptance for the real public-data screen (/cesium-preview/real.html)."""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--url', default='http://127.0.0.1:8796/cesium-preview/real.html')
parser.add_argument('--chromium')
parser.add_argument('--output', default='/tmp/cesium-real-acceptance')
args = parser.parse_args()
out = Path(args.output)
out.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=args.chromium, headless=True,
                                args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])
    page = browser.new_page(viewport={'width': 1440, 'height': 900}, device_scale_factor=1)
    # Stop the water animation so canvas comparisons are stable.
    page.emulate_media(reduced_motion='reduce')
    errors, failures, requests = [], [], []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('requestfailed', lambda r: failures.append([r.url, r.failure]))
    page.on('request', lambda r: requests.append(r.url))

    # A 8192px ortho makes networkidle an unreliable gate; wait for the scene instead.
    page.goto(args.url, wait_until='load', timeout=120000)
    page.locator('#loading').wait_for(state='hidden', timeout=60000)
    assert page.evaluate("() => document.documentElement.dataset.sceneReady === 'true'")
    page.wait_for_timeout(800)
    page.screenshot(path=str(out / 'overview.png'))

    # Provenance guard: the page must not still describe the US site, and the
    # loading copy must name the Swiss sources even though it is already hidden.
    html = page.request.get(args.url).text()
    for stale in ['USGS', 'NAIP', '3DEP', 'Fontana']:
        assert stale not in html, f'stale provenance string in page: {stale}'
    assert 'swissALTI3D' in html and 'SWISSIMAGE' in html
    terrain_label = page.locator('label:has([data-layer="terrain"])').inner_text()
    assert 'swissALTI3D' in terrain_label and 'USGS' not in terrain_label
    assert page.locator('[data-layer="labels"]').is_checked()

    shots = []
    for label, filename in [('大坝', 'dam.png'), ('库区', 'lake.png')]:
        page.get_by_role('button', name=label, exact=True).click()
        page.wait_for_timeout(1100)
        assert page.get_by_role('button', name=label, exact=True).get_attribute('aria-pressed') == 'true'
        shots.append(page.locator('#scene canvas').screenshot())
        page.screenshot(path=str(out / filename))
    assert shots[0] != shots[1], 'view buttons must change the rendered scene'

    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(1100)
    before = page.locator('#scene canvas').screenshot()
    canvas = page.locator('#scene canvas')
    box = canvas.bounding_box()
    assert box, 'scene canvas must be visible for pointer interaction'
    x, y = box['x'] + box['width'] * 0.56, box['y'] + box['height'] * 0.48
    page.mouse.move(x, y)
    page.mouse.down()
    for step in range(1, 7):
        page.mouse.move(x + step * 24, y + step * 7, steps=2)
    page.mouse.up()
    page.wait_for_timeout(500)
    rotated = canvas.screenshot()
    assert before != rotated, 'left drag must rotate the rendered scene'
    page.mouse.wheel(0, -320)
    page.wait_for_timeout(500)
    zoomed_in = canvas.screenshot()
    assert rotated != zoomed_in, 'wheel up must zoom the rendered scene in'
    page.mouse.wheel(0, 320)
    page.wait_for_timeout(500)
    assert zoomed_in != canvas.screenshot(), 'wheel down must zoom the rendered scene out'
    panned_from = canvas.screenshot()
    page.mouse.move(x, y)
    page.mouse.down(button='right')
    for step in range(1, 5):
        page.mouse.move(x + step * 22, y + step * 10, steps=2)
    page.mouse.up(button='right')
    page.wait_for_timeout(500)
    assert panned_from != canvas.screenshot(), 'right drag must pan the rendered scene'
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(700)
    before = canvas.screenshot()
    slider = page.get_by_role('slider')
    slider.focus()
    slider.press('End')
    page.wait_for_timeout(900)
    high = page.locator('#level-output').inner_text()
    assert before != page.locator('#scene canvas').screenshot(), 'water level must change the rendered scene'
    page.screenshot(path=str(out / 'high-water.png'))
    slider.press('Home')
    page.wait_for_timeout(900)
    low = page.locator('#level-output').inner_text()
    assert low != high
    page.screenshot(path=str(out / 'low-water.png'))
    slider.press('End')

    page.get_by_role('button', name='图层', exact=True).click()
    water = page.get_by_role('checkbox', name='库面（按 swissALTI3D 推求）')
    before = page.locator('#scene canvas').screenshot()
    water.uncheck()
    page.wait_for_timeout(500)
    assert before != page.locator('#scene canvas').screenshot(), 'layer toggle must change the rendered scene'
    water.check()
    page.get_by_role('checkbox', name='对象标注（影像判读）').check()
    page.wait_for_timeout(500)
    page.screenshot(path=str(out / 'labels.png'))
    page.keyboard.press('Escape')

    page.get_by_role('button', name='帮助', exact=True).click()
    assert page.get_by_role('region', name='操作帮助').is_visible()
    page.keyboard.press('Escape')

    # Environment: station clock, 24 h scrub, weather presets and the gauge view.
    page.get_by_role('button', name='环境', exact=True).click()
    assert page.locator('#env-panel').is_visible()
    clock = page.locator('#env-time').inner_text()
    assert len(clock) == 5 and clock[2] == ':', clock
    assert 'Europe/Zurich' in page.locator('#env-panel').inner_text()
    daytime = page.locator('#scene canvas').screenshot()

    # Scrub to local midnight: the tint must darken and the star layer must show.
    slider = page.locator('#env-minute')
    slider.focus()
    slider.press('Home')
    page.wait_for_timeout(900)
    night = page.locator('#scene canvas').screenshot()
    assert daytime != night, 'time-of-day scrub must change the rendered scene'
    assert float(page.evaluate("() => getComputedStyle(document.getElementById('sky-stars')).opacity")) > 0.5
    page.screenshot(path=str(out / 'night.png'))

    # Rain and snow write into the precipitation overlay; clear empties it.
    def ink():
        return page.evaluate("""() => {
          const c = document.getElementById('precipitation')
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
          let painted = 0
          for (let i = 3; i < d.length; i += 4) if (d[i] > 0) painted++
          return painted
        }""")

    page.locator('[data-weather="rain"]').click()
    page.wait_for_timeout(700)
    assert ink() > 0, 'rain preset must paint the precipitation overlay'
    page.screenshot(path=str(out / 'rain.png'))
    page.locator('[data-weather="snow"]').click()
    page.wait_for_timeout(700)
    assert ink() > 0, 'snow preset must paint the precipitation overlay'
    page.locator('[data-weather="clear"]').click()
    page.wait_for_timeout(700)
    assert ink() == 0, 'clear preset must clear the precipitation overlay'

    # Quality tiers must be reachable and reflected in the panel note.
    page.locator('[data-quality="low"]').click()
    page.wait_for_timeout(300)
    assert '流畅' in page.locator('#quality-note').inner_text()
    page.locator('[data-quality="auto"]').click()
    page.wait_for_timeout(300)

    # Back to live time, then the gauge view must move the camera to the board.
    page.get_by_role('button', name='跟随当前', exact=True).click()
    page.keyboard.press('Escape')
    before = page.locator('#scene canvas').screenshot()
    page.get_by_role('button', name='水尺', exact=True).click()
    page.wait_for_timeout(900)
    assert page.get_by_role('button', name='水尺', exact=True).get_attribute('aria-pressed') == 'true'
    assert before != page.locator('#scene canvas').screenshot(), 'gauge view must move the camera'
    page.screenshot(path=str(out / 'gauge.png'))
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(700)

    # List focus moves the camera and fills the detail panel.
    before = page.locator('#scene canvas').screenshot()
    page.locator('[data-object="powerhouse"]').click()
    page.wait_for_timeout(900)
    assert '厂房' in page.locator('#detail-title').inner_text()
    header = page.evaluate("""() => {
      const panel = document.getElementById('objects-panel').getBoundingClientRect()
      const title = document.getElementById('objects-title').getBoundingClientRect()
      return { visible: title.top >= panel.top, scrollTop: document.getElementById('objects-panel').scrollTop }
    }""")
    assert header['visible'], 'object panel header must stay visible after opening a detail'
    assert before != page.locator('#scene canvas').screenshot(), 'object focus must move the camera'
    page.screenshot(path=str(out / 'object-detail.png'))
    assert '判读' in page.locator('#detail-description').inner_text() + page.locator('#detail-note').inner_text()
    page.get_by_role('button', name='关闭对象详情').click()

    # Provenance panel must state the public US sources and that it is not a Chinese site.
    page.locator('#source-button').click()
    source = page.locator('#source-panel').inner_text()
    for needle in ['swissALTI3D', 'SWISSIMAGE', 'Rossens', '非中国水库', 'swisstopo']:
        assert needle in source, needle
    assert 'USGS' not in source
    page.screenshot(path=str(out / 'source.png'))
    page.keyboard.press('Escape')

    # The slider ceiling is the lowest crest/road point, not surface + 12 m.
    meta = page.evaluate("() => fetch('/cesium-preview/scenery/real/meta.json').then(r => r.json())")
    crest = min(point[2] for point in meta['dam_crest'])
    ceiling = float(page.get_by_role('slider').get_attribute('max'))
    assert ceiling <= crest - 0.2 + 0.06, (ceiling, crest)

    # 1/2/3 must still work after clicking a view button (focus stays on it).
    page.get_by_role('button', name='大坝', exact=True).click()
    page.wait_for_timeout(900)
    page.keyboard.press('1')
    page.wait_for_timeout(900)
    assert page.get_by_role('button', name='全景', exact=True).get_attribute('aria-pressed') == 'true'

    assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width': 1280, 'height': 720})
    page.get_by_role('button', name='全景', exact=True).click()
    page.wait_for_timeout(700)
    page.screenshot(path=str(out / 'desktop-1280.png'))
    assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')

    origin = args.url.split('/cesium-preview/')[0] + '/'
    # blob: URLs are the decoded local image, not a network request.
    external = [u for u in requests if not (u.startswith(origin) or u.startswith('blob:') or u.startswith('data:'))]
    report = {
        'viewport': '1440x900 and 1280x720', 'errors': errors, 'failed_requests': failures,
        'external_requests': external, 'views': True, 'water_level': [low, high],
        'layers': True, 'help': True, 'object_focus': True, 'source_panel': True,
        'pointer_interactions': ['left-drag rotation', 'wheel zoom in/out', 'right-drag pan'],
        'environment': ['station clock', 'day/night scrub', 'rain', 'snow', 'clear', 'gauge view', 'quality tiers'],
        'overflow': False,
    }
    (out / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps(report, ensure_ascii=False))
    browser.close()
    assert not errors and not failures and not external
