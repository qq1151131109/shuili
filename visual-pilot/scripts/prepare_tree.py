import bpy,json
from pathlib import Path
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=str(ROOT/'vegetation/fir_tree_01/fir_tree_01_1k.fbx'))
obs=[o for o in bpy.context.scene.objects if o.type=='MESH']
print('FIR_SOURCE',[(o.name,len(o.data.polygons),list(o.dimensions)) for o in obs],flush=True)
# Use a single tree assembly and retain two material groups.
bpy.ops.object.select_all(action='DESELECT')
for o in obs:o.select_set(True)
bpy.context.view_layer.objects.active=obs[0];bpy.ops.object.join();o=bpy.context.object
before=len(o.data.polygons)
m=o.modifiers.new('PilotLOD','DECIMATE');m.ratio=min(1,18000/max(1,before));m.use_collapse_triangulate=True
bpy.ops.object.modifier_apply(modifier=m.name)
# Preserve original authored placement; center at ground using bounds.
from mathutils import Vector
coords=[o.matrix_world@Vector(c) for c in o.bound_box]
mn=Vector(tuple(min(v[i] for v in coords) for i in range(3)));mx=Vector(tuple(max(v[i] for v in coords) for i in range(3)))
o.location-=Vector(((mn.x+mx.x)/2,(mn.y+mx.y)/2,mn.z))
# Store in meters at roughly 14m; some source FBX uses centimeters.
height=mx.z-mn.z;s=14/max(height,.001);o.scale*=s
bpy.ops.object.transform_apply(location=True,rotation=True,scale=True)
o.name='FirTreePilot'
f=ROOT/'models/FirTree.fbx'
bpy.ops.export_scene.fbx(filepath=str(f),use_selection=True,object_types={'MESH'},axis_forward='Y',axis_up='Z',apply_scale_options='FBX_SCALE_ALL',add_leaf_bones=False)
(ROOT/'vegetation/fir-tree-validation.json').write_text(json.dumps({'original_polygons':before,'pilot_polygons':len(o.data.polygons),'materials':[m.name for m in o.data.materials],'height_m':14,'file':str(f)},indent=2))
print('FIR_READY',len(o.data.polygons),[m.name for m in o.data.materials],flush=True)
