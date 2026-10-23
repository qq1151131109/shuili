import unreal as u
u.EditorLevelLibrary.load_level('/Game/VisualPilot/Maps/ReservoirPilot')
a=u.get_editor_subsystem(u.EditorActorSubsystem).get_all_level_actors()
for actor in a:
 if actor.get_actor_label()=='PilotCamera_Overview':actor.set_editor_property('auto_activate_for_player',u.AutoReceiveInput.PLAYER0)
u.EditorLevelLibrary.save_current_level()
u.log_warning('PILOT_CAMERA_READY')
