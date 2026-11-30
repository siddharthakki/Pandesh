# Blender (background) script: keep only the animation clips the office plays.
#   blender -b --factory-startup -P trim_animations.py -- <in.glb> <out.glb> <Clip1,Clip2,...>
import sys
import bpy

argv = sys.argv[sys.argv.index('--') + 1:]
src, out, keep = argv[0], argv[1], set(argv[2].split(','))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)

# the library ships a demo mannequin mesh; the office only needs the skeleton's motion
for ob in list(bpy.data.objects):
    if ob.type == 'MESH':
        bpy.data.objects.remove(ob, do_unlink=True)
for act in list(bpy.data.actions):
    if act.name not in keep:
        bpy.data.actions.remove(act)
missing = keep - {a.name for a in bpy.data.actions}
if missing:
    raise SystemExit(f'missing clips: {sorted(missing)}')
for act in bpy.data.actions:
    act.use_fake_user = True
# the importer pushes every action to its own NLA track; drop tracks of removed actions
for ob in bpy.data.objects:
    ad = ob.animation_data
    if ad:
        for tr in list(ad.nla_tracks):
            if not tr.strips or tr.strips[0].action is None:
                ad.nla_tracks.remove(tr)

bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_animations=True,
                          export_animation_mode='ACTIONS', export_force_sampling=True,
                          export_optimize_animation_size=True, export_skins=True)
print('DONE', sorted(a.name for a in bpy.data.actions))
