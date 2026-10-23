import unreal as u,json
from pathlib import Path
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
assert u.EditorLevelLibrary.load_level('/Game/VisualPilot/Maps/ReservoirPilot')
actors=u.get_editor_subsystem(u.EditorActorSubsystem).get_all_level_actors()
labels=[a.get_actor_label() for a in actors]
assert 'Terrain' in labels and 'Concrete' in labels and 'Water' in labels
assert sum(x.startswith('Fir_') for x in labels)>=100
assert all(u.EditorAssetLibrary.load_asset('/Game/VisualPilot/Materials/M_'+name) for name in ['Concrete','Terrain','Water'])
summary={'actors':len(labels),'trees':sum(x.startswith('Fir_') for x in labels),'rocks':sum(x.startswith('ShoreRock_') for x in labels),'cameras':[x for x in labels if x.startswith('PilotCamera_')],'map':'/Game/VisualPilot/Maps/ReservoirPilot'}
(ROOT/'ue-saved-validation.json').write_text(json.dumps(summary,indent=2))
u.log_warning('PILOT_SAVED_VERIFIED '+json.dumps(summary))
