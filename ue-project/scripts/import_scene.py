# -*- coding: utf-8 -*-
"""无头导入大坝场景: FBX → 静态网格, 建 DamMap 关卡, 摆 actor, 存盘"""
import unreal

FBX = '/home/shenglin/Desktop/wave/ue-assets/models/reservoir_scene_v1.fbx'
MAP = '/Game/Maps/DamMap'

log = unreal.LogTagName.get_editor_only('PythonLog') if hasattr(unreal, 'LogTagName') else None

# ---------- 1. 导入 FBX ----------
task = unreal.AssetImportTask()
task.filename = FBX
task.destination_path = '/Game/Meshes'
task.automated = True
task.save = True
task.replace_existing = True

opts = unreal.FbxImportUI()
opts.import_mesh = True
opts.import_materials = True
opts.import_textures = False
opts.import_as_skeletal = False
opts.create_physics_asset = False
opts.static_mesh_import_data.combine_meshes = True   # 全场景合成一个静态网格
task.options = opts
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])

mesh = unreal.EditorAssetLibrary.load_asset('/Game/Meshes/reservoir_scene_v1')
assert mesh, 'FBX import failed'
bb = mesh.get_bounds()
unreal.log_warning('MESH SIZE cm: %.0f x %.0f x %.0f' % (bb.box_extent.x*2, bb.box_extent.y*2, bb.box_extent.z*2))

# ---------- 2. 新建关卡(默认模板自带 平行光/天空大气/天空光/高度雾) ----------
els = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
unreal.EditorLevelLibrary.new_level(MAP)
unreal.EditorLevelLibrary.load_level(MAP)

# 删掉模板地板
for a in unreal.EditorLevelLibrary.get_all_level_actors():
    if a.get_class().get_name() in ('Floor', 'StaticMeshActor') and a.get_name().lower().startswith('floor'):
        unreal.EditorLevelLibrary.destroy_actor(a)

# ---------- 3. 摆场景 ----------
a = els.spawn_actor_from_class(unreal.StaticMeshActor, unreal.Vector(0, 0, 0))
if a:
    a.static_mesh_component.set_static_mesh(mesh)
    a.set_actor_label('ReservoirScene')
    unreal.log_warning('SCENE ACTOR OK')
else:
    unreal.log_warning('SCENE ACTOR FAILED')

# 检查模板光照(缺则补)
have = set(a.get_class().get_name() for a in unreal.EditorLevelLibrary.get_all_level_actors())
unreal.log_warning('TEMPLATE ACTORS: %s' % sorted(have))
for cls in ('DirectionalLight', 'SkyAtmosphere', 'SkyLight', 'ExponentialHeightFog'):
    if cls not in have:
        els.spawn_actor_from_class(getattr(unreal, cls), unreal.Vector(0, 0, 0))
        unreal.log_warning('spawned missing %s' % cls)

# 玩家出生点(上游全景机位: Blender(-430,-600,430)m → cm, Y 轴待截图校验)
ps = els.spawn_actor_from_class(unreal.PlayerStart, unreal.Vector(-43000, -60000, 43000))
if ps:
    ps.set_actor_rotation(unreal.Rotator(0, 25, 0), False)

# ---------- 4. 保存 ----------
unreal.EditorLevelLibrary.save_current_level()
unreal.EditorAssetLibrary.save_directory('/Game/Meshes')
unreal.log_warning('IMPORT_DONE')
