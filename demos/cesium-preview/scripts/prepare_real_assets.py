"""Reduce the fetched public data to committed, build-ready assets.

Input  : public/scenery/real/terrain.f32 (2048²) and ortho.jpg (4096²)
Output : public/scenery/real/terrain.f32 (1024²), meta.json with lake surface,
         a flood-fill seed and the surveyed-by-imagery object anchors.

Nothing here downloads data; run scripts/fetch_real_data.py first if the source
files are missing. Anchors were read off the orthographic mosaic at 50 m grid
spacing and are reported as approximate: they locate a screen object, they are
not engineering coordinates.
"""
from pathlib import Path
import json

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
REAL = ROOT / 'public' / 'scenery' / 'real'
CACHE = ROOT / '.cache'
SOURCE_SIZE = 2048
KEEP_SIZE = 1024

# Local metres east/north of the mosaic centre, read from the 50 m grid overlay.
CREST_BOX = (-330.0, 180.0, -40.0, 60.0)
ANCHORS = {
    'spillway': (218.0, -10.0),
    'powerhouse': (-52.0, -80.0),
    'switchyard': (-54.0, -142.0),
    'intake': (-232.0, 60.0),
    'overlook': (-352.0, -34.0),
}
LAKE_SEED = (0.0, 420.0)


def main():
    meta = json.loads((REAL / 'meta.json').read_text())
    half = float(meta['half_m'])
    raw = np.fromfile(CACHE / 'terrain-source.f32', dtype='<f4')
    if raw.size != SOURCE_SIZE * SOURCE_SIZE:
        raise SystemExit(f'unexpected source grid {raw.size}')
    source = raw.reshape(SOURCE_SIZE, SOURCE_SIZE)
    step = SOURCE_SIZE // KEEP_SIZE
    reduced = source.reshape(KEEP_SIZE, step, KEEP_SIZE, step).mean(axis=(1, 3)).astype('<f4')
    reduced.tofile(REAL / 'terrain.f32')

    # The reservoir surface is a large flat plateau in LiDAR-derived DEMs.
    counts, edges = np.histogram(source[(source > 0)], bins=400)
    level = float((edges[int(np.argmax(counts))] + edges[int(np.argmax(counts)) + 1]) / 2)

    def elevation(x, y):
        col = int(round((x + half) / (2 * half) * (KEEP_SIZE - 1)))
        row = int(round((half - y) / (2 * half) * (KEEP_SIZE - 1)))
        col = max(0, min(KEEP_SIZE - 1, col))
        row = max(0, min(KEEP_SIZE - 1, row))
        return float(reduced[row, col])

    def index(x, y):
        col = max(0, min(KEEP_SIZE - 1, int(round((x + half) / (2 * half) * (KEEP_SIZE - 1)))))
        row = max(0, min(KEEP_SIZE - 1, int(round((half - y) / (2 * half) * (KEEP_SIZE - 1)))))
        return row, col

    # The crest is the highest ground of each cross-valley column inside the dam box.
    x0, x1, y0, y1 = CREST_BOX
    crest = []
    for x in np.arange(x0, x1 + 1, 8):
        rows = [index(x, y)[0] for y in np.arange(y0, y1 + 1, 2)]
        top = max(range(len(rows)), key=lambda k: reduced[rows[k], index(x, y0)[1]])
        crest.append((float(x), y0 + top * 2, float(reduced[rows[top], index(x, y0)[1]])))
    mid = crest[len(crest) // 2]
    objects = [{'id': 'dam', 'x': round(mid[0], 1), 'y': round(mid[1], 1), 'z': round(mid[2], 1)}]
    for name, (x, y) in ANCHORS.items():
        objects.append({'id': name, 'x': x, 'y': y, 'z': round(elevation(x, y), 1)})

    # Shoreline distance inside the pool, used for a shallow-water gradient.
    # This DEM stores the flat water surface, not bathymetry, so depth cannot be
    # derived; distance to the recorded shoreline is the honest substitute.
    seed_col = max(0, min(KEEP_SIZE - 1, int(round((LAKE_SEED[0] + half) / (2 * half) * (KEEP_SIZE - 1)))))
    seed_row = max(0, min(KEEP_SIZE - 1, int(round((half - LAKE_SEED[1]) / (2 * half) * (KEEP_SIZE - 1)))))
    lake = np.zeros((KEEP_SIZE, KEEP_SIZE), dtype=bool)
    stack = [(seed_row, seed_col)]
    lake[seed_row, seed_col] = True
    while stack:
        row, col = stack.pop()
        for next_row, next_col in ((row - 1, col), (row + 1, col), (row, col - 1), (row, col + 1)):
            if not (0 <= next_row < KEEP_SIZE and 0 <= next_col < KEEP_SIZE):
                continue
            if lake[next_row, next_col] or reduced[next_row, next_col] > level:
                continue
            lake[next_row, next_col] = True
            stack.append((next_row, next_col))
    reach = 120.0
    cells = int(round(reach / (2 * half / (KEEP_SIZE - 1))))
    inside = lake.copy()
    distance = np.zeros((KEEP_SIZE, KEEP_SIZE), dtype=np.float32)
    for step in range(1, cells + 1):
        eroded = inside.copy()
        eroded[1:, :] &= inside[:-1, :]
        eroded[:-1, :] &= inside[1:, :]
        eroded[:, 1:] &= inside[:, :-1]
        eroded[:, :-1] &= inside[:, 1:]
        distance[inside & ~eroded] = step
        inside = eroded
    distance[inside] = cells
    offshore = np.uint8(np.clip(distance / cells * 255, 0, 255))
    Image.fromarray(offshore).save(REAL / 'shore-distance.png', optimize=True)

    # Bake a cartographic hillshade (NW sun, the GIS convention) into the albedo and
    # render the terrain without a second light. Dynamic Phong on top of an already
    # lit aerial photo produced vertical canopy streaks on steep slopes.
    ortho = Image.open(CACHE / 'ortho-source.jpg').convert('RGB')
    ortho_size = ortho.width
    relief = np.asarray(Image.fromarray(reduced).resize((ortho_size, ortho_size), Image.Resampling.BICUBIC))
    span = 2 * half / (ortho_size - 1)
    gy, gx = np.gradient(relief, span, span)
    azimuth, altitude = np.radians(315.0), np.radians(42.0)
    slope = np.pi / 2 - np.arctan(np.hypot(gx, gy))
    aspect = np.arctan2(-gx, gy)
    shade = (np.sin(altitude) * np.sin(slope)
             + np.cos(altitude) * np.cos(slope) * np.cos(azimuth - aspect))
    shade = np.clip(0.60 + 0.55 * shade, 0.55, 1.16).astype(np.float32)
    lit = np.asarray(ortho, dtype=np.float32) * shade[:, :, None]
    lit = np.clip(lit, 0, 255).astype(np.uint8)
    # A light unsharp mask restores the crispness lost to resampling.
    image = Image.fromarray(lit).filter(ImageFilter.UnsharpMask(radius=1.6, percent=58, threshold=2))
    image.save(REAL / 'ortho.jpg', quality=86, subsampling=1, optimize=True)
    meta.update({
        'synthetic': False,
        'grid': {'size': KEEP_SIZE, 'dtype': 'float32-le', 'spacing_m': round(2 * half / (KEEP_SIZE - 1), 3)},
        'lake_surface_m': round(level, 2),
        'lake_seed': {'x': LAKE_SEED[0], 'y': LAKE_SEED[1]},
        'elevation_range': [round(float(reduced.min()), 1), round(float(reduced.max()), 1)],
        'objects': objects,
        'crest_line': [{'x': round(c[0], 1), 'y': round(c[1], 1), 'z': round(c[2], 1)} for c in (crest[0], crest[len(crest) // 2], crest[-1])],
        'shore_distance': {'file': 'shore-distance.png', 'size': KEEP_SIZE, 'max_m': reach},
        'anchor_note': 'Object anchors read from the 50 m grid over the ortho mosaic; approximate screen positions, not survey control.',
        'ortho': {'file': 'ortho.jpg', 'size': ortho_size, 'ground_m_per_px': round(2 * half / ortho_size, 3)},
    })
    meta['dem'] = {'file': 'terrain.f32', 'size': KEEP_SIZE, 'dtype': 'float32-le', 'unit': 'metre'}
    (REAL / 'meta.json').write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps({'lake_surface_m': meta['lake_surface_m'], 'elevation_range': meta['elevation_range'],
                      'objects': objects}, ensure_ascii=False))


if __name__ == '__main__':
    main()
