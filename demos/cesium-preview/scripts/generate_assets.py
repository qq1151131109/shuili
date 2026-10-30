"""Deterministic, wholly synthetic scenery. No imagery, DEM or network inputs.
Regenerate with Python 3, NumPy and Pillow; generated files are shipped for builds.
"""
from pathlib import Path
import hashlib
import json
import numpy as np
from PIL import Image, ImageFilter, ImageDraw

OUT = Path(__file__).resolve().parents[1] / 'public' / 'scenery'
OUT.mkdir(parents=True, exist_ok=True)
SEED = 20261029
rng = np.random.default_rng(SEED)
BOUNDS = [-5200, 5200, -3600, 8200]


def terrain(x, y):
    center = 160 * np.sin(y / 1050) + 70 * np.sin(y / 430)
    width = 570 + 470 * np.exp(-((y - 1800) / 1750) ** 2)
    width += 140 * np.exp(-((y - 3700) / 650) ** 2)
    d = np.abs(x - center)
    floor = 62 + 0.014 * np.maximum(y, 0)
    h = floor + 195 * (d / width) ** 1.64
    h = np.minimum(h, 570 + 85 * np.sin(x / 700 + y / 1200))
    # Unequal ridges and tributary coves, blended away from the valley floor.
    relief = (38 * np.sin(x / 250 + y / 390) + 24 * np.cos(y / 190 - x / 420)
              + 12 * np.sin(x / 90 + y / 155) + 5 * np.cos(x / 43 - y / 67))
    h += relief * np.minimum(d / width, 1.5) ** 1.1
    # The upstream basin closes into the headwater valley.
    h += 250 * np.clip((y - 4050) / 1800, 0, 1) ** 1.5
    # A small synthetic terrace for the management compound, downstream of the dam.
    terrace = np.exp(-(((x + 470) / 165) ** 6 + ((y + 490) / 180) ** 6))
    return h * (1 - terrace) + 104 * terrace


def noise(size, scale):
    a = rng.random((scale, scale), dtype=np.float32)
    return np.asarray(Image.fromarray(a).resize((size, size), Image.Resampling.BICUBIC))


# Terrain grid and tree positions use the same field as the imagery.
nx, ny = 385, 449
xs = np.linspace(BOUNDS[0], BOUNDS[1], nx)
ys = np.linspace(BOUNDS[2], BOUNDS[3], ny)
x, y = np.meshgrid(xs, ys)
h = terrain(x, y).astype('<f4')
(OUT / 'terrain.f32').write_bytes(h.tobytes())

size = 4096
xx = np.linspace(BOUNDS[0], BOUNDS[1], size, dtype=np.float32)[None, :]
yy = np.linspace(BOUNDS[2], BOUNDS[3], size, dtype=np.float32)[:, None]
z = terrain(xx, yy)
n1, n2, n3 = noise(size, 24), noise(size, 170), noise(size, 1050)
canopy = noise(size, 2100)
shade = 0.82 + 0.29 * n2 + 0.19 * n3 + 0.12 * canopy
colors = np.empty((size, size, 3), dtype=np.float32)
for i, (base, macro) in enumerate([(48, 34), (77, 35), (40, 19)]):
    colors[:, :, i] = (base + macro * n1) * shade
# Warm exposed soil and rock along steep crests, sandy drawdown margins.
gy, gx = np.gradient(z, (BOUNDS[3] - BOUNDS[2]) / size, (BOUNDS[1] - BOUNDS[0]) / size)
rock = np.clip((np.hypot(gx, gy) - 0.85) * 0.58, 0, 0.48) * n2
for i, c in enumerate([139, 137, 104]):
    colors[:, :, i] = colors[:, :, i] * (1 - rock) + c * rock
shore = np.clip(1 - np.abs(z - 141) / 14, 0, 1) * 0.85
shore *= (yy > 175) & (yy < 4800)
for i, c in enumerate([157, 146, 103]):
    colors[:, :, i] = colors[:, :, i] * (1 - shore) + (c + n3 * 15) * shore
# Fine canopy shadowing is baked, broad lighting is handled by Cesium.
hillshade = np.clip(0.96 + gx * -0.09 + gy * 0.07, 0.75, 1.14)
colors *= hillshade[:, :, None]
# Image v=0 is the southern edge; runtime UVs account for image orientation.
Image.fromarray(np.clip(colors, 0, 255).astype(np.uint8)).save(OUT / 'valley-color.jpg', quality=93, subsampling=0)
del colors, z, n1, n2, n3, canopy, gx, gy, rock, shore

# Seamless fine aggregate textures, generated at native resolution.
for name, base in [('riprap', (153, 151, 132)), ('concrete', (172, 174, 161)), ('asphalt', (66, 74, 73))]:
    n = 1024
    grains = rng.normal(0, 8 if name == 'riprap' else 4, (n, n, 1))
    im = np.clip(np.array(base)[None, None, :] + grains, 0, 255).astype(np.uint8)
    image = Image.fromarray(im)
    if name == 'riprap':
        draw = ImageDraw.Draw(image)
        for _ in range(11000):
            px, py = rng.integers(0, n, 2)
            r = int(rng.integers(2, 10))
            v = int(rng.integers(-35, 28))
            c = tuple(int(np.clip(k + v, 0, 255)) for k in base)
            draw.polygon([(int(px-r),int(py)),(int(px),int(py-r)),(int(px+r),int(py-1)),(int(px+r//2),int(py+r))], fill=c)
    image.save(OUT / f'{name}.jpg', quality=91)

# Organic alpha-cutout crowns used as upright crossed cards, with real 3D trunks.
for variant in range(3):
    n = 512
    image = Image.new('RGBA', (n, n), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.line([(255, 492), (255, 165)], fill=(80, 69, 44, 255), width=15)
    for _ in range(980):
        a = rng.uniform(0, 2 * np.pi)
        r = np.sqrt(rng.random())
        px = 256 + np.cos(a) * r * (172 + 14 * variant)
        py = 215 + np.sin(a) * r * (183 - 12 * variant)
        rad = int(rng.integers(6, 24))
        light = (1 - px / 512) * 22 + rng.uniform(-15, 18)
        color = (int(42 + light), int(76 + light * 1.2 + variant * 5), int(28 + light * 0.55), 255)
        draw.ellipse((px-rad, py-rad, px+rad, py+rad), fill=color)
    image = image.filter(ImageFilter.GaussianBlur(0.45))
    image.save(OUT / f'tree-{variant}.png', optimize=True)

# Seeded placements, exclude water, the dam footprint, roads and management compound.
trees = []
for _ in range(38000):
    tx, ty = rng.uniform(-2350, 2350), rng.uniform(-1800, 5400)
    tz = float(terrain(np.array(tx), np.array(ty)))
    if tz < 160 or tz > 680 or (abs(tx) < 730 and -390 < ty < 300):
        continue
    if ((tx + 470) / 210) ** 2 + ((ty + 490) / 240) ** 2 < 1.5:
        continue
    if rng.random() < 0.61:
        continue
    trees.append([round(tx, 2), round(ty, 2), round(tz, 2), round(float(rng.uniform(10, 23)), 2), int(rng.integers(0, 3))])
(OUT / 'trees.json').write_text(json.dumps(trees, separators=(',', ':')))
files = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(OUT.iterdir()) if p.name != 'manifest.json'}
(OUT / 'manifest.json').write_text(json.dumps({
    'synthetic': True, 'seed': SEED, 'source': 'Local mathematical field; no DEM or imagery',
    'bounds': BOUNDS, 'nx': nx, 'ny': ny, 'trees': len(trees), 'sha256': files,
}, indent=2) + '\n')
print(f'Generated {nx}×{ny} terrain, 4096² albedo and {len(trees)} trees at {OUT}')
