"""Project AI-generated orthographic albedo onto the fixed synthetic heightfield."""
from pathlib import Path
import hashlib
import json
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SCENERY = ROOT / 'public' / 'scenery'
source = Image.open(SCENERY / 'ai-orthophoto.png').convert('RGB')
a = np.array(source).copy()
# AI may alter the water contour; remove its water before deriving our own shoreline.
water = (a[:, :, 2].astype(float) > a[:, :, 0] * 1.22) & (a[:, :, 2] > a[:, :, 1] * .91)
for row in range(a.shape[0]):
    ids = np.flatnonzero(water[row])
    for x in ids:
        a[row, x] = a[row, (x + a.shape[1] // 3) % a.shape[1]]
size = a.shape[0]
h = np.fromfile(SCENERY / 'terrain.f32', dtype='<f4').reshape(449, 385)
h = np.asarray(Image.fromarray(h).resize((size, size), Image.Resampling.BICUBIC))
xx = np.linspace(-5200, 5200, size)[None, :]
y = np.linspace(-3600, 8200, size)[:, None]
# Replace the AI's baked dam footprint with nearby forest; engineering is real geometry.
footprint = (np.abs(xx) < 1050) & (y > -650) & (y < 100)
forest = np.roll(a, size // 4, axis=1)
a = np.where(footprint[:, :, None], forest, a)
shore = np.clip((160 - h) / 24, 0, 1) * ((y > 90) & (y < 5600))
soil = np.array([121, 111, 87], dtype=float)
a = a * (1 - shore[:, :, None] * .82) + soil * shore[:, :, None] * .82
Image.fromarray(np.uint8(np.clip(a, 0, 255))).resize((4096, 4096), Image.Resampling.LANCZOS).save(SCENERY / 'valley-color.jpg', quality=94, subsampling=0)
manifest_path = SCENERY / 'manifest.json'
manifest = json.loads(manifest_path.read_text())
manifest['albedo_source'] = 'GPT Image 2 via dmxapi; AI synthetic orthographic texture, locally masked to mathematical heightfield; not survey imagery'
manifest['sha256'] = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(SCENERY.iterdir()) if p.name != 'manifest.json'}
manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
print('AI albedo applied; manifest updated')
