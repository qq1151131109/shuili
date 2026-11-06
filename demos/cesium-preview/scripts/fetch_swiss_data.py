"""Build the real-data scene assets for Lac de la Gruyère (Rossens dam), Switzerland.

Sources (both open, attribution required, demo use):
  * SWISSIMAGE 10 cm  -> WMS, layer ch.swisstopo.swissimage, EPSG:2056
  * swissALTI3D 0.5 m -> STAC COG GeoTIFF, EPSG:2056

Everything is built in the Swiss metric grid (LV95) and then anchored to a local
ENU frame at the mosaic centre. Grid convergence at this longitude is ~0.2°, far
below what is visible, and it is documented rather than silently ignored.

Raw downloads land in .cache/ (gitignored); only the reduced assets are committed.
"""
from pathlib import Path
import io
import json
import math
import urllib.parse
import urllib.request

import numpy as np
import rasterio
from PIL import Image, ImageFilter
from pyproj import Transformer

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'public' / 'scenery' / 'real'
CACHE = ROOT / '.cache'
OUT.mkdir(parents=True, exist_ok=True)
CACHE.mkdir(parents=True, exist_ok=True)

SITE = {
    'name': 'Barrage de Rossens / Lac de la Gruyère',
    'name_zh': '罗桑大坝 · 格吕耶尔湖',
    'region': 'Sarine, Canton de Fribourg, Switzerland',
    # Used by the page clock/solar model; the viewer must not fall back to the
    # laptop timezone when the site is in another one.
    'timezone': 'Europe/Zurich',
    'dam_lat': 46.7183517,
    'dam_lon': 7.1118116,
    'half_m': 1100.0,
    # Lac de la Gruyère normal pool level; the histogram mode is not robust once
    # the bbox also contains large high plateaus.
    'lake_level_m': 674.29,
}
ORTHO_PX = 3072          # committed texture (0.72 m/px over 2200 m)
ORTHO_TILES = 4          # 4x4 WMS requests, each 2048 px
DEM_SIZE = 1024          # committed grid (2.15 m)
WMS = 'https://wms.geo.admin.ch/'
STAC = 'https://data.geo.admin.ch/api/stac/v0.9'
COLLECTION = 'ch.swisstopo.swissalti3d'

TO_LV95 = Transformer.from_crs('EPSG:4326', 'EPSG:2056', always_xy=True)
TO_WGS = Transformer.from_crs('EPSG:2056', 'EPSG:4326', always_xy=True)


def fetch(url, timeout=300, attempts=3):
    last = None
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(url, headers={'User-Agent': 'reservoir-demo/1.0'})
            with urllib.request.urlopen(request, timeout=timeout) as response:
                if response.status != 200:
                    raise RuntimeError(f'{url} -> HTTP {response.status}')
                return response.read()
        except Exception as error:  # noqa: BLE001
            last = error
    raise last


def bbox_lv95():
    e, n = TO_LV95.transform(SITE['dam_lon'], SITE['dam_lat'])
    half = SITE['half_m']
    return e - half, n - half, e + half, n + half


def fetch_ortho(bbox):
    cached = CACHE / f'ortho-source-{ORTHO_PX}-half{int(SITE["half_m"])}.jpg'
    if cached.exists():
        try:
            image = Image.open(cached).convert('RGB')
            if image.size == (ORTHO_PX, ORTHO_PX):
                print(f'  using cached mosaic {cached.name} {image.size}')
                return image
        except Exception:  # noqa: BLE001 - a corrupt cache should just refetch
            pass
    e0, n0, e1, n1 = bbox
    step_e = (e1 - e0) / ORTHO_TILES
    step_n = (n1 - n0) / ORTHO_TILES
    tile = ORTHO_PX // ORTHO_TILES
    canvas = Image.new('RGB', (ORTHO_PX, ORTHO_PX))
    for row in range(ORTHO_TILES):
        for col in range(ORTHO_TILES):
            # WMS 1.3.0 with a projected CRS keeps BBOX in easting/northing order.
            sub = (e0 + col * step_e, n0 + row * step_n,
                   e0 + (col + 1) * step_e, n0 + (row + 1) * step_n)
            query = {
                'SERVICE': 'WMS', 'VERSION': '1.3.0', 'REQUEST': 'GetMap',
                'LAYERS': 'ch.swisstopo.swissimage', 'STYLES': '', 'CRS': 'EPSG:2056',
                'BBOX': ','.join(f'{v:.2f}' for v in sub),
                'WIDTH': str(tile), 'HEIGHT': str(tile), 'FORMAT': 'image/jpeg',
            }
            payload = fetch(f'{WMS}?{urllib.parse.urlencode(query)}')
            canvas.paste(Image.open(io.BytesIO(payload)).convert('RGB'),
                         (col * tile, (ORTHO_TILES - 1 - row) * tile))
    canvas.save(cached, quality=92)
    return canvas


def dem_tiles(bbox):
    e0, n0, e1, n1 = bbox
    lon0, lat0 = TO_WGS.transform(e0, n0)
    lon1, lat1 = TO_WGS.transform(e1, n1)
    query = urllib.parse.urlencode({'bbox': f'{lon0:.5f},{lat0:.5f},{lon1:.5f},{lat1:.5f}', 'limit': '30'})
    catalogue = json.loads(fetch(f'{STAC}/collections/{COLLECTION}/items?{query}'))
    items = catalogue.get('features', [])
    if not items:
        raise SystemExit('no swissALTI3D tiles for this bbox')
    picked = []
    for item in items:
        href = next((a['href'] for a in item['assets'].values()
                     if a.get('type', '').startswith('image/tiff') and '_0.5_' in a['href']), None)
        if href:
            picked.append(href)
    return picked


def build_dem(bbox, hrefs):
    e0, n0, e1, n1 = bbox
    span = min(e1 - e0, n1 - n0)
    grid = np.full((DEM_SIZE, DEM_SIZE), np.nan, dtype=np.float32)
    for href in hrefs:
        local = CACHE / href.rsplit('/', 1)[-1]
        if not local.exists():
            local.write_bytes(fetch(href, timeout=600))
        with rasterio.open(local) as source:
            data = source.read(1).astype(np.float32)
            nodata = source.nodata
            if nodata is not None:
                data[data == nodata] = np.nan
            transform = source.transform
            for row in range(DEM_SIZE):
                # Row 0 is the northern edge, matching the mosaic and the runtime grid.
                y = n1 - (row + 0.5) / DEM_SIZE * (n1 - n0)
                for col_index in range(DEM_SIZE):
                    x = e0 + (col_index + 0.5) / DEM_SIZE * (e1 - e0)
                    c = int((x - transform.c) / transform.a)
                    r = int((y - transform.f) / transform.e)
                    if 0 <= r < data.shape[0] and 0 <= c < data.shape[1]:
                        grid[row, col_index] = data[r, c]
        print(f'  {local.name}: {data.shape} {np.nanmin(data):.0f}..{np.nanmax(data):.0f} m')
    if not np.isfinite(grid).all():
        fallback = np.nanmedian(grid)
        grid = np.nan_to_num(grid, nan=float(fallback) if np.isfinite(fallback) else 0.0)
    return grid, span


def main():
    bbox = bbox_lv95()
    centre_e = (bbox[0] + bbox[2]) / 2
    centre_n = (bbox[1] + bbox[3]) / 2
    centre_lon, centre_lat = TO_WGS.transform(centre_e, centre_n)
    half_m = SITE['half_m']
    dam_e, dam_n = TO_LV95.transform(SITE['dam_lon'], SITE['dam_lat'])
    dam_x, dam_y = dam_e - centre_e, dam_n - centre_n

    print('ortho tiles…')
    ortho = fetch_ortho(bbox)

    print('dem tiles…')
    hrefs = dem_tiles(bbox)
    dem, _ = build_dem(bbox, hrefs)

    # Committed grid: row 0 is north.
    dem.astype('<f4').tofile(OUT / 'terrain.f32')

    # The DTM stores a flat water surface. Label every wet region and keep the
    # largest one, so the pool does not depend on guessing a seed pixel.
    if SITE.get('lake_level_m'):
        level = float(SITE['lake_level_m'])
    else:
        counts, edges = np.histogram(dem[np.isfinite(dem)], bins=400)
        level = float((edges[int(np.argmax(counts))] + edges[int(np.argmax(counts)) + 1]) / 2)
    wet = dem <= level
    labels = np.zeros((DEM_SIZE, DEM_SIZE), dtype=np.int32)
    area = {}
    current = 0
    for r0 in range(DEM_SIZE):
        for c0 in range(DEM_SIZE):
            if not wet[r0, c0] or labels[r0, c0]:
                continue
            current += 1
            stack = [(r0, c0)]
            labels[r0, c0] = current
            size = 0
            while stack:
                r, c = stack.pop()
                size += 1
                for nr, nc in ((r - 1, c), (r + 1, c), (r, c - 1), (r, c + 1)):
                    if 0 <= nr < DEM_SIZE and 0 <= nc < DEM_SIZE and wet[nr, nc] and not labels[nr, nc]:
                        labels[nr, nc] = current
                        stack.append((nr, nc))
            area[current] = size
    biggest = max(area, key=area.get)
    lake = labels == biggest
    rows, cols = np.nonzero(lake)
    seed_row, seed_col = int(rows.mean()), int(cols.mean())
    if not lake[seed_row, seed_col]:
        seed_row, seed_col = int(rows[0]), int(cols[0])
    print(f'  pool: largest region {area[biggest]} cells of {DEM_SIZE * DEM_SIZE}')

    # The pool sits on one side of the dam; its centroid gives the upstream direction.
    lake_x = -half_m + cols.mean() / (DEM_SIZE - 1) * 2 * half_m
    lake_y = half_m - rows.mean() / (DEM_SIZE - 1) * 2 * half_m
    upstream = np.array([lake_x, lake_y])
    upstream /= (np.linalg.norm(upstream) or 1.0)
    downstream = -upstream

    relief = dem
    span = (bbox[2] - bbox[0]) / (DEM_SIZE - 1)
    gy, gx = np.gradient(relief, span, span)
    azimuth, altitude = np.radians(315.0), np.radians(42.0)
    slope = np.pi / 2 - np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    # A gentler bake than before: the photo already carries its own illumination,
    # and the old 0.55 floor crushed shaded forest into black smudges.
    shade = np.clip(0.66 + 0.46 * (np.sin(altitude) * np.sin(slope)
                                  + np.cos(altitude) * np.cos(slope) * np.cos(azimuth - aspect)), 0.60, 1.12)
    shade_full = np.asarray(Image.fromarray(shade.astype(np.float32)).resize(
        (ORTHO_PX, ORTHO_PX), Image.Resampling.BICUBIC))

    # The dam face is re-stated as a concrete mesh in the scene (the plan-view
    # crest strip would otherwise stretch into vertical streaks when draped over
    # the heightfield), so the photo itself stays untouched here. Only the crest
    # road centreline is detected, to drive that mesh.
    xs = -half_m + np.arange(DEM_SIZE) / (DEM_SIZE - 1) * 2 * half_m
    ys = half_m - np.arange(DEM_SIZE) / (DEM_SIZE - 1) * 2 * half_m
    grid_x, grid_y = np.meshgrid(xs, ys)
    side = (grid_x - dam_x) * upstream[0] + (grid_y - dam_y) * upstream[1]
    along = grid_x * (-upstream[1]) + grid_y * upstream[0]

    lum = np.asarray(ortho.resize((DEM_SIZE, DEM_SIZE), Image.Resampling.BILINEAR),
                     dtype=np.float32).mean(axis=2)
    band_geo = ((side > -70.0) & (side < 8.0) & (along > -80.0) & (along < 95.0)
                & (dem > 640.0))
    dam_crest = []
    for t in np.arange(-150.0, 150.1, 2.5):
        window = band_geo & (np.abs(along - t) < 1.8)
        if not window.any():
            continue
        index = int(np.argmax(np.where(window, lum, -1.0)))
        row, col = divmod(index, DEM_SIZE)
        if lum[row, col] < 120.0:
            continue
        dam_crest.append([float(grid_x[row, col]), float(grid_y[row, col]), float(dem[row, col])])
    if dam_crest:
        crude = np.array(dam_crest)
        along_crude = crude[:, 0] * (-upstream[1]) + crude[:, 1] * upstream[0]
        keep = ((crude[:, 2] >= level + 1.2) & (crude[:, 2] <= level + 7.0)
                & (along_crude >= -75.0) & (along_crude <= 150.0))
        crude = crude[keep]
        order = np.argsort(crude[:, 0] * (-upstream[1]) + crude[:, 1] * upstream[0])
        crude = crude[order]
        for _ in range(2):
            crude[1:-1] = (crude[:-2] + crude[1:-1] * 2 + crude[2:]) / 4
        dam_crest = [[round(float(x), 1), round(float(y), 1), round(float(z), 1)] for x, y, z in crude]
    print(f'  crest road: {len(dam_crest)} points')

    lit = np.clip(np.asarray(ortho, dtype=np.float32) * shade_full[:, :, None], 0, 255).astype(np.uint8)
    Image.fromarray(lit).filter(ImageFilter.UnsharpMask(radius=1.4, percent=52, threshold=2))\
        .save(OUT / 'ortho.jpg', quality=80, subsampling=1, optimize=True)

    reach = 120.0
    cells = max(1, int(round(reach / span)))
    inside = lake.copy()
    distance = np.zeros_like(dem)
    for step in range(1, cells + 1):
        eroded = inside.copy()
        eroded[1:, :] &= inside[:-1, :]
        eroded[:-1, :] &= inside[1:, :]
        eroded[:, 1:] &= inside[:, :-1]
        eroded[:, :-1] &= inside[:, 1:]
        distance[inside & ~eroded] = step
        inside = eroded
    distance[inside] = cells
    Image.fromarray(np.uint8(np.clip(distance / cells * 255, 0, 255))).save(OUT / 'shore-distance.png', optimize=True)

    def to_cell(x, y):
        col = max(0, min(DEM_SIZE - 1, int(round((half_m + x) / (2 * half_m) * (DEM_SIZE - 1)))))
        row = max(0, min(DEM_SIZE - 1, int(round((half_m - y) / (2 * half_m) * (DEM_SIZE - 1)))))
        return row, col

    def elev(x, y):
        row, col = to_cell(x, y)
        return round(float(dem[row, col]), 1)

    along = np.array([-upstream[1], upstream[0]])  # along the crest

    # Walk along the crest line and keep the highest ground within 30 m of it.
    crest = []
    for t in np.arange(-160, 161, 8):
        px, py = along * t
        best = None
        for s_off in np.arange(-30, 31, 2):
            x, y = px + downstream[0] * s_off, py + downstream[1] * s_off
            z = elev(x, y)
            if best is None or z > best[2]:
                best = (round(x, 1), round(y, 1), z)
        crest.append(best)
    mid = crest[len(crest) // 2]
    if mid[2] <= level:
        mid = max(crest, key=lambda c: c[2])

    objects = [{'id': 'dam', 'x': mid[0], 'y': mid[1], 'z': mid[2]}]
    for name, dist in (('spillway', 105), ('overlook', -170)):
        x = mid[0] + along[0] * dist
        y = mid[1] + along[1] * dist
        objects.append({'id': name, 'x': round(x, 1), 'y': round(y, 1), 'z': elev(x, y)})
    for name, dist in (('powerhouse', 60), ('switchyard', 140)):
        x = mid[0] + downstream[0] * dist
        y = mid[1] + downstream[1] * dist
        objects.append({'id': name, 'x': round(x, 1), 'y': round(y, 1), 'z': elev(x, y)})
    intake_x = mid[0] + upstream[0] * 190
    intake_y = mid[1] + upstream[1] * 190
    objects.append({'id': 'intake', 'x': round(intake_x, 1), 'y': round(intake_y, 1), 'z': elev(intake_x, intake_y)})

    meta = {
        'synthetic': False,
        'site': SITE['name'],
        'site_zh': SITE['name_zh'],
        'region': SITE['region'],
        'timezone': SITE['timezone'],
        'center': {'lat': round(centre_lat, 6), 'lon': round(centre_lon, 6)},
        'bbox': [round(v, 2) for v in bbox],
        'crs': 'EPSG:2056 (LV95); local ENU anchored at the mosaic centre, grid convergence < 0.3°',
        'half_m': half_m,
        'dem': {'file': 'terrain.f32', 'size': DEM_SIZE, 'dtype': 'float32-le', 'unit': 'metre'},
        'grid': {'size': DEM_SIZE, 'dtype': 'float32-le', 'spacing_m': round(2 * half_m / (DEM_SIZE - 1), 3)},
        'ortho': {'file': 'ortho.jpg', 'size': ORTHO_PX, 'ground_m_per_px': round(2 * half_m / ORTHO_PX, 3)},
        'shore_distance': {'file': 'shore-distance.png', 'size': DEM_SIZE, 'max_m': reach},
        'lake_surface_m': round(level, 2),
        'lake_seed': {'x': round(-half_m + seed_col / (DEM_SIZE - 1) * 2 * half_m, 1),
                      'y': round(half_m - seed_row / (DEM_SIZE - 1) * 2 * half_m, 1)},
        'elevation_range': [round(float(dem.min()), 1), round(float(dem.max()), 1)],
        'objects': objects,
        'crest_line': [crest[0], crest[len(crest) // 2], crest[-1]],
        # Brightest pixel per station across the dam crest in the ortho: the road
        # centreline, re-stated as a 6 m ribbon so the crest survives the concrete
        # texture replacement. Derived from SWISSIMAGE, not survey data.
        'dam_crest': dam_crest,
        'dam_crest_width_m': 6.0,
        'pool_side': {'upstream': [round(float(upstream[0]), 3), round(float(upstream[1]), 3)]},
        'anchor_note': 'Object anchors are approximate screen positions derived from the dam coordinate and the imagery; not survey control.',
        'sources': [
            {'name': 'swissALTI3D (swisstopo)', 'url': 'https://www.swisstopo.admin.ch/en/height-model-swissalti3d',
             'license': 'Open government data (swisstopo), attribution required', 'role': 'terrain elevation, 0.5 m'},
            {'name': 'SWISSIMAGE (swisstopo)', 'url': 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage',
             'license': 'Open government data (swisstopo), attribution required', 'role': 'orthoimagery, 10 cm'},
        ],
    }
    (OUT / 'meta.json').write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps({'lake_surface_m': meta['lake_surface_m'], 'range': meta['elevation_range'],
                      'ortho_px': ORTHO_PX, 'objects': objects}, ensure_ascii=False))


if __name__ == '__main__':
    main()
