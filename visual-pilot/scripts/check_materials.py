import unreal as u,json
from pathlib import Path
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
results={}
for name in ['Concrete','Terrain','Water','Fir_twig']:
 m=u.EditorAssetLibrary.load_asset('/Game/VisualPilot/Materials/M_'+name)
 results[name]={'exists':bool(m),'base_expressions':u.MaterialEditingLibrary.get_material_statistics(m).__str__() if m else ''}
(ROOT/'material-statistics.json').write_text(json.dumps(results,indent=2))
u.log_warning('MATERIAL_PROBE '+json.dumps(results))
