import unreal as u,time
from pathlib import Path
ROOT=Path('/home/shenglin/Desktop/wave/visual-pilot');start=time.monotonic();state={'shot':False}
u.SystemLibrary.execute_console_command(None,'r.Streaming.PoolSize 384')
def tick(dt):
 elapsed=time.monotonic()-start
 if elapsed>35 and not state['shot']:
  state['shot']=True
  u.SystemLibrary.execute_console_command(None,'HighResShot 1280x720 filename='+str(ROOT/'renders/Overview-settled.png'))
 if elapsed>48:
  u.unregister_slate_post_tick_callback(handle)
  u.SystemLibrary.execute_console_command(None,'quit')
handle=u.register_slate_post_tick_callback(tick)
(ROOT/'capture-runtime-started.txt').write_text(str(start))
