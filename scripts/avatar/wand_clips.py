"""
Adds the Magic Wand clips and a wand to the desktop companion model (Pandesh-21-H35-companion.glb, Mixamo rig).

  blender -b --python scripts/avatar/wand_clips.py -- <companion.glb> <out-companion-wand.glb>

Headless, CPU only, no rendering. The input is never modified; the output is a NEW file next to it.
New clips (24 fps): wand_raise, wand_cast, wand_return, wand_fail. They are built from the model's own idle pose (frame 0)
plus a two-bone solve of the right arm to hand-target poses, so proportions and the rig are untouched.
The only rig addition is one bone, `Wand`, child of mixamorig:RightHand, carrying a small wand mesh. The mesh is modelled
at 1/WAND_REST_SHRINK size, so every existing clip (which has no track for `Wand`) shows nothing; the wand clips scale
the bone up (by WAND_REST_SHRINK) while the wand is in hand and back to 1 when it is put away.
The output is not committed (GLBs never are); this script is.
"""
import bpy, bmesh, sys, math
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
SRC, DST = argv[0], argv[1]
WAND_REST_SHRINK = 400.0
P = 'mixamorig:'

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
body = next(o for o in bpy.data.objects if o.type == 'MESH' and o.parent == arm)
scene = bpy.context.scene
scene.render.fps = 24

# ---- the wand bone and mesh ------------------------------------------------------------------------------------------
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.data.edit_bones
hand = eb[P + 'RightHand']
vec = hand.tail - hand.head
d = vec.normalized()
wb = eb.new('Wand')
wb.parent = hand
wb.head = hand.head + vec * 0.4
wb.tail = wb.head + d * 0.02
wb.roll = hand.roll
head0 = wb.head.copy()
bpy.ops.object.mode_set(mode='OBJECT')

def shrink(v): return head0 + (v - head0) / WAND_REST_SHRINK

bm = bmesh.new()
# a tapered rod from the grip (a little behind the palm) to the tip, then a small star-ish bead at the tip
rod_len, back, r0, r1 = 0.15, 0.02, 0.0042, 0.0016
up = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
side = d.cross(up).normalized(); up2 = d.cross(side).normalized()
rings = []
for t, r in ((-back, r0), (rod_len * 0.55, (r0 + r1) / 2), (rod_len, r1)):
    ring = []
    for k in range(8):
        a = 2 * math.pi * k / 8
        ring.append(bm.verts.new(shrink(head0 + d * t + (side * math.cos(a) + up2 * math.sin(a)) * r)))
    rings.append(ring)
for i in range(2):
    for k in range(8):
        f = bm.faces.new((rings[i][k], rings[i][(k + 1) % 8], rings[i + 1][(k + 1) % 8], rings[i + 1][k]))
        f.material_index = 0
bm.faces.new(list(reversed(rings[0]))).material_index = 0
bead = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.0048 / WAND_REST_SHRINK)
for v in bead['verts']: v.co += shrink(head0 + d * (rod_len + 0.006))
bm.faces.ensure_lookup_table()
for f in bm.faces:
    if any(v in bead['verts'] for v in f.verts): f.material_index = 1
mesh = bpy.data.meshes.new('WandMesh'); bm.to_mesh(mesh); bm.free()
wand = bpy.data.objects.new('WandMesh', mesh)
bpy.context.scene.collection.objects.link(wand)
wand.parent = arm
def mat(name, rgb, emit=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1)
    if emit > 0:
        b.inputs['Emission Color'].default_value = (*rgb, 1); b.inputs['Emission Strength'].default_value = emit
    return m
mesh.materials.append(mat('WandWood', (0.18, 0.09, 0.04)))
mesh.materials.append(mat('WandTip', (1.0, 0.82, 0.3), 2.0))
vg = wand.vertex_groups.new(name='Wand')
vg.add(list(range(len(mesh.vertices))), 1.0, 'REPLACE')
mod = wand.modifiers.new('Armature', 'ARMATURE'); mod.object = arm

# ---- poses (no action assigned while posing, so nothing re-evaluates under us) ---------------------------------------------
pb = arm.pose.bones
for b in pb: b.rotation_mode = 'QUATERNION'
idle = bpy.data.actions['idle']
arm.animation_data.action = idle
scene.frame_set(0)
BASE = {b.name: (b.location.copy(), b.rotation_quaternion.copy(), b.scale.copy()) for b in pb}
arm.animation_data.action = None
def update(): bpy.context.view_layer.update()
def to_base():
    for b in pb:
        b.location, b.rotation_quaternion, b.scale = (BASE[b.name][0].copy(), BASE[b.name][1].copy(), BASE[b.name][2].copy())
    update()
def rotate_about(b, axis, deg):
    piv = b.head.copy()
    b.matrix = Matrix.Translation(piv) @ Matrix.Rotation(math.radians(deg), 4, axis) @ Matrix.Translation(-piv) @ b.matrix
    update()
def point(b, direction):
    cur = (b.tail - b.head).normalized(); q = cur.rotation_difference(Vector(direction).normalized())
    piv = b.head.copy()
    b.matrix = Matrix.Translation(piv) @ q.to_matrix().to_4x4() @ Matrix.Translation(-piv) @ b.matrix
    update()
POLE = Vector((-0.7, 0.3, -0.5))
def arm_to(T, D):
    A, F, H = pb[P + 'RightArm'], pb[P + 'RightForeArm'], pb[P + 'RightHand']
    S = A.head.copy(); a = (F.head - A.head).length; bl = (H.head - F.head).length
    v = Vector(T) - S; dist = min(v.length, a + bl - 1e-4); dr = v.normalized()
    x = (a * a - bl * bl + dist * dist) / (2 * dist); h = math.sqrt(max(a * a - x * x, 0.0))
    perp = (POLE - POLE.dot(dr) * dr).normalized()
    E = S + dr * x + perp * h; Tt = S + dr * dist
    point(A, E - S); point(F, Tt - E); point(H, D)

def pose(T=None, D=None, lean=0.0, yaw=0.0, wand=0.0):
    to_base()
    if lean: rotate_about(pb[P + 'Spine1'], 'X', lean)   # +X = forward lean (forward is -Y)
    if yaw: rotate_about(pb[P + 'Head'], 'Z', yaw)
    if T is not None: arm_to(T, D)
    pb['Wand'].scale = (wand, wand, wand) if wand else (1, 1, 1)
    return {b.name: (b.location.copy(), b.rotation_quaternion.copy(), b.scale.copy()) for b in pb}

W = WAND_REST_SHRINK
RAISED = dict(T=(-0.15, -0.12, 0.62), D=(-0.05, -0.45, 0.9), wand=W)
def R(**kw): s = dict(RAISED); s.update(kw); return s
CLIPS = {
  'wand_raise': [
    (0, dict(wand=1.0)),
    (6, dict(T=(-0.17, -0.09, 0.42), D=(-0.2, -0.5, 0.3), wand=W)),
    (14, R()),
    (20, R(T=(-0.15, -0.13, 0.645))),
    (26, R()),
  ],
  'wand_cast': [
    (0, R()),
    (8, dict(T=(-0.17, -0.02, 0.66), D=(-0.1, 0.5, 0.85), lean=-6, wand=W)),        # wind-up, back and up
    (12, dict(T=(-0.11, -0.14, 0.58), D=(0.0, -0.9, 0.4), lean=2, wand=W)),         # swoosh: fast arc forward and down
    (15, dict(T=(-0.05, -0.18, 0.40), D=(0.15, -0.9, -0.3), lean=10, wand=W)),
    (18, dict(T=(-0.06, -0.17, 0.42), D=(0.1, -0.9, -0.25), lean=8, wand=W)),
    (30, dict(T=(-0.06, -0.16, 0.43), D=(0.1, -0.9, -0.25), lean=6, wand=W)),       # the spell is sent
    (36, dict(T=(-0.07, -0.15, 0.44), D=(0.05, -0.8, -0.3), lean=3, wand=W)),
  ],
  'wand_return': [
    (0, dict(T=(-0.07, -0.15, 0.44), D=(0.05, -0.8, -0.3), lean=3, wand=W)),
    (10, dict(T=(-0.12, -0.08, 0.36), D=(-0.1, -0.4, -0.5), wand=W)),
    (18, dict(T=(-0.14, -0.06, 0.32), D=(-0.05, -0.15, -1.0), wand=W * 0.4)),
    (24, dict(wand=1.0)),
  ],
  'wand_fail': [
    (0, R()),
    (5, dict(T=(-0.12, -0.10, 0.60), D=(-0.3, -0.3, 0.9), yaw=10, wand=W)),
    (9, dict(T=(-0.13, -0.11, 0.58), D=(0.2, -0.3, 0.9), yaw=-10, wand=W)),         # a fizzle and a shake of the head
    (13, dict(T=(-0.13, -0.10, 0.55), D=(-0.2, -0.3, 0.8), yaw=8, wand=W)),
    (17, dict(T=(-0.13, -0.09, 0.50), D=(-0.4, -0.2, 0.2), yaw=-6, wand=W)),
    (24, dict(T=(-0.14, -0.07, 0.38), D=(-0.1, -0.1, -1.0), lean=4, wand=W * 0.5)),  # slumps
    (32, dict(wand=1.0)),
  ],
}

for name, keys in CLIPS.items():
    poses = [(f, pose(**spec)) for f, spec in keys]
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    for f, snap in poses:
        for b in pb:
            loc, rot, scl = snap[b.name]
            b.location, b.rotation_quaternion, b.scale = loc, rot, scl
            b.keyframe_insert('location', frame=f, group=b.name)
            b.keyframe_insert('rotation_quaternion', frame=f, group=b.name)
            b.keyframe_insert('scale', frame=f, group=b.name)
    act.use_fake_user = True
    print('CLIP', name, 'frames', keys[0][0], keys[-1][0], 'seconds', round((keys[-1][0] - keys[0][0]) / 24, 3))
arm.animation_data.action = None

# ---- export: the armature, the body and the wand only (not the importer's bone-shape helper object) ------------------------
for o in bpy.data.objects: o.select_set(False)
for o in (arm, body, wand): o.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=DST, export_format='GLB', use_selection=True, export_animations=True,
                          export_animation_mode='ACTIONS', export_skins=True, export_image_format='WEBP',
                          export_yup=True, export_cameras=False, export_lights=False)
print('EXPORTED', DST)
