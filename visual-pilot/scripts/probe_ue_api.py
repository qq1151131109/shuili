import unreal
from pathlib import Path
lines=[]
def print(*values): lines.append(' '.join(str(v) for v in values))
for name in ['MaterialExpressionCustom','CustomInput','MaterialExpressionTextureObject','MaterialExpressionWorldPosition','MaterialExpressionVertexNormalWS','PostProcessSettings','EditorLevelSubsystem']:
 c=getattr(unreal,name,None)
 print('API',name, str(c.__doc__)[:1400] if c else 'MISSING')
print('ENUM',list(unreal.CustomMaterialOutputType.__dict__.keys()))
print('DONE_PROBE')
Path('/home/shenglin/Desktop/wave/visual-pilot/api-signatures.txt').write_text('\n'.join(lines))
