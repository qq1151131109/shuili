# -*- coding: utf-8 -*-
"""修正: Rotator(pitch,yaw,roll) 参数顺序 + 用包围盒中心判定 Y 轴镜像, 重设相机/太阳"""
import math
import unreal

unreal.EditorLevelLibrary.load_level('/Game/Maps/DamMap')
els = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)

# Blender 场景 Y 范围 -700..1100, 中心 +200m。若 UE 包围盒 origin.y 为 +20000cm → 无镜像; -20000 → Y 翻转
mesh = unreal.EditorAssetLibrary.load_asset('/Game/Meshes/reservoir_scene_v1')
origin = mesh.get_bounds().origin
mirror = origin.y < 0
unreal.log_warning('BOUNDS ORIGIN cm: (%.0f, %.0f, %.0f) mirrorY=%s' % (origin.x, origin.y, origin.z, mirror))

# Blender 相机 (-430,-600,430) → 目标 (0,0,140): 方向 (430,600,-290)
bx, by = 430.0, 600.0
if mirror: by = -by
yaw = math.degrees(math.atan2(by, bx))
pitch = math.degrees(math.atan2(-290.0, math.hypot(bx, by)))
ps_y = -60000.0 if not mirror else 60000.0

for a in unreal.EditorLevelLibrary.get_all_level_actors():
    n = a.get_class().get_name()
    if n == 'PlayerStart':
        a.set_actor_location(unreal.Vector(-43000, ps_y, 43000), False)
        a.set_actor_rotation(unreal.Rotator(pitch, yaw, 0.0), False)   # (pitch, yaw, roll)!
        unreal.log_warning('PLAYERSTART loc/rot set, yaw=%.1f pitch=%.1f' % (yaw, pitch))
    if n == 'DirectionalLight':
        a.set_actor_rotation(unreal.Rotator(-52.0, 30.0, 0.0), False)
        comp = a.get_component_by_class(unreal.DirectionalLightComponent)
        if comp:
            comp.set_intensity(8.0)
        unreal.log_warning('SUN set pitch=-52 yaw=30')

unreal.EditorLevelLibrary.save_current_level()
unreal.log_warning('TWEAK_DONE')
