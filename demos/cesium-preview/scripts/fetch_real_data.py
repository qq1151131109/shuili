"""Fetch public-domain US elevation and orthoimagery for one real reservoir.

Sources (public domain, US Government):
  * 3DEP elevation: https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer
  * NAIP orthoimagery (0.3 m): https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer

The service calls happen only when regenerating assets. Committed outputs in
public/scenery/real/ are enough for npm run build, so offline/CI builds never
touch the network. Site: Fontana Dam, NC (TVA). Not a Chinese reservoir.
"""
from pathlib import Path
import io
import json
import math
import struct
import time
import urllib.parse
import urllib.request

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'public' / 'scenery' / 'real'
OUT.mkdir(parents=True, exist_ok=True)
# Raw downloads stay out of the published output so the offline bundle is not
# inflated by the 16 MB full-resolution grid and the un-hillshaded mosaic.
CACHE = ROOT / '.cache'
CACHE.mkdir(parents=True, exist_ok=True)

SITE = {
    'name': 'Fontana Dam',
    'name_zh': '方塔纳大坝',
    'region': 'Little Tennessee River, North Carolina, USA',
    'lat': 35.4525,
    'lon': -83.8044,
    # Half extent in metres; keeps the dam, the pool arm and the tailwater in frame.
    'half_m': 1250.0,
    'dam_lat': 35.45205,
    'dam_lon': -83.80445,
}
DEM_SIZE = 2048
ORTHO_SIZE = 3600

DEM_SERVICE = 'https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage'
ORTHO_SERVICE = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage'


def metres_per_degree(lat):
    return (111320.0 * math.cos(math.radians(lat)), 110574.0)


def bbox_of(site):
    mx, my = metres_per_degree(site['lat'])
    dlon = site['half_m'] / mx
    dlat = site['half_m'] / my
    return (site['lon'] - dlon, site['lat'] - dlat, site['lon'] + dlon, site['lat'] + dlat)


def fetch(url, timeout=180, attempts=3):
    """Retry transient TLS/HTTP failures; the public services occasionally drop."""
    last = None
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(url, timeout=timeout) as response:
                if response.status != 200:
                    raise RuntimeError(f'{url} -> HTTP {response.status}')
                return response.read()
        except Exception as error:  # noqa: BLE001 - surface the last failure only
            last = error
            time.sleep(2 + attempt * 3)
    raise last


def export_url(service, bbox, size, image_format='tiff'):
    query = {
        'bbox': ','.join(f'{v:.8f}' for v in bbox),
        'bboxSR': '4326', 'imageSR': '4326',
        'size': f'{size[0]},{size[1]}',
        'format': image_format, 'pixelType': 'F32',
        'interpolation': 'RSP_BilinearInterpolation',
        'f': 'image',
    }
    return f'{service}?{urllib.parse.urlencode(query)}'


def read_float_tiff(payload):
    """Minimal reader for the uncompressed single-band F32 TIFF served by 3DEP.

    Large exports come back tiled (128x128) instead of stripped, so both layouts
    are handled; compressed payloads are rejected rather than mis-read.
    """
    if payload[:2] not in (b'II', b'MM'):
        raise ValueError('not a TIFF')
    order = '<' if payload[:2] == b'II' else '>'
    unit = {1: 1, 2: 1, 3: 2, 4: 4, 12: 8, 16: 8}
    fmt = {1: 'B', 2: 's', 3: 'H', 4: 'I', 12: 'd', 16: 'Q'}
    ifd = struct.unpack(order + 'I', payload[4:8])[0]
    count = struct.unpack(order + 'H', payload[ifd:ifd + 2])[0]

    def values(tag):
        for i in range(count):
            base = ifd + 2 + i * 12
            entry, kind, length = struct.unpack(order + 'HHI', payload[base:base + 8])
            if entry != tag:
                continue
            total = unit[kind] * length
            start = base + 8 if total <= 4 else struct.unpack(order + 'I', payload[base + 8:base + 12])[0]
            if kind == 2:
                return payload[start:start + length].decode('ascii', 'replace')
            return list(struct.unpack(order + fmt[kind] * length, payload[start:start + total]))
        return None

    width, height = values(256)[0], values(257)[0]
    if values(259)[0] != 1:
        raise ValueError('compressed TIFF is not supported')
    if values(258)[0] != 32:
        raise ValueError('expected 32-bit samples')
    if values(339)[0] not in (1, 3):
        raise ValueError('unexpected sample format')
    result = np.empty((height, width), dtype=np.float32)
    tile_width = values(322)
    if tile_width:
        tile_w, tile_h = tile_width[0], values(323)[0]
        offsets, counts = values(324), values(325)
        across = (width + tile_w - 1) // tile_w
        for index, (offset, size) in enumerate(zip(offsets, counts)):
            row, col = divmod(index, across)
            block = np.frombuffer(payload[offset:offset + size], dtype=order + 'f4').reshape(tile_h, tile_w)
            rows = min(tile_h, height - row * tile_h)
            cols = min(tile_w, width - col * tile_w)
            result[row * tile_h:row * tile_h + rows, col * tile_w:col * tile_w + cols] = block[:rows, :cols]
        return result
    offsets, lengths = values(273), values(279)
    rows_per_strip = values(278)[0]
    line = 0
    for offset, size in zip(offsets, lengths):
        block = np.frombuffer(payload[offset:offset + size], dtype=order + 'f4')
        rows = min(rows_per_strip, height - line)
        result[line:line + rows] = block[:rows * width].reshape(rows, width)
        line += rows
    return result


def fetch_dem(bbox):
    payload = fetch(export_url(DEM_SERVICE, bbox, (DEM_SIZE, DEM_SIZE)))
    return read_float_tiff(payload)


def fetch_ortho(bbox):
    """One full-extent export. The service snaps quadrant requests to its own pixel
    grid, so hand-tiling produced seams and duplicated features; a single request
    at the largest reliable size is both correct and simpler. That caps the
    texture near 0.85 m/px, which is why the scene also bakes a DEM-derived
    hillshade and renders a finer terrain grid to carry the missing detail.
    """
    payload = fetch(export_url(ORTHO_SERVICE, bbox, (ORTHO_SIZE, ORTHO_SIZE), 'png32'), timeout=420)
    return Image.open(io.BytesIO(payload)).convert('RGB')


def main():
    bbox = bbox_of(SITE)
    dem = fetch_dem(bbox)
    if not np.isfinite(dem).all():
        dem = np.nan_to_num(dem, nan=float(np.nanmedian(dem)))
    # Nodata is reported as a very negative sentinel by some 3DEP products.
    dem[dem < -1000] = float(np.nanmedian(dem[dem > -1000]))
    # Full-resolution download stays out of git; prepare_real_assets.py reduces it.
    (CACHE / 'terrain-source.f32').write_bytes(dem.astype('<f4').tobytes())
    ortho = fetch_ortho(bbox)
    ortho.save(CACHE / 'ortho-source.jpg', quality=92, subsampling=1, optimize=True)
    meta = {
        'synthetic': False,
        'site': SITE['name'],
        'site_zh': SITE['name_zh'],
        'region': SITE['region'],
        'center': {'lat': SITE['lat'], 'lon': SITE['lon']},
        'bbox': bbox,
        'half_m': SITE['half_m'],
        'dem': {'file': 'terrain.f32', 'size': DEM_SIZE, 'dtype': 'float32-le', 'unit': 'metre'},
        'ortho': {'file': 'ortho.jpg', 'size': ORTHO_SIZE},
        'elevation_range': [float(dem.min()), float(dem.max())],
        'sources': [
            {'name': 'USGS 3DEP Elevation', 'url': DEM_SERVICE.split('/exportImage')[0],
             'license': 'US Government public domain', 'role': 'terrain elevation'},
            {'name': 'USGS NAIP orthoimagery (The National Map)', 'url': ORTHO_SERVICE.split('/exportImage')[0],
             'license': 'Public Domain with attribution', 'role': 'surface colour, ~0.3 m source'},
        ],
    }
    (OUT / 'meta.json').write_text(json.dumps(meta, indent=2, ensure_ascii=False) + '\n')
    print(f"DEM {DEM_SIZE}² {dem.min():.1f}..{dem.max():.1f} m; ortho {ORTHO_SIZE}²")


if __name__ == '__main__':
    main()
