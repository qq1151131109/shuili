import unreal as u
import json,math,random
from pathlib import Path
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
BASE='/Game/VisualPilot'
AT=u.AssetToolsHelpers.get_asset_tools();ML=u.MaterialEditingLibrary;EA=u.EditorAssetLibrary
random.seed(18)
grid=json.loads((ROOT/'terrain-grid.json').read_text())
def ground_z(x,y):
    step=grid['step'];n=grid['n'];extent=grid['extent'];h=grid['heights']
    gx=(x+extent)/step;gy=(y+extent)/step;i=min(n-2,max(0,int(gx)));j=min(n-2,max(0,int(gy)))
    fx=gx-i;fy=gy-j;a=h[j*n+i];b=h[j*n+i+1];c=h[(j+1)*n+i];d=h[(j+1)*n+i+1]
    return a+(b-a)*fx+(d-b)*fy if fy<=fx else a+(d-c)*fx+(c-a)*fy

def log(s):u.log_warning('PILOT '+s)
def setp(o,k,v):o.set_editor_property(k,v)
def import_asset(file,path,name=None,mesh=False):
    t=u.AssetImportTask();t.filename=str(file);t.destination_path=path;t.automated=True;t.save=True;t.replace_existing=True
    if name:t.destination_name=name
    if mesh:
        opts=u.FbxImportUI();opts.import_mesh=True;opts.import_materials=False;opts.import_textures=False;opts.import_as_skeletal=False
        opts.static_mesh_import_data.combine_meshes=True;opts.static_mesh_import_data.generate_lightmap_u_vs=False
        opts.static_mesh_import_data.auto_generate_collision=False;t.options=opts
    AT.import_asset_tasks([t])
    paths=t.imported_object_paths
    result=[EA.load_asset(p) for p in paths]
    if mesh:
        return next((a for a in result if isinstance(a,u.StaticMesh)),None)
    return next((a for a in result if isinstance(a,u.Texture)),None)

def texture(file,name,normal=False,data=False):
    t=import_asset(file,BASE+'/Textures',name)
    assert t, str(file)
    setp(t,'srgb',not(normal or data))
    if normal:setp(t,'compression_settings',u.TextureCompressionSettings.TC_NORMALMAP)
    elif data:setp(t,'compression_settings',u.TextureCompressionSettings.TC_MASKS)
    t.post_edit_change() if hasattr(t,'post_edit_change') else None
    EA.save_loaded_asset(t);return t

def expr(m,cls,**kw):
    e=ML.create_material_expression(m,getattr(u,cls),0,0)
    for k,v in kw.items():setp(e,k,v)
    return e

def custom(m,code,inputs,out=u.CustomMaterialOutputType.CMOT_FLOAT3):
    e=expr(m,'MaterialExpressionCustom',code=code,output_type=out)
    ci=[]
    for name,(node,pin) in inputs.items():
        c=u.CustomInput();c.set_editor_property('input_name',name);ci.append(c)
    setp(e,'inputs',ci)
    for name,(node,pin) in inputs.items():assert ML.connect_material_expressions(node,pin,e,name),name
    return e

def prop(m,node,p,output=''):
    assert ML.connect_material_property(node,output,getattr(u.MaterialProperty,'MP_'+p)),p

def const(m,value):
    return expr(m,'MaterialExpressionConstant',r=value)
def color(m,c):return expr(m,'MaterialExpressionConstant3Vector',constant=u.LinearColor(*c,1))
def texobj(m,t):return expr(m,'MaterialExpressionTextureObject',texture=t)
def newmat(name,two=False):
    path=BASE+'/Materials/'+name
    m=EA.load_asset(path)
    if m:ML.delete_all_material_expressions(m)
    else:m=AT.create_asset(name,BASE+'/Materials',u.Material,u.MaterialFactoryNew())
    setp(m,'two_sided',two);return m

def finish(m):ML.layout_material_expressions(m);ML.recompile_material(m);EA.save_loaded_asset(m);return m

textures={}
for asset in ['concrete_panels','rock_face','forest_ground_04']:
    for channel,key in [('diff','Diffuse'),('nor_dx','Normal'),('rough','Rough')]:
        file=next((ROOT/'polyhaven'/asset).glob('*_'+channel+'_2k.*'))
        textures[(asset,key)]=texture(file,asset+'_'+key,normal=key=='Normal',data=key=='Rough')

materials={}
for group,asset,scale,tint in [('Concrete','concrete_panels',450,(.8,.8,.76)),('Plaster','concrete_panels',500,(.9,.91,.88))]:
    m=newmat('M_'+group);p=expr(m,'MaterialExpressionWorldPosition');n=expr(m,'MaterialExpressionVertexNormalWS')
    inp={'P':(p,''),'N':(n,''),'T':(texobj(m,textures[(asset,'Diffuse')]),'')}
    code=f'''float3 w=pow(abs(N),4);w/=max(dot(w,1),0.0001);float s={scale};
    float3 c=Texture2DSample(T,TSampler,P.yz/s).rgb*w.x+Texture2DSample(T,TSampler,P.xz/s).rgb*w.y+Texture2DSample(T,TSampler,P.xy/s).rgb*w.z;
    float wet=1-0.16*saturate((3400-P.z)/600);return c*float3({tint[0]},{tint[1]},{tint[2]})*wet;'''
    prop(m,custom(m,code,inp),'BASE_COLOR');prop(m,const(m,.78),'ROUGHNESS')
    # Normal detail awaits a correctly reoriented triplanar basis; do not feed invalid tangents.
    materials[group]=finish(m)

m=newmat('M_Terrain');p=expr(m,'MaterialExpressionWorldPosition');n=expr(m,'MaterialExpressionVertexNormalWS')
inp={'P':(p,''),'N':(n,''),'G':(texobj(m,textures[('forest_ground_04','Diffuse')]),''),'R':(texobj(m,textures[('rock_face','Diffuse')]),'')}
code='''float3 w=pow(abs(N),4);w/=max(dot(w,1),0.0001);
float3 r=Texture2DSample(R,RSampler,P.yz/650).rgb*w.x+Texture2DSample(R,RSampler,P.xz/650).rgb*w.y+Texture2DSample(R,RSampler,P.xy/650).rgb*w.z;
float3 g=Texture2DSample(G,GSampler,P.xy/500).rgb;
float steep=smoothstep(0.65,0.88,abs(N.z));float macro=0.86+0.14*sin(P.x*.0007)*sin(P.y*.0009);
float3 grass=g*float3(.42,.65,.24);float shore=1-smoothstep(3520,3850,P.z);
return lerp(lerp(r*float3(.85,.82,.74),grass,steep),r*float3(.62,.55,.43),shore*.55)*macro;'''
prop(m,custom(m,code,inp),'BASE_COLOR');prop(m,const(m,.94),'ROUGHNESS');materials['Terrain']=finish(m)

for group,c,rough,metal in [('Road',(.065,.07,.075),.88,0),('Rail',(.16,.18,.19),.3,.85),('Gate',(.055,.22,.23),.38,.7),('Marking',(.82,.77,.56),.65,0),('Glass',(.08,.2,.26),.08,.75),('Grass',(.11,.21,.045),.9,0),('Foam',(.65,.8,.79),.7,0)]:
    m=newmat('M_'+group,two=group=='Grass');prop(m,color(m,c),'BASE_COLOR');prop(m,const(m,rough),'ROUGHNESS');prop(m,const(m,metal),'METALLIC');materials[group]=finish(m)

for group in ['Water','Flow']:
    m=newmat('M_'+group,two=True);p=expr(m,'MaterialExpressionWorldPosition');time=expr(m,'MaterialExpressionTime')
    code='''float2 uv=P.xy*.006; float a=sin(uv.x*.4+uv.y*.7+Time*.6);float b=sin(uv.x*1.7-uv.y*.9-Time*.8);
    return normalize(float3(a*.11+b*.035,b*.09-a*.025,1));'''
    prop(m,custom(m,code,{'P':(p,''),'Time':(time,'')}),'NORMAL')
    prop(m,color(m,(.018,.09,.075) if group=='Water' else (.17,.33,.3)),'BASE_COLOR')
    prop(m,const(m,.12 if group=='Water' else .24),'ROUGHNESS');prop(m,const(m,.3),'METALLIC');prop(m,const(m,.75),'SPECULAR');materials[group]=finish(m)

# Create only the isolated map. Re-runs clear this map, never the old one.
MAP=BASE+'/Maps/ReservoirPilot'
if EA.does_asset_exist(MAP):u.EditorLevelLibrary.load_level(MAP)
else:assert u.EditorLevelLibrary.new_level(MAP)
actors=u.get_editor_subsystem(u.EditorActorSubsystem)
for a in list(actors.get_all_level_actors()):actors.destroy_actor(a)
manifest=json.loads((ROOT/'scene-manifest.json').read_text())
for rec in manifest['groups']:
    mesh=import_asset(rec['file'],BASE+'/Meshes',rec['group'],mesh=True);assert mesh,rec['group']
    for i in range(len(mesh.static_materials)):mesh.set_material(i,materials[rec['group']])
    EA.save_loaded_asset(mesh)
    a=actors.spawn_actor_from_class(u.StaticMeshActor,u.Vector(0,0,0));a.static_mesh_component.set_static_mesh(mesh);a.set_actor_label(rec['group'])
    a.static_mesh_component.set_mobility(u.ComponentMobility.STATIC)
    log('MESH '+rec['group'])

# Textured scanned rock actors share the same mesh asset.
rock=import_asset(ROOT/'polyhaven/boulder_01/boulder_01_2k.fbx',BASE+'/Meshes','Rock',True)
assert rock
for i in range(len(rock.static_materials)):rock.set_material(i,materials['Terrain'])
for i in range(65):
    y=random.uniform(-650,500);x=random.choice([-1,1])*random.uniform(90,160)
    z=ground_z(x,y)
    a=actors.spawn_actor_from_class(u.StaticMeshActor,u.Vector(x*100,-y*100,(z-.5)*100))
    a.static_mesh_component.set_static_mesh(rock);a.set_actor_label('ShoreRock_'+str(i))
    a.set_actor_rotation(u.Rotator(yaw=random.uniform(0,360)),False);a.set_actor_scale3d(u.Vector(1.3,1.3,1.3))

# Real scanned fir materials, with alpha-cutout twig cards.
tree=import_asset(ROOT/'models/FirTree.fbx',BASE+'/Meshes','FirTree',True)
assert tree
ft=ROOT/'vegetation/fir_tree_01/textures'
tree_mats={}
for part in ['bark','twig']:
    td=texture(ft/f'fir_tree_01_{part}_diff_1k.png','Fir_'+part+'_D')
    tn=texture(ft/f'fir_tree_01_{part}_nor_gl_1k.png','Fir_'+part+'_N',normal=True)
    setp(tn,'flip_green_channel',True);EA.save_loaded_asset(tn)
    m=newmat('M_Fir_'+part,two=part=='twig')
    ts=expr(m,'MaterialExpressionTextureSample',texture=td);prop(m,ts,'BASE_COLOR','RGB')
    ns=expr(m,'MaterialExpressionTextureSample',texture=tn,sampler_type=u.MaterialSamplerType.SAMPLERTYPE_NORMAL);prop(m,ns,'NORMAL','RGB')
    prop(m,const(m,.85),'ROUGHNESS')
    if part=='twig':
        setp(m,'blend_mode',u.BlendMode.BLEND_MASKED)
        alpha=texture(ft/'fir_tree_01_twig_alpha_1k.png','Fir_Twig_A',data=True)
        mask=expr(m,'MaterialExpressionTextureSample',texture=alpha,sampler_type=u.MaterialSamplerType.SAMPLERTYPE_MASKS)
        prop(m,mask,'OPACITY_MASK','R');setp(m,'opacity_mask_clip_value',.35)
    tree_mats[part]=finish(m)
for i,slot in enumerate(tree.static_materials):
    tree.set_material(i,tree_mats['twig' if 'twig' in str(slot.material_slot_name) else 'bark'])
EA.save_loaded_asset(tree)
# Shared tree mesh with static actors; optimize into HISM after visual verification.
samples=manifest['surface_samples'];random.shuffle(samples)
placed=0
for x,y,_ in samples:
    z=ground_z(x,y)
    if abs(y)<90 and abs(x)<125:continue
    if y<0 and z<37:continue
    if y>=0 and abs(x)<55:continue
    if z>120:continue
    if random.random()>.24:continue
    scale=random.uniform(.65,1.4)
    ta=actors.spawn_actor_from_class(u.StaticMeshActor,u.Vector(x*100,-y*100,z*100))
    ta.static_mesh_component.set_static_mesh(tree);ta.set_actor_label('Fir_'+str(placed))
    ta.set_actor_rotation(u.Rotator(yaw=random.uniform(0,360)),False);ta.set_actor_scale3d(u.Vector(scale,scale,scale))
    placed+=1
    if placed>=700:break
log('TREES '+str(placed))

# Lighting uses a bounded exposure range consistent with physical daylight.
sun=actors.spawn_actor_from_class(u.DirectionalLight,u.Vector(0,0,10000));lc=sun.get_component_by_class(u.DirectionalLightComponent);lc.set_mobility(u.ComponentMobility.MOVABLE)
sun.set_actor_rotation(u.Rotator(pitch=-43,yaw=-135,roll=0),False);lc.set_intensity(80000);setp(lc,'atmosphere_sun_light',True)
actors.spawn_actor_from_class(u.SkyAtmosphere,u.Vector(0,0,0))
sky=actors.spawn_actor_from_class(u.SkyLight,u.Vector(0,0,0));sc=sky.get_component_by_class(u.SkyLightComponent);sc.set_mobility(u.ComponentMobility.MOVABLE);sc.set_intensity(1);setp(sc,'real_time_capture',True)
pp=actors.spawn_actor_from_class(u.PostProcessVolume,u.Vector(0,0,0));setp(pp,'unbound',True)
s=u.PostProcessSettings()
for name,val in [('override_auto_exposure_method',True),('auto_exposure_method',u.AutoExposureMethod.AEM_MANUAL),('override_auto_exposure_bias',True),('auto_exposure_bias',0.),('override_auto_exposure_apply_physical_camera_exposure',True),('auto_exposure_apply_physical_camera_exposure',True),('override_camera_iso',True),('camera_iso',100.),('override_camera_shutter_speed',True),('camera_shutter_speed',125.),('override_depth_of_field_fstop',True),('depth_of_field_fstop',8.),('override_motion_blur_amount',True),('motion_blur_amount',0.),('override_ambient_occlusion_intensity',True),('ambient_occlusion_intensity',.8)]:
    setp(s,name,val)
setp(pp,'settings',s)
for name,loc,tgt in [('Overview',(17500,-26000,13500),(0,0,2500)),('Close',(6500,-9500,6500),(0,500,3300))]:
    cam=actors.spawn_actor_from_class(u.CameraActor,u.Vector(*loc));cam.set_actor_label('PilotCamera_'+name)
    rot=u.MathLibrary.find_look_at_rotation(u.Vector(*loc),u.Vector(*tgt));cam.set_actor_rotation(rot,False);cam.camera_component.set_field_of_view(55)
ps=actors.spawn_actor_from_class(u.PlayerStart,u.Vector(0,0,2500));ps.set_actor_label('PilotStart')
EA.save_directory(BASE);assert u.EditorLevelLibrary.save_current_level()
(ROOT/'ue-build-result.json').write_text(json.dumps({'map':MAP,'groups':len(manifest['groups']),'status':'assembled'},indent=2))
log('BUILD_OK')
