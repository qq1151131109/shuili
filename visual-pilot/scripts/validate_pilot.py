from pathlib import Path
import json,hashlib
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
m=json.loads((ROOT/'scene-manifest.json').read_text())
assert m['units']=='meters' and m['fictional']
groups={x['group'] for x in m['groups']}
assert {'Terrain','Concrete','Gate','Water','Flow','Grass'}<=groups
assert all(Path(x['file']).is_file() and Path(x['file']).stat().st_size>100 for x in m['groups'])
assert all(-20<s[2]<250 for s in m['surface_samples'])
t=json.loads((ROOT/'vegetation/fir-tree-validation.json').read_text())
assert t['pilot_polygons']<50000 and t['original_polygons']>100000
v=json.loads((ROOT/'ue-saved-validation.json').read_text())
assert v['trees']==700 and v['rocks']==65 and len(v['cameras'])==2
for f in json.loads((ROOT/'manifest.json').read_text())['files']:
 b=(ROOT/f['path']).read_bytes();assert hashlib.md5(b).hexdigest()==f['md5']
print('PASS: semantic mesh files, terrain range, vegetation reduction, saved actors, asset provenance')
