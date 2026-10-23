import bpy, bmesh, math, json, random
from pathlib import Path
from mathutils import Vector, noise

ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
OUT=ROOT/'models'; OUT.mkdir(exist_ok=True)
random.seed(18)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.system='METRIC'
materials={}
objects={}
def material(name):
    if name not in materials:
        m=bpy.data.materials.new(name);m.diffuse_color=(.4,.4,.4,1);materials[name]=m
    return materials[name]
def mesh(name,verts,faces,group):
    me=bpy.data.meshes.new(name);me.from_pydata(verts,[],faces);me.update()
    ob=bpy.data.objects.new(name,me);bpy.context.collection.objects.link(ob)
    ob.data.materials.append(material(group));objects.setdefault(group,[]).append(ob)
    return ob
def box(name,loc,size,group,bevel=0):
    bpy.ops.mesh.primitive_cube_add(size=1,location=loc);o=bpy.context.object;o.name=name;o.dimensions=size
    bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
    o.data.materials.append(material(group));objects.setdefault(group,[]).append(o)
    if bevel:
        m=o.modifiers.new('EdgeRadius','BEVEL');m.width=bevel;m.segments=2
        bpy.context.view_layer.objects.active=o;bpy.ops.object.modifier_apply(modifier=m.name)
    return o
def beam(name,a,b,r,group,vertices=8):
    d=Vector(b)-Vector(a);mid=(Vector(a)+Vector(b))/2
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices,radius=r,depth=d.length,location=mid)
    o=bpy.context.object;o.name=name;o.rotation_euler=d.to_track_quat('Z','Y').to_euler()
    o.data.materials.append(material(group));objects.setdefault(group,[]).append(o);return o
def extrude(name,profile,x0,x1,group):
    n=len(profile);verts=[(x,y,z) for x in (x0,x1) for y,z in profile]
    faces=[tuple(reversed(range(n))),tuple(range(n,2*n))]
    faces += [(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    o=mesh(name,verts,faces,group)
    bm=bmesh.new();bm.from_mesh(o.data);bmesh.ops.recalc_face_normals(bm,faces=bm.faces);bm.to_mesh(o.data);bm.free()
    return o

def terrain(x,y):
    # A confined gorge at the dam opens into a broad upstream basin.
    basin=1-math.exp(-(y/240)**2)
    floor= -1.0 if y>=0 else 8+max(0,(-y-850)/800)**2*45
    fw=32+basin*(100 if y<0 else 23)
    a=max(0,abs(x+18*math.sin(y*.004)*basin)-fw)
    shoulder=65*(1-math.exp(-(a/65)**1.8))
    regional=35*(1-math.exp(-(a/280)**2))
    mountain=75*max(0,noise.fractal(Vector((x*.0013+9,y*.0013-4,.6)),1.0,2.0,4))
    detail=noise.fractal(Vector((x*.012,y*.012,2.7)),1.0,2.0,4)*5
    mask=min(1,a/110)
    return floor+shoulder+regional+mountain*mask+detail*mask

N=401;extent=2400;verts=[];faces=[]
for j in range(N):
    y=-extent+j*extent*2/(N-1)
    for i in range(N):
        x=-extent+i*extent*2/(N-1);verts.append((x,y,terrain(x,y)))
for j in range(N-1):
    for i in range(N-1):
        k=j*N+i;faces.append((k,k+1,k+N+1,k+N))
t=mesh('WatershedTerrain',verts,faces,'Terrain')
for p in t.data.polygons:p.use_smooth=True

# Closed gravity sections with transverse construction joints.
prof=[(-13,-4),(-10,40),(-2,40),(28,0),(28,-4)]
for side in [-1,1]:
    for i in range(7):
        x0=27+i*10;x1=x0+9.94
        if side<0:x0,x1=-x1,-x0
        extrude('DamBlock',prof,x0,x1,'Concrete')
        box('CrestWalk',((x0+x1)/2,-6,40.25),(x1-x0,8.6,.5),'Concrete',.08)
        box('Asphalt',((x0+x1)/2,-6,40.55),(x1-x0,5.3,.1),'Road')
        for y in [-10.2,-1.8]:
            box('CrestKerb',((x0+x1)/2,y,40.7),(x1-x0,.4,.5),'Concrete',.04)
    for x in range(30,98,2):
        for y in [-10.2,-1.8]:
            beam('RailPost',(side*x,y,40.8),(side*x,y,41.85),.035,'Rail')
    for y in [-10.2,-1.8]:
        for z in [41.3,41.85]:beam('Rail',(side*28,y,z),(side*97,y,z),.035,'Rail')
    for x in range(30,96,5):box('RoadStripe',(side*x,-6,40.62),(2.6,.12,.03),'Marking')

# Ogee spillway, three bays with rounded piers and curved gates.
curve=[(-14,-4),(-14,29.5),(-11,30.2),(-7,30.4),(-4,30)]
for k in range(1,31):
    u=k/30;curve.append((-4+38*u,30-29*u**1.65))
curve += [(46,1),(49,2),(49,-4)]
extrude('Spillway',curve,-27,27,'Concrete')
for x in [-25.5,-8.5,8.5,25.5]:
    box('Pier',(x,-5,34.7),(3,22,11),'Concrete',.65)
    box('PierCap',(x,-5,40.6),(3.7,23,1),'Concrete',.15)
for i,x in enumerate([-17,0,17]):
    # Fixed-size gate leaf, raised as a unit, never shrunk to imitate opening.
    opening=[.6,2.4,.6][i]
    vs=[];fs=[]
    for j in range(13):
        u=j/12;z=30+opening+9*u;y=-8-1.3*math.sin(u*math.pi)
        vs.extend([(x-6.8,y,z),(x+6.8,y,z)])
    for j in range(12):fs.append((2*j,2*j+1,2*j+3,2*j+2))
    gate=mesh('RadialGate',vs,fs,'Gate')
    sol=gate.modifiers.new('GateThickness','SOLIDIFY');sol.thickness=.15
    bpy.context.view_layer.objects.active=gate;bpy.ops.object.modifier_apply(modifier=sol.name)
    for z in [31,34,37]:
        beam('GateRib',(x-6.8,-8.6,z+opening),(x+6.8,-8.6,z+opening),.16,'Gate')
    for dx in [-5,5]:
        beam('RadialArm',(x+dx,-8,33+opening),(x+dx,4,35),.17,'Gate')
        beam('RadialArm',(x+dx,-8,38+opening),(x+dx,4,35),.17,'Gate')
        beam('LiftCable',(x+dx,-8.4,38+opening),(x+dx,-8.4,46),.035,'Rail')
    box('HoistDeck',(x,-5,44.2),(16,6,.65),'Concrete',.1)
    for dx in [-6.4,6.4]:box('HoistColumn',(x+dx,-5,42.3),(.6,.7,3.4),'Rail')
    box('HoistMotor',(x,-5,45.1),(3,1.7,1.2),'Gate',.18)
    beam('MotorDrum',(x-2,-5,45.2),(x+2,-5,45.2),.6,'Rail',16)

# A glazed operations house offset from spillway, service details and shoreline route.
box('OpsFoundation',(65,-6,41.1),(18,11,1),'Concrete',.15)
box('OpsBuilding',(65,-6,44),(16,9,5.2),'Plaster',.1)
box('OpsRoof',(65,-6,46.9),(17.5,10.4,.5),'Rail',.12)
for x in [59,62,65,68,71]:
    for y in [-10.56,-1.44]:
        box('Window',(x,y,44.4),(2.1,.12,2.3),'Glass',.03)
box('Door',(57,-5,43.2),(.12,1.3,2.4),'Gate')
for x in [57,73]:
    beam('DrainPipe',(x,-10.7,41),(x,-10.7,46.7),.07,'Rail')
for x in [-70,-50,40,85]:
    beam('LampPole',(x,-1,41),(x,-1,45),.065,'Rail')
    beam('LampArm',(x,-1,45),(x,-2.2,45),.06,'Rail')
    box('Lamp',(x,-2.2,44.95),(.6,.3,.12),'Marking')

# Stilling basin seated on the valley bottom and sloping access roads.
box('BasinFloor',(0,61,-.5),(60,30,1),'Concrete')
for x in [-30,30]:box('TrainingWall',(x,50,2),(1.3,56,6),'Concrete',.12)
for x in [-21,-10,0,10,21]:box('BaffleBlock',(x,65,1.2),(3,3,2.4),'Concrete',.2)
box('EndSill',(0,76,1.1),(60,1.4,2.2),'Concrete',.12)

# Broad water polygon extends only into covered basin; terrain seals its perimeter.
mesh('ReservoirWater',[(-620,-1900,34.5),(620,-1900,34.5),(620,-7,34.5),(-620,-7,34.5)],[(0,1,2,3)],'Water')
mesh('BasinWater',[(-29,34,1.45),(29,34,1.45),(29,80,1.45),(-29,80,1.45)],[(0,1,2,3)],'Flow')
# Downstream ribbon follows the river with sloping banks.
rv=[];rf=[]
for j in range(301):
    y=78+j*5;cx=18*math.sin(y*.004);width=20+5*math.sin(y*.01)
    rv.extend([(cx-width,y,.4),(cx+width,y,.4)])
    if j:rf.append((2*j-2,2*j-1,2*j+1,2*j))
mesh('Tailwater',rv,rf,'Water')
# Flow sheets on the three bays use the actual spillway profile.
for x in [-17,0,17]:
    vs=[];fs=[]
    for j in range(51):
        u=j/50;y=-4+38*u;z=30-29*u**1.65+.13
        vs.extend([(x-6.4,y,z),(x+6.4,y,z)])
        if j:fs.append((2*j-2,2*j-1,2*j+1,2*j))
    n=len(vs);vs.extend([(x-6.4,49,1.13),(x+6.4,49,1.13)])
    fs.append((n-2,n-1,n+1,n))
    mesh('SpillFlow',vs,fs,'Flow')
for _ in range(120):
    x=random.uniform(-26,26);y=random.uniform(35,74)
    box('Whitewater',(x,y,1.5+random.uniform(-.2,.2)),(random.uniform(.5,2),random.uniform(1,5),.05),'Foam')

# Shore grass cards are independently exported, never omitted from the asset path.
vs=[];fs=[]
for _ in range(14000):
    x=random.uniform(-330,330);y=random.uniform(-1100,900);z=terrain(x,y)
    if y<0 and z<35.5:continue
    if y>=0 and abs(x)<42:continue
    if abs(y)<65 and abs(x)<115:continue
    if z>105:continue
    for angle in [random.random()*math.pi,random.random()*math.pi]:
        h=random.uniform(.35,.85);w=h*.12;dx=math.cos(angle)*w;dy=math.sin(angle)*w;n=len(vs)
        vs.extend([(x-dx,y-dy,z),(x+dx,y+dy,z),(x+dx*.2,y+dy*.2,z+h)])
        fs.append((n,n+1,n+2))
mesh('MeadowTufts',vs,fs,'Grass')
# Persist exported-grid heights for exact barycentric placement in UE.
grid_heights=[terrain(-extent+i*12,-extent+j*12) for j in range(N) for i in range(N)]
(ROOT/'terrain-grid.json').write_text(json.dumps({'n':N,'extent':extent,'step':12,'heights':grid_heights}))

# Export by semantic groups; UE can assign materials and manage water independently.
records=[]
for group,obs in objects.items():
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs:o.select_set(True)
    # Recalculate closed-solid normals; terrain and water authored explicitly upward.
    if group not in ['Terrain','Water','Flow','Grass']:
        for o in obs:
            bm=bmesh.new();bm.from_mesh(o.data);bmesh.ops.recalc_face_normals(bm,faces=bm.faces);bm.to_mesh(o.data);bm.free()
    bpy.context.view_layer.objects.active=obs[0]
    bpy.ops.object.join();ob=bpy.context.object;ob.name=group
    if group in ['Concrete','Gate','Rail','Plaster']:
        bm=bmesh.new();bm.from_mesh(ob.data)
        assert all(e.is_manifold for e in bm.edges),f'Open solid in {group}'
        bm.free()
    if group in ['Terrain','Water']:
        assert all(p.normal.z>.01 for p in ob.data.polygons),f'Downward surface {group}'
    f=OUT/(group+'.fbx')
    bpy.ops.export_scene.fbx(filepath=str(f),use_selection=True,object_types={'MESH'},axis_forward='Y',axis_up='Z',apply_scale_options='FBX_SCALE_ALL',add_leaf_bones=False)
    records.append({'group':group,'file':str(f),'vertices':len(ob.data.vertices),'polygons':len(ob.data.polygons)})

bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'pilot-assets.blend'))
manifest={'fictional':True,'units':'meters','dam_crest_m':40,'water_m':34.5,'groups':records,'camera':{'overview_blender':[175,260,135],'target_blender':[0,0,25]},'terrain_bounds_m':[-2400,2400,-2400,2400],'surface_samples':[[x,y,terrain(x,y)] for x in range(-400,401,15) for y in range(-1200,901,15)]}
(ROOT/'scene-manifest.json').write_text(json.dumps(manifest,indent=2))
print('PILOT_ASSETS_OK',json.dumps([(r['group'],r['polygons']) for r in records]),flush=True)
