# -*- coding: utf-8 -*-
"""
水库大坝场景 v1 —— 工程比例正确的重力坝 + 山谷地形
高程体系(m): 建基面 105, 坝顶 190, 正常蓄水位 183, 汛限 185(红线), 溢流堰顶 176
河流方向: 上游 -Y, 下游 +Y; 坝轴线沿 X
输出: FBX(给 UE 导入) + Cycles 渲染图(质量预览)
"""
import bpy, bmesh, math, random
from mathutils import Vector, Euler

random.seed(7)

OUT_DIR = "/home/shenglin/Desktop/wave/ue-assets"
CREST, BASE_EL, NORMAL_LV, FLOOD_LV, WEIR_EL = 190.0, 93.0, 183.0, 185.0, 176.0

# ---------- 清场 ----------
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ---------- 材质 ----------
def mat(name, color, rough=0.8, metal=0.0, emit=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if emit:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1)
        bsdf.inputs["Emission Strength"].default_value = 0.6
    return m

M_CONC   = mat("SM_Concrete_Dam",   (0.62, 0.63, 0.65), rough=0.75)
M_CONC_D = mat("SM_Concrete_Dark",  (0.42, 0.43, 0.45), rough=0.85)
M_PIER   = mat("SM_Concrete_Pier",  (0.70, 0.71, 0.72), rough=0.7)
M_GATE   = mat("SM_Metal_Gate",     (0.72, 0.28, 0.10), rough=0.45, metal=0.6)
M_RAIL   = mat("SM_Metal_Rail",     (0.15, 0.16, 0.18), rough=0.4, metal=0.7)
M_WATER  = mat("SM_Water_Reservoir",(0.02, 0.11, 0.22), rough=0.1, metal=0.0)
M_HOIST  = mat("SM_Building_Hoist", (0.80, 0.78, 0.74), rough=0.8)
M_GLASS  = mat("SM_Glass",          (0.3, 0.45, 0.55),  rough=0.1, metal=0.2)

# 水面微波动
nt = M_WATER.node_tree
n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 240
n.inputs["Detail"].default_value = 8
bump = nt.nodes.new("ShaderNodeBump"); bump.inputs["Strength"].default_value = 0.16
nt.links.new(n.outputs["Fac"], bump.inputs["Height"])
nt.links.new(bump.outputs["Normal"], nt.nodes["Principled BSDF"].inputs["Normal"])

def weather(m, strength=0.8):
    """混凝土做旧: 大尺度明暗色斑 + 竖向水渍凹凸"""
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    base = tuple(bsdf.inputs["Base Color"].default_value)[:3]
    pos = nt.nodes.new("ShaderNodeNewGeometry")
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 0.9; nz.inputs["Detail"].default_value = 6
    nt.links.new(pos.outputs["Position"], nz.inputs["Vector"])
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = 'EASE'
    ramp.color_ramp.elements[1].position = 0.55
    ramp.color_ramp.elements[0].color = (base[0]*0.55, base[1]*0.55, base[2]*0.55, 1)
    ramp.color_ramp.elements[1].color = tuple(min(1.0, c*1.12) for c in base) + (1,)
    nt.links.new(nz.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0, 1.0, 14.0)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    nz2 = nt.nodes.new("ShaderNodeTexNoise")
    nz2.inputs["Scale"].default_value = 6.0; nz2.inputs["Detail"].default_value = 4
    nt.links.new(mp.outputs["Vector"], nz2.inputs["Vector"])
    bp = nt.nodes.new("ShaderNodeBump")
    bp.inputs["Strength"].default_value = 0.05 * strength
    nt.links.new(nz2.outputs["Fac"], bp.inputs["Height"])
    nt.links.new(bp.outputs["Normal"], bsdf.inputs["Normal"])

weather(M_CONC); weather(M_CONC_D); weather(M_PIER); weather(M_HOIST, 0.4)

# 地形着色(渲染用;FBX 导出为素模)
M_TERRAIN = mat("SM_Terrain", (0.30, 0.33, 0.24), rough=0.95)
tn = M_TERRAIN.node_tree
sep = tn.nodes.new("ShaderNodeSeparateXYZ")
cr1 = tn.nodes.new("ShaderNodeValToRGB")
cr2 = tn.nodes.new("ShaderNodeValToRGB")
cr1.color_ramp.elements[0].color = (0.22, 0.26, 0.18, 1)   # 谷底植被
cr1.color_ramp.elements[1].color = (0.34, 0.30, 0.20, 1)   # 坡地
cr2.color_ramp.elements[0].color = (0.34, 0.30, 0.20, 1)
cr2.color_ramp.elements[1].color = (0.52, 0.52, 0.54, 1)   # 高处基岩
cr1.color_ramp.elements[1].position = 0.55
cr2.color_ramp.elements[0].position = 0.55
mix = tn.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"
tn.links.new(sep.outputs["Z"], cr1.inputs["Fac"])
tn.links.new(sep.outputs["Z"], cr2.inputs["Fac"])
tn.links.new(cr1.outputs["Color"], mix.inputs["A"])
tn.links.new(cr2.outputs["Color"], mix.inputs["B"])
tn.links.new(mix.outputs["Result"], tn.nodes["Principled BSDF"].inputs["Base Color"])

# ---------- 通用网格工具 ----------
def mesh_from(name, verts, faces, mats):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in verts]
    for f in faces:
        bm.faces.new([bv[i] for i in f])
    bm.normal_update()
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    for i, m in enumerate(mats):
        ob.data.materials.append(m)
    return ob

def box(name, cx, cy, cz, sx, sy, sz, m):
    x0, x1 = cx - sx/2, cx + sx/2
    y0, y1 = cy - sy/2, cy + sy/2
    z0, z1 = cz - sz/2, cz + sz/2
    v = [(x0,y0,z0),(x1,y0,z0),(x1,y1,z0),(x0,y1,z0),(x0,y0,z1),(x1,y0,z1),(x1,y1,z1),(x0,y1,z1)]
    f = [(0,1,2,3),(4,6,5,4),(5,6,7,4),(0,4,7,3),(1,2,6,5),(2,3,7,6)]
    f = [(0,1,2,3),(7,6,5,4),(0,4,5,1),(1,5,6,2),(2,6,7,3),(3,7,4,0)]
    ob = mesh_from(name, v, f, [m]); return ob

def extrude_profile(name, pts, x0, x1, m):
    """pts: [(y,z), ...] 逆时针(从上游底部起); 沿 X 挤出"""
    v, f = [], []
    n = len(pts)
    for xi, xx in ((0, x0), (1, x1)):
        for (yy, zz) in pts:
            v.append((xx, yy, zz))
    for i in range(n):
        j = (i + 1) % n
        f.append((i, j, n + j, n + i))
    return mesh_from(name, v, f, [m])

# ---------- 1. 非溢流坝段(阶梯下游面) ----------
def dam_profile():
    """挡水坝段横剖面 (y,z), 坝高85m, 底宽64m"""
    up_top, up_batt, up_base = -25.0, -25.0, -31.0   # 上游面: 上部竖直, 下部折坡
    crest_w, ds_base = 13.0, 38.0
    H = CREST - BASE_EL
    steps, rise = 30, H / 30.0
    tread = (ds_base - (up_top + crest_w)) / steps   # 剖面斜率≈0.53
    pts = [(up_base, BASE_EL)]
    pts += [(up_base + (up_top - up_base) * (1 - (z - BASE_EL) / 45.0), z)
            for z in [x * 5 for x in range(1, 9)]]    # 105..140 上游折坡(近似)
    pts += [(up_top, 150.0)]                          # 竖直段
    pts += [(up_top, CREST), (up_top + crest_w, CREST)]
    for i in range(steps):                            # 下游阶梯
        z = CREST - i * rise
        y = up_top + crest_w + i * tread
        pts += [(y, z - rise)]
    pts[-1] = (ds_base, BASE_EL)
    return pts

prof = dam_profile()
extrude_profile("Dam_Left",  prof, -215, -70, M_CONC)
extrude_profile("Dam_Right", prof,   70, 215, M_CONC)

# ---------- 2. 溢流坝段(ogee 堰面 + 4 孔闸门 + 闸墩 + 启闭机房) ----------
def ogee_profile():
    """WES 低堰近似: 堰顶176 → 反弧挑流鼻坎"""
    pts = [(-26.0, BASE_EL)]
    pts += [(-26.0, 160.0)]
    pts += [(-21.0, WEIR_EL - 6.0)]                    # 上游面
    pts += [(-16.5, WEIR_EL + 1.2), (-12.0, WEIR_EL + 1.4), (-9.0, WEIR_EL)]  # 堰顶上游象限
    for i in range(1, 13):                             # 下游幂曲线 y=x^1.85
        x = 42.0 * i / 12.0
        dz = 50.0 * (x / 42.0) ** 1.85
        pts.append((-9.0 + x, WEIR_EL - dz))
    pts += [(33.0, 126.0 - 14.0)]                      # 反弧段(挑流鼻坎, 坎顶~112)
    pts += [(37.0, 118.0), (37.0, BASE_EL)]
    return pts

extrude_profile("Dam_Spillway", ogee_profile(), -70, 70, M_CONC)

N_BAY, BAY_W, PIER_W = 4, 26.0, 6.0
total_w = N_BAY * BAY_W + (N_BAY + 1) * PIER_W         # 140m, 与坝段对齐
x = -total_w / 2 + PIER_W
bay_centers = []
for i in range(N_BAY):
    bay_centers.append(x + BAY_W / 2)
    x += BAY_W + PIER_W
pier_x = [-total_w/2 + PIER_W/2] + [c + BAY_W/2 + PIER_W/2 for c in bay_centers]

for i, px in enumerate(pier_x):                        # 闸墩(上游圆头略去,v1 方头)
    box("Pier_%d" % i, px, -19, (WEIR_EL + 190) / 2, PIER_W, 46, 190 - WEIR_EL, M_PIER)
    box("Pier_Cap_%d" % i, px, -19, 191.5, PIER_W + 0.8, 47, 3, M_CONC_D)

gate_open = [10.0, 4.0, 10.0, 10.0]                    # 2 号孔局部开启,出水流态
for i, c in enumerate(bay_centers):
    g_top = WEIR_EL + 14 - gate_open[i]
    gh = g_top - WEIR_EL
    box("Gate_%d" % i, c, -15.5, WEIR_EL + gh/2 + 0.3, BAY_W - 1.2, 1.6, gh, M_GATE)

box("HoistHouse", 0, -12, 199.0, total_w - 8, 22, 18, M_HOIST)      # 启闭机房
box("HoistGlass", 0, -1.0, 199.0, total_w - 10, 1.2, 10, M_GLASS)
box("HoistRoof",  0, -12, 209.0, total_w - 4, 24, 1.6, M_CONC_D)

# ---------- 3. 坝顶公路 + 护栏 ----------
box("CrestRoad_L", -142.5, -25.5, 190.15, 145, 15.5, 0.5, M_CONC_D)
box("CrestRoad_R",  142.5, -25.5, 190.15, 145, 15.5, 0.5, M_CONC_D)
for side in (-1, 1):
    y = -18.5 if side < 0 else -32.5
    for xx in range(-210, 211, 8):
        box("RailPost", xx, y, 190.9, 0.28, 0.28, 1.5, M_RAIL)
    box("RailTop", 0, y, 191.7, 422, 0.18, 0.18, M_RAIL)

# ---------- 4. 消力池 + 海漫 ----------
box("StillingBasin", 0, 78, 108.5, 90, 74, 7, M_CONC_D)
box("EndSill", 0, 114, 112.5, 90, 3, 5, M_CONC)

# ---------- 5. 山谷地形 ----------
W_T, D_T, RES = 1600.0, 1800.0, 4.0
nx, nz = int(W_T/RES)+1, int(D_T/RES)+1

def fbm(x, z):
    return (math.sin(x*0.013+z*0.007)*3 + math.sin(x*0.031-z*0.017)*2
            + math.sin(x*0.071+z*0.053)*1.2 + math.sin(x*0.11-z*0.09)*0.7)

def valley(y):
    """半宽 hw / 谷底 fl / 平底半宽 fw。坝轴附近收窄成峡谷(坝端 x=±215 处
    地形需 >190m 保证坝肩埋入山体), 向上下游展宽"""
    ay = abs(y)
    if ay < 150:
        hw = 258 + 90*(ay/150)**1.5
    elif y < 0:
        hw = 348 + 170*min(1.0, (ay-150)/550)
    else:
        hw = 348 + 0.20*(ay-150)
    if y < 0:
        t = min(1.0, -y / 700.0)
        return hw, 96 + 60*(t**1.7), 150 + 200*t
    return hw, 94 - y*0.004, max(80.0, 150 - 0.12*y)

def terrain_z(x, y):
    hw, fl, fw = valley(y)
    ax = abs(x)
    if ax < fw: z = fl
    else:
        t = (ax - fw) / (hw - fw)
        if t <= 1.0:
            z = fl + (t**1.6) * 50 + t*t*210
        else:
            z = fl + 260 + min(t - 1.0, 1.0) * 40    # 山脊外平缓延伸,避免二次项爆炸
    z += fbm(x, y) * (0.15 + 0.85*min(1.0, max(0.0, (ax-fw)/(hw-fw))))
    if y > 130:                                        # 下游河道深槽
        hw2, fl2, fw2 = valley(y)
        if ax < fw2*0.5: z = min(z, fl2 + 1)
    return z

verts, faces = [], []
for iz in range(nz):
    for ix in range(nx):
        xx = -W_T/2 + ix*RES
        yy = -D_T/2 + iz*RES + 200                      # 场景沿 +Y 略偏移
        verts.append((xx, yy, terrain_z(xx, yy)))
for iz in range(nz-1):
    for ix in range(nx-1):
        i = iz*nx + ix
        faces.append((i, i+1, i+nx+1, i+nx))
terrain = mesh_from("Terrain", verts, faces, [M_TERRAIN])
terrain.name = "Terrain"; terrain.data.name = "Terrain"

# ---------- 5.5 植被(按高程/坡度自动布点) ----------
trunk_mat = mat("SM_Tree_Trunk", (0.16, 0.11, 0.07), rough=0.9)
fol_mat = mat("SM_Tree_Foliage", (0.06, 0.14, 0.06), rough=0.9)
fnt = fol_mat.node_tree
gpos = fnt.nodes.new("ShaderNodeNewGeometry")
fn = fnt.nodes.new("ShaderNodeTexNoise")
fn.inputs["Scale"].default_value = 0.05; fn.inputs["Detail"].default_value = 3
framp = fnt.nodes.new("ShaderNodeValToRGB")
framp.color_ramp.elements[0].color = (0.03, 0.09, 0.03, 1)
framp.color_ramp.elements[1].color = (0.09, 0.24, 0.07, 1)
framp.color_ramp.elements[1].position = 0.7
fnt.links.new(gpos.outputs["Position"], fn.inputs["Vector"])
fnt.links.new(fn.outputs["Fac"], framp.inputs["Fac"])
fnt.links.new(framp.outputs["Color"], fnt.nodes["Principled BSDF"].inputs["Base Color"])

def make_tree(k=1.0):
    bpy.ops.mesh.primitive_cylinder_add(radius=0.45*k, depth=7*k, location=(0, 0, 3.5*k))
    trunk = bpy.context.active_object
    trunk.data.materials.append(trunk_mat)
    parts = [trunk]
    for r, h, z0 in ((5.2, 7, 4), (4.0, 5.5, 7.5), (2.7, 4.5, 11)):
        bpy.ops.mesh.primitive_cone_add(radius1=r*k, radius2=0.15*k, depth=h*k, vertices=14, location=(0, 0, (z0 + h/2)*k))
        c = bpy.context.active_object
        c.data.materials.append(fol_mat)
        parts.append(c)
    bpy.ops.object.select_all(action='DESELECT')
    for o in parts: o.select_set(True)
    bpy.context.view_layer.objects.active = trunk
    bpy.ops.object.join()
    return bpy.context.active_object

# 4 个母本变体收进专用集合并从视图中排除; 2200 棵树用几何节点实例化(共享几何,省 VRAM)
variants = [make_tree(k) for k in (1.5, 1.9, 1.3, 1.7)]
for i, v in enumerate(variants):
    v.name = "TreeVariant%d" % i
tc = bpy.data.collections.new("TreeCollection")
bpy.context.scene.collection.children.link(tc)
for v in variants:
    for c in v.users_collection:
        c.objects.unlink(v)
    tc.objects.link(v)
bpy.context.view_layer.layer_collection.children["TreeCollection"].exclude = True

pts = []
placed = tries = 0
while placed < 2200 and tries < 45000:
    tries += 1
    x = random.uniform(-720, 720)
    y = random.uniform(-680, -100) if random.random() < 0.65 else random.uniform(100, 1080)
    z = terrain_z(x, y)
    slope = max(abs(terrain_z(x+7, y) - terrain_z(x-7, y)),
                abs(terrain_z(x, y+7) - terrain_z(x, y-7))) / 14.0
    if abs(y) < 50 and abs(x) < 280 and z < 215:
        continue                                # 只清挡坝体的低处
    ok = (186 < z < 350 and slope < 2.2 and random.random() < 0.85) \
      or (y > 150 and 96.5 < z < 112 and abs(x) < 130 and slope < 0.4 and random.random() < 0.5)
    if not ok: continue
    pts.append((x, y, z - 0.6))
    placed += 1

forest_me = bpy.data.meshes.new("ForestPoints")
forest_me.from_pydata(pts, [], [])
forest = bpy.data.objects.new("ForestPoints", forest_me)
bpy.context.collection.objects.link(forest)

ng = bpy.data.node_groups.new("ForestGN", 'GeometryNodeTree')
ng.interface.new_socket("Geometry", in_out='INPUT', socket_type='NodeSocketGeometry')
ng.interface.new_socket("Geometry", in_out='OUTPUT', socket_type='NodeSocketGeometry')
nn = ng.nodes
n_in = nn.new("NodeGroupInput")
n_out = nn.new("NodeGroupOutput")
ci = nn.new("GeometryNodeCollectionInfo")
ci.inputs["Collection"].default_value = tc
ci.inputs["Separate Children"].default_value = True
ci.transform_space = 'RELATIVE'
inst = nn.new("GeometryNodeInstanceOnPoints")
inst.inputs["Pick Instance"].default_value = True
rot = nn.new("FunctionNodeRandomValue"); rot.data_type = 'FLOAT_VECTOR'
rot.inputs["Min"].default_value = (0, 0, 0)
rot.inputs["Max"].default_value = (0, 0, 6.2832)
sc = nn.new("FunctionNodeRandomValue"); sc.data_type = 'FLOAT'
sc.inputs["Min"].default_value = 0.75
sc.inputs["Max"].default_value = 1.5
comb = nn.new("ShaderNodeCombineXYZ")
idn = nn.new("GeometryNodeInputID")
lk = ng.links.new
lk(n_in.outputs["Geometry"], inst.inputs["Points"])
lk(ci.outputs["Instances"], inst.inputs["Instance"])
lk(idn.outputs["ID"], rot.inputs["ID"])
lk(idn.outputs["ID"], sc.inputs["ID"])
lk(rot.outputs["Value"], inst.inputs["Rotation"])
lk(sc.outputs["Value"], comb.inputs["X"])
lk(sc.outputs["Value"], comb.inputs["Y"])
lk(sc.outputs["Value"], comb.inputs["Z"])
lk(comb.outputs["Vector"], inst.inputs["Scale"])
lk(inst.outputs["Instances"], n_out.inputs["Geometry"])
forest.modifiers.new("Forest", 'NODES').node_group = ng
print("trees placed:", placed)

# ---------- 6. 水(库面 + 下游河道) ----------
def plane(name, cx, cy, cz, sx, sy, m):
    v = [(cx-sx/2,cy-sy/2,cz),(cx+sx/2,cy-sy/2,cz),(cx+sx/2,cy+sy/2,cz),(cx-sx/2,cy+sy/2,cz)]
    return mesh_from(name, v, [(0,2,1),(0,3,2)], [m])   # 两个朝上的三角面

plane("Water_Reservoir", 0, -365, NORMAL_LV, 1250, 660, M_WATER)    # 上游库面(岸线=与地形自然相交)
plane("Water_River",     0,  330,  95.5,  360,  430, M_WATER)       # 下游河道水面

# ---------- 渲染设置(OptiX GPU) ----------
scene.render.engine = 'CYCLES'
_cp = bpy.context.preferences.addons['cycles'].preferences
_cp.compute_device_type = 'OPTIX'
_cp.get_devices()
for _d in _cp.devices:
    _d.use = (_d.type == 'OPTIX')
scene.cycles.device = 'GPU'
scene.cycles.samples = 320
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8

sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", 'SUN'))
sun.data.energy = 1.9
sun.data.angle = 0.018
sun.rotation_euler = Euler((math.radians(52), 0.1, math.radians(135)))
bpy.context.collection.objects.link(sun)

world = bpy.data.worlds.new("World"); scene.world = world
world.use_nodes = True
sky = world.node_tree.nodes.new("ShaderNodeTexSky")
sky.sky_type = 'NISHITA'; sky.sun_elevation = math.radians(46); sky.sun_rotation = math.radians(135)
world.node_tree.links.new(sky.outputs["Color"], world.node_tree.nodes["Background"].inputs["Color"])
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.38
scene.view_settings.exposure = -0.55

cam_data = bpy.data.cameras.new("Cam"); cam_data.lens = 55
cam = bpy.data.objects.new("Cam", cam_data)
bpy.context.collection.objects.link(cam); scene.camera = cam

def look_at(target):
    d = Vector(target) - cam.location
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()

import os
os.makedirs(OUT_DIR + "/renders", exist_ok=True)
os.makedirs(OUT_DIR + "/models", exist_ok=True)
os.makedirs(OUT_DIR + "/scenes", exist_ok=True)

scene.render.resolution_x = 1920; scene.render.resolution_y = 1080
shots = [
    ("hero_upstream",   Vector((-430, -600, 430)), Vector((0, 0, 140)), 35),
    ("hero_downstream", Vector((320, 560, 330)), Vector((0, 20, 140)), 40),
    ("crest_gates",     Vector((0, -240, 235)), Vector((0, -10, 185)), 45),
]
for name, loc, tgt, lens in shots:
    cam.location = loc; cam_data.lens = lens; look_at(tgt)
    scene.render.filepath = "%s/renders/%s.png" % (OUT_DIR, name)
    bpy.ops.render.render(write_still=True)

# ---------- 8. 导出 ----------
for ob in bpy.data.objects:
    ob.select_set(ob.type == 'MESH' and not ob.name.startswith(('ForestPoints', 'TreeVariant')))
bpy.ops.export_scene.fbx(
    filepath="%s/models/reservoir_scene_v1.fbx" % OUT_DIR,
    use_selection=True, apply_scale_options='FBX_SCALE_ALL',
    object_types={'MESH'}, axis_forward='Y', axis_up='Z')
bpy.ops.wm.save_as_mainfile(filepath="%s/scenes/reservoir_v01.blend" % OUT_DIR)
print("DONE v1")
