import unreal as u
from pathlib import Path
import time,json
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot')
OUT=ROOT/'renders';OUT.mkdir(exist_ok=True)
u.EditorLevelLibrary.load_level('/Game/VisualPilot/Maps/ReservoirPilot')
actors=u.get_editor_subsystem(u.EditorActorSubsystem)
cameras={a.get_actor_label().replace('PilotCamera_',''):a for a in actors.get_all_level_actors() if a.get_actor_label().startswith('PilotCamera_')}
shots=list(cameras.items());state={'index':0,'start':time.monotonic(),'requested':False,'captured':[]}
# Editor viewport uses the camera's transform; render settings are logged separately.
def pose(cam):
    u.EditorLevelLibrary.set_level_viewport_camera_info(cam.get_actor_location(),cam.get_actor_rotation())
pose(shots[0][1])
u.SystemLibrary.execute_console_command(None,'r.ScreenPercentage 100')
u.SystemLibrary.execute_console_command(None,'r.MotionBlurQuality 0')
def tick(dt):
    if time.monotonic()-state['start']<35:return
    name,cam=shots[state['index']]
    if not state['requested']:
        u.AutomationLibrary.take_high_res_screenshot(1600,900,str(OUT/(name+'.png')),camera=cam)
        state['requested']=True;state['start']=time.monotonic();return
    if (OUT/(name+'.png')).exists() and time.monotonic()-state['start']>8:
        state['captured'].append(name);state['index']+=1
        if state['index']>=len(shots):
            (ROOT/'capture-result.json').write_text(json.dumps({'shots':state['captured'],'resolution':[1600,900]}))
            u.unregister_slate_post_tick_callback(handle)
            u.SystemLibrary.quit_editor();return
        pose(shots[state['index']][1]);state['requested']=False;state['start']=time.monotonic()
handle=u.register_slate_post_tick_callback(tick)
