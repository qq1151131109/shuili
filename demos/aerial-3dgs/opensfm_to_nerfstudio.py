#!/usr/bin/env python3
"""OpenSfM undistorted reconstruction -> Nerfstudio transforms.json + sparse PLY."""
import json, sys
from pathlib import Path
import numpy as np

src = Path(sys.argv[1]).resolve()      # .../opensfm/undistorted
out = Path(sys.argv[2]).resolve()      # dataset dir to create
assert (src / 'reconstruction.json').is_file()
out.mkdir(parents=True, exist_ok=True)
images_out = out / 'images'
images_out.mkdir(exist_ok=True)

recon = json.loads((src / 'reconstruction.json').read_text())[0]
cameras, shots, points = recon['cameras'], recon['shots'], recon['points']
cam = next(iter(cameras.values()))
assert cam['projection_type'] == 'perspective', cam['projection_type']
w, h = int(cam['width']), int(cam['height'])
focal = float(cam['focal']) * max(w, h)

def rodrigues(v):
    v = np.asarray(v, dtype=np.float64)
    t = np.linalg.norm(v)
    if t < 1e-14:
        return np.eye(3)
    k = v / t
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * (K @ K)

flip = np.diag([1.0, -1.0, -1.0])
frames = []
for name, shot in sorted(shots.items()):
    R = rodrigues(shot['rotation'])
    t = np.asarray(shot['translation'], dtype=np.float64)
    c2w_cv = np.eye(4)
    c2w_cv[:3, :3] = R.T
    c2w_cv[:3, 3] = -R.T @ t
    c2w_gl = c2w_cv.copy()
    c2w_gl[:3, :3] = c2w_cv[:3, :3] @ flip
    frames.append({
        'file_path': f'images/{name}',
        'w': w, 'h': h,
        'fl_x': focal, 'fl_y': focal,
        'cx': w / 2.0, 'cy': h / 2.0,
        'transform_matrix': c2w_gl.tolist(),
    })

ply = out / 'sparse.ply'
with ply.open('w') as f:
    f.write('ply\nformat ascii 1.0\nelement vertex %d\n' % len(points))
    f.write('property float x\nproperty float y\nproperty float z\n')
    f.write('property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n')
    for p in points.values():
        x, y, z = p['coordinates']
        r, g, b = [int(max(0, min(255, round(c)))) for c in p['color']]
        f.write(f'{x:.6f} {y:.6f} {z:.6f} {r} {g} {b}\n')

(out / 'transforms.json').write_text(json.dumps({
    'camera_model': 'OPENCV',
    'fl_x': focal, 'fl_y': focal, 'cx': w / 2, 'cy': h / 2, 'w': w, 'h': h,
    'ply_file_path': 'sparse.ply',
    'frames': frames,
}, indent=2))
print(json.dumps({'frames': len(frames), 'points': len(points), 'size': [w, h], 'focal': round(focal, 2)}, indent=2))
