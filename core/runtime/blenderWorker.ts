/**
 * The Python worker Blender runs in background mode for blender_run / blender_inspect (blenderCapability.ts).
 * Every operation is data from a JSON request; the worker never executes code the request carries.
 */
export const BLENDER_WORKER_PY = String.raw`"""Pandesh Blender worker: runs inside blender --background --factory-startup --python worker.py -- request.json result.json.

Request: {"open": path|null, "ops": [...], "save": path|null, "inspect": true}
Result: {"ok": bool, "ops": [{"op", "ok", "detail"}], "saved": path|null, "scene": {...}, "error": str|null}
Every op is data; nothing here runs code that the request carries.
"""
import bpy, bmesh, json, math, os, sys, traceback
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
REQ, RES = argv[0], argv[1]
req = json.load(open(REQ, encoding="utf-8"))
out = {"ok": True, "ops": [], "saved": None, "scene": None, "error": None, "files": {}}

NAMED = {"red": (0.8, 0.05, 0.05), "green": (0.05, 0.6, 0.1), "blue": (0.05, 0.15, 0.8), "yellow": (0.9, 0.8, 0.05),
         "orange": (0.9, 0.4, 0.02), "purple": (0.45, 0.1, 0.7), "white": (0.9, 0.9, 0.9), "black": (0.02, 0.02, 0.02),
         "grey": (0.4, 0.4, 0.4), "gray": (0.4, 0.4, 0.4), "brown": (0.35, 0.18, 0.07), "pink": (0.9, 0.4, 0.6),
         "gold": (0.83, 0.6, 0.15), "silver": (0.75, 0.75, 0.78), "cyan": (0.05, 0.7, 0.8), "teal": (0.0, 0.5, 0.5)}

def color(v, default=(0.8, 0.8, 0.8)):
    if v is None: return default
    if isinstance(v, str):
        s = v.strip().lower()
        if s in NAMED: return NAMED[s]
        if s.startswith("#") and len(s) == 7:
            return tuple(((int(s[i:i+2], 16) / 255.0) ** 2.2) for i in (1, 3, 5))
        raise ValueError(f"unknown colour {v!r} (use a name, #rrggbb or [r,g,b] 0..1)")
    c = [float(x) for x in v][:3]
    if any(x > 1.0 for x in c): c = [x / 255.0 for x in c]
    return tuple(c)

def vec(v, default=(0, 0, 0)):
    if v is None: return Vector(default)
    return Vector([float(x) for x in v][:3])

def rad(v):
    return [math.radians(float(x)) for x in v][:3]

def obj(name):
    if name is None or name == "":
        names = ", ".join(sorted(x.name for x in bpy.data.objects)[:30])
        raise ValueError(f"this op needs \"object\": one of {names or 'none'} (or \"all\" to move or animate the whole model)")
    o = bpy.data.objects.get(name)
    if o is None:
        names = ", ".join(sorted(x.name for x in bpy.data.objects)[:30])
        raise ValueError(f"no object named {name!r} (objects: {names or 'none'})")
    return o

def activate(o):
    for x in bpy.context.view_layer.objects: x.select_set(False)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)

def op_new_scene(a):
    for o in list(bpy.data.objects): bpy.data.objects.remove(o, do_unlink=True)
    for m in list(bpy.data.meshes):
        if m.users == 0: bpy.data.meshes.remove(m)
    return "empty scene"

def gable_roof(s):
    """A house roof: a prism with its ridge along x. Its origin is the middle of its underside, so it is put on the top of the walls."""
    h = s / 2
    me = bpy.data.meshes.new("Roof")
    me.from_pydata([(-h, -h, 0), (h, -h, 0), (h, h, 0), (-h, h, 0), (-h, 0, h), (h, 0, h)], [], [(3, 2, 1, 0), (0, 1, 5, 4), (2, 3, 4, 5), (0, 4, 3), (1, 2, 5)])
    me.update()
    o = bpy.data.objects.new("Roof", me)
    bpy.context.collection.objects.link(o)
    activate(o)

def built(name, verts, faces):
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in verts], [], faces); me.validate(); me.update()
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:]); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(o); activate(o); return o

def pairs(v, n, what):
    p = [[float(x) for x in q][:n] for q in (v or [])]
    if len(p) < 2 or any(len(q) < n for q in p): raise ValueError(f"{what}")
    return p

def turned(a):
    """A shape turned on a lathe: bottle, vase, glass, bell, plate, chess piece. Pirate ship in a bottle of 24 December 2026: put together from a cylinder, a cone and another cylinder, the neck hung over a black point."""
    p = pairs(a.get("profile"), 2, 'lathe needs "profile": [[radius, z], ...] from the bottom to the top')
    p = [[max(0.0, r), z] for r, z in p]; n = 64; wall = float(a.get("wall", 0) or 0)
    if a.get("smooth", True) and len(p) > 2:
        # A soft line through the points; a point given twice, or a sharp turn, stays a corner.
        soft = [p[0]]
        for i in range(len(p) - 1):
            p0, p1, p2, p3 = p[max(0, i - 1)], p[i], p[i + 1], p[min(len(p) - 1, i + 2)]
            def bend(u, v, w):
                """The way the line goes through v; it never swings out over its points, so a straight wall stays straight."""
                s, t = Vector((v[0] - u[0], v[1] - u[1])), Vector((w[0] - v[0], w[1] - v[1]))
                if s.length < 1e-9 or t.length < 1e-9 or s.angle(t) > 1.2: return None
                return [0.0 if s[k] * t[k] <= 0 else 2 * s[k] * t[k] / (s[k] + t[k]) for k in (0, 1)]
            m1, m2 = bend(p0, p1, p2), bend(p1, p2, p3); straight = m1 is None and m2 is None
            way = [p2[k] - p1[k] for k in (0, 1)]; m1 = m1 or way; m2 = m2 or way
            for j in ([8] if straight else range(1, 9)):
                t = j / 8; h = (2*t**3 - 3*t**2 + 1, t**3 - 2*t**2 + t, -2*t**3 + 3*t**2, t**3 - t**2)
                soft.append([max(0.0, h[0]*p1[0] + h[1]*m1[0] + h[2]*p2[0] + h[3]*m2[0]) if j < 8 else p2[0], h[0]*p1[1] + h[1]*m1[1] + h[2]*p2[1] + h[3]*m2[1] if j < 8 else p2[1]])
        p = soft
    if wall > 0:
        # Hollow: the same line again, further in, and back down. Where the bottom is closed the inside has a floor.
        q = []
        for i, (r, z) in enumerate(p):
            u, v = p[max(0, i - 1)], p[min(len(p) - 1, i + 1)]; d = Vector((v[0] - u[0], v[1] - u[1]))
            if d.length < 1e-9: continue
            d.normalize(); q.append([max(0.0, r - d.y * wall) if r > 1e-6 else 0.0, z + d.x * wall])
        p = p + q[::-1]
    verts, faces, rows = [], [], []
    for r, z in p:
        if r < 1e-6: rows.append([len(verts)]); verts.append((0, 0, z))
        else: rows.append(list(range(len(verts), len(verts) + n))); verts += [(r * math.cos(2 * math.pi * k / n), r * math.sin(2 * math.pi * k / n), z) for k in range(n)]
    for u, v in zip(rows, rows[1:] + ([rows[0]] if wall > 0 else [])):
        for k in range(n):
            f = [u[k % len(u)], u[(k + 1) % len(u)], v[(k + 1) % len(v)], v[k % len(v)]]; f = list(dict.fromkeys(f))
            if len(f) > 2: faces.append(f)
    if wall <= 0:
        for u in (rows[0], rows[-1]):
            if len(u) > 1: faces.append(u)
    return built("Lathe", verts, faces)

def flat_shape(a):
    """An outline with a thickness: sail, star, heart, leaf, sign, the side of a boat."""
    p = pairs(a.get("outline"), 2, 'shape needs "outline": [[x, y], ...] around the shape')
    if p[0] == p[-1]: p = p[:-1]
    if len(p) < 3: raise ValueError('shape needs at least three points in "outline"')
    from mathutils.geometry import tessellate_polygon
    h = float(a.get("thickness", 0.1) or 0.1) / 2; n = len(p)
    tri = tessellate_polygon([[Vector((x, y, 0)) for x, y in p]])
    faces = [[i for i in t] for t in tri] + [[i + n for i in t][::-1] for t in tri] + [[k, (k + 1) % n, (k + 1) % n + n, k + n] for k in range(n)]
    return built("Shape", [(x, y, h) for x, y in p] + [(x, y, -h) for x, y in p], faces)

def tube(a):
    """A round rod along points: rope, handle, branch, tail, pipe, cable."""
    p = pairs(a.get("points"), 3, 'tube needs "points": [[x, y, z], ...] along its middle')
    c = bpy.data.curves.new("Tube", "CURVE"); c.dimensions = "3D"; c.bevel_depth = float(a.get("radius", 0.03)); c.bevel_resolution = 6; c.use_fill_caps = True
    if a.get("smooth", True) and len(p) > 2:
        s = c.splines.new("BEZIER"); s.bezier_points.add(len(p) - 1)
        for b, q in zip(s.bezier_points, p): b.co = q; b.handle_left_type = b.handle_right_type = "AUTO"
    else:
        s = c.splines.new("POLY"); s.points.add(len(p) - 1)
        for b, q in zip(s.points, p): b.co = (*q, 1)
    end = float(a.get("end_radius", 0) or 0)
    if end > 0 and c.bevel_depth > 0:
        pts = s.bezier_points if s.type == "BEZIER" else s.points
        for i, b in enumerate(pts): b.radius = 1 + (end / c.bevel_depth - 1) * i / (len(pts) - 1)
    o = bpy.data.objects.new("Tube", c); bpy.context.collection.objects.link(o); activate(o)
    bpy.ops.object.convert(target="MESH"); return bpy.context.active_object

MADE = {"lathe": turned, "shape": flat_shape, "tube": tube}

def smooth_by_angle(o, deg=40):
    """Curves smooth, corners sharp."""
    bm = bmesh.new(); bm.from_mesh(o.data)
    for f in bm.faces: f.smooth = True
    for e in bm.edges: e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0) < math.radians(deg)
    bm.to_mesh(o.data); bm.free()

PRIMS = {
    "roof": gable_roof,
    "pyramid": lambda s: bpy.ops.mesh.primitive_cone_add(radius1=s / math.sqrt(2), depth=s, vertices=4, rotation=(0, 0, math.pi / 4)),
    "cube": lambda s: bpy.ops.mesh.primitive_cube_add(size=s),
    "sphere": lambda s: bpy.ops.mesh.primitive_uv_sphere_add(radius=s / 2, segments=48, ring_count=24),
    "uv_sphere": lambda s: bpy.ops.mesh.primitive_uv_sphere_add(radius=s / 2, segments=48, ring_count=24),
    "ico_sphere": lambda s: bpy.ops.mesh.primitive_ico_sphere_add(radius=s / 2, subdivisions=3),
    "cylinder": lambda s: bpy.ops.mesh.primitive_cylinder_add(radius=s / 2, depth=s, vertices=48),
    "cone": lambda s: bpy.ops.mesh.primitive_cone_add(radius1=s / 2, depth=s, vertices=48),
    "torus": lambda s: bpy.ops.mesh.primitive_torus_add(major_radius=s / 2, minor_radius=s / 8),
    "plane": lambda s: bpy.ops.mesh.primitive_plane_add(size=s),
    "monkey": lambda s: bpy.ops.mesh.primitive_monkey_add(size=s),
}

ROUND = ("sphere", "uv_sphere", "ico_sphere", "torus", "monkey", "cylinder", "cone")

def smooth_round(o):
    """Round things look round: their curved faces are shaded smooth, the flat ends of a cylinder or a cone stay flat. Mushroom house of 24 December 2026: the big cap showed every one of its 1,000 faces."""
    for p in o.data.polygons: p.use_smooth = len(p.vertices) <= 4

def put_on(o, a):
    """Puts a thing on the surface of another: the point of that surface nearest to its location, its z axis pointing straight out. Dots on a mushroom cap stood off in the air and windows sank into the wall when each place was worked out by hand."""
    from mathutils.bvhtree import BVHTree
    t = obj(a["on"])
    if t is o or t.type != "MESH": raise ValueError(f"\"on\" needs another mesh object, not {t.name}")
    bpy.context.view_layer.update()
    e = t.evaluated_get(bpy.context.evaluated_depsgraph_get()); me = e.to_mesh()
    tree = BVHTree.FromPolygons([e.matrix_world @ v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons]); e.to_mesh_clear()
    at, out_, _, _ = tree.find_nearest(o.location)
    if at is None: raise ValueError(f"{t.name} has no surface to put {o.name} on")
    # The faces of a scaled or mirrored thing may be wound the other way round: out is away from its middle.
    lo, hi = box(t); mid = Vector([(lo[i] + hi[i]) / 2 for i in range(3)])
    if out_.dot(at - mid) < 0: out_ = -out_
    o.location = at + out_ * float(a.get("lift", 0) or 0)
    given = a.get("rotation") is not None
    ext = [(max(c[i] for c in o.bound_box) - min(c[i] for c in o.bound_box)) * abs(o.scale[i]) for i in range(3)] if o.type != "EMPTY" else [1, 1, 1]
    thin = ext.index(min(ext))
    if ext[thin] < 0.55 * sorted(ext)[1]:
        # A flat thing (window, door, dot) lies flat on the surface, whichever side is its thin one and however it was turned: with a
        # rotation worked out by hand half of a round window was inside the pumpkin (24 December 2026). What was up stays up.
        turn = o.rotation_euler.to_matrix(); way = turn.col[thin].copy()
        turn = way.rotation_difference(out_ if way.dot(out_) >= 0 else -out_).to_matrix() @ turn
        if abs(out_.z) < 0.95:
            rest = [i for i in range(3) if i != thin]; high = max(rest, key=lambda i: abs(turn.col[i].z)) if given or thin != 2 else 1
            top = turn.col[high].copy() * (1 if turn.col[high].z >= 0 else -1); want = Vector((0, 0, 1)) - out_ * out_.z
            turn = top.rotation_difference(want.normalized()).to_matrix() @ turn if top.dot(want.normalized()) > -0.999 else turn
        o.rotation_euler = turn.to_euler()
    elif not given: o.rotation_euler = out_.to_track_quat("Z", "Y").to_euler()
    return f", on {t.name} at ({at.x:.2f}, {at.y:.2f}, {at.z:.2f})"

def box(o):
    """The space an object takes in the world: (lowest corner, highest corner)."""
    pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
    return [min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)]

def measured(o):
    """How big it became and where it stands. Camper van of 24 December 2026: a sphere of size 1 was taken for 2 across, so the body came out half as big as its wheels and windows were placed for."""
    if o.type not in ("MESH", "FONT", "CURVE"): return ""
    bpy.context.view_layer.update()
    lo, hi = box(o)
    return f": {hi[0] - lo[0]:.2f} x {hi[1] - lo[1]:.2f} x {hi[2] - lo[2]:.2f} (x y z), from z {lo[2]:.2f} to {hi[2]:.2f}"

def op_add_object(a):
    kind = str(a.get("kind", "cube")).lower()
    # Three numbers are its measures in x, y and z.
    sides = [float(x) for x in a["size"]] if isinstance(a.get("size"), (list, tuple)) else None
    if sides is not None and len(sides) not in (2, 3): raise ValueError("size is one number, or [x, y, z]")
    size = 1.0 if sides else float(a.get("size", 2.0))
    if kind == "text":
        bpy.ops.object.text_add()
        o = bpy.context.active_object
        o.data.body = str(a.get("text", "Text"))
        o.data.extrude = float(a.get("extrude", 0.05))
    elif kind in PRIMS:
        PRIMS[kind](size)
        o = bpy.context.active_object
        if kind in ROUND: smooth_round(o)
    elif kind in MADE:
        o = MADE[kind](a); smooth_by_angle(o)
    elif kind in ("empty", "pivot", "null"):
        o = bpy.data.objects.new(str(a.get("name") or "Empty"), None); bpy.context.collection.objects.link(o)
    else:
        raise ValueError(f"unknown kind {kind!r} (use {', '.join(sorted(PRIMS) + sorted(MADE))}, text or empty)")
    if a.get("name"):
        o.name = str(a["name"])
        if o.data is not None: o.data.name = str(a["name"])
    o["made_as"] = kind
    o.location = vec(a.get("location"))
    if a.get("rotation") is not None: o.rotation_euler = rad(a["rotation"])
    if a.get("scale") is not None:
        sc = a["scale"]; o.scale = vec([sc, sc, sc] if isinstance(sc, (int, float)) else sc, (1, 1, 1))
    if sides and o.type in ("MESH", "FONT", "CURVE"):
        bpy.context.view_layer.update(); sides += [o.dimensions.z] * (3 - len(sides))
        o.scale = vec([s * (n / d if d > 1e-6 else 1) for s, n, d in zip(o.scale, sides, o.dimensions)])
    where = put_on(o, a) if a.get("on") else ""
    return f"{kind} {o.name}{measured(o)}{where}"

def model_pivot():
    """One empty at the base centre of all meshes, every mesh parented to it (world positions kept): "the whole model"."""
    p = bpy.data.objects.get("ModelPivot")
    if p is not None: return p
    meshes = [x for x in bpy.data.objects if x.type == "MESH" and x.parent is None]
    if not meshes: raise ValueError("there is no mesh to move or animate")
    xs = [m.location.x for m in meshes]; ys = [m.location.y for m in meshes]; zs = [m.location.z - m.dimensions.z / 2 for m in meshes]
    p = bpy.data.objects.new("ModelPivot", None); bpy.context.collection.objects.link(p)
    p.location = Vector((sum(xs) / len(xs), sum(ys) / len(ys), min(zs)))
    bpy.context.view_layer.update()
    for m in meshes:
        mw = m.matrix_world.copy(); m.parent = p; m.matrix_parent_inverse = p.matrix_world.inverted(); m.matrix_world = mw
    return p

def target(a):
    n = a.get("object")
    if isinstance(n, str) and n.lower() in ("all", "*", "everything", "model", "whole model"): return model_pivot()
    return obj(n)

def op_transform(a):
    o = target(a)
    if a.get("location") is not None: o.location = vec(a["location"])
    if a.get("rotation") is not None: o.rotation_euler = rad(a["rotation"])
    if a.get("scale") is not None:
        sc = a["scale"]; o.scale = vec([sc, sc, sc] if isinstance(sc, (int, float)) else sc, (1, 1, 1))
    where = put_on(o, a) if a.get("on") else ""
    return f"{o.name}{measured(o)}{where}"

def op_delete(a):
    n = a.get("object") or a.get("name")
    o = obj(n); bpy.data.objects.remove(o, do_unlink=True); return n

def op_parent(a):
    """Parents objects to another, keeping where they are in the world: {object: "lid" or [..] or "all", parent: "Pivot"}."""
    p = obj(a.get("parent"))
    n = a.get("object") or a.get("objects")
    kids = [x for x in bpy.data.objects if x.type == "MESH" and x is not p] if (isinstance(n, str) and n.lower() in ("all", "*")) else [obj(x) for x in (n if isinstance(n, list) else [n])]
    bpy.context.view_layer.update()
    for k in kids:
        mw = k.matrix_world.copy(); k.parent = p; k.matrix_parent_inverse = p.matrix_world.inverted(); k.matrix_world = mw
    return f"{', '.join(k.name for k in kids)} under {p.name}"

def op_duplicate(a):
    src = obj(a["object"])
    o = src.copy(); o.data = src.data.copy()
    bpy.context.collection.objects.link(o)
    o.name = str(a.get("name") or src.name + ".copy")
    if a.get("location") is not None: o.location = vec(a["location"])
    return f"{o.name}{put_on(o, a)}" if a.get("on") else o.name

MODS = {"bevel": "BEVEL", "subdivision": "SUBSURF", "subdivide": "SUBSURF", "array": "ARRAY", "decimate": "DECIMATE",
        "solidify": "SOLIDIFY", "mirror": "MIRROR", "wireframe": "WIREFRAME", "smooth": "SMOOTH", "displace": "DISPLACE"}

def op_modifier(a):
    o = obj(a["object"])
    t = str(a.get("type", "")).lower()
    if t not in MODS: raise ValueError(f"unknown modifier {t!r} (use {', '.join(sorted(MODS))})")
    m = o.modifiers.new(name=t, type=MODS[t])
    if t == "bevel": m.width = float(a.get("width", 0.05)); m.segments = int(a.get("segments", 3))
    if t in ("subdivision", "subdivide"): m.levels = int(a.get("levels", 2)); m.render_levels = m.levels
    if t == "array": m.count = int(a.get("count", 3)); m.relative_offset_displace = vec(a.get("offset"), (1.1, 0, 0))
    if t == "decimate": m.ratio = float(a.get("ratio", 0.5))
    if t == "solidify": m.thickness = float(a.get("thickness", 0.05))
    if t == "wireframe": m.thickness = float(a.get("thickness", 0.02))
    if a.get("apply", True):
        activate(o); bpy.ops.object.modifier_apply(modifier=m.name)
        return f"{t} applied to {o.name}"
    return f"{t} added to {o.name}"

def op_mesh_edit(a):
    o = obj(a["object"])
    if o.type != "MESH": raise ValueError(f"{o.name} is a {o.type}, not a mesh")
    action = str(a.get("action", "")).lower()
    if action in ("shade_smooth", "shade_flat"):
        for p in o.data.polygons: p.use_smooth = action == "shade_smooth"
        return f"{action} {o.name}"
    bm = bmesh.new(); bm.from_mesh(o.data)
    if action == "subdivide":
        bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=int(a.get("cuts", 1)), use_grid_fill=True)
    elif action == "bevel":
        bmesh.ops.bevel(bm, geom=bm.edges[:] + bm.verts[:], offset=float(a.get("amount", 0.05)), segments=int(a.get("segments", 2)), affect="EDGES")
    elif action == "extrude_top":
        top = max(f.calc_center_median().z for f in bm.faces)
        faces = [f for f in bm.faces if abs(f.calc_center_median().z - top) < 1e-4]
        r = bmesh.ops.extrude_face_region(bm, geom=faces)
        verts = [e for e in r["geom"] if isinstance(e, bmesh.types.BMVert)]
        bmesh.ops.translate(bm, vec=Vector((0, 0, float(a.get("amount", 0.5)))), verts=verts)
    elif action == "triangulate":
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
    elif action in ("merge_by_distance", "remove_doubles"):
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=float(a.get("amount", 0.0001)))
    elif action == "recalc_normals":
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    else:
        bm.free(); raise ValueError(f"unknown mesh action {action!r}")
    bm.to_mesh(o.data); bm.free(); o.data.update()
    return f"{action} {o.name}: {len(o.data.vertices)} vertices"

def light_through(nt, bsdf):
    """Lamps shine through glass. Without this a ship in a bottle, or a candle in a lantern, stands in the dark: the glass throws a full shadow on it."""
    if nt.nodes.get("PandeshLightThrough"): return
    end = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if end is None: return
    mix = nt.nodes.new("ShaderNodeMixShader"); mix.name = "PandeshLightThrough"
    ray = nt.nodes.new("ShaderNodeLightPath"); clear = nt.nodes.new("ShaderNodeBsdfTransparent")
    either = nt.nodes.new("ShaderNodeMath"); either.operation = "MAXIMUM"
    nt.links.new(ray.outputs["Is Shadow Ray"], either.inputs[0]); nt.links.new(ray.outputs["Is Diffuse Ray"], either.inputs[1])
    nt.links.new(either.outputs[0], mix.inputs[0]); nt.links.new(bsdf.outputs[0], mix.inputs[1]); nt.links.new(clear.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], end.inputs["Surface"])

def op_material(a):
    o = obj(a["object"])
    name = str(a.get("name") or f"{o.name}_material")
    m = bpy.data.materials.get(name); known = m is not None
    if not known: m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None) or nt.nodes.new("ShaderNodeBsdfPrincipled")
    if a.get("color") is not None or not known: bsdf.inputs["Base Color"].default_value = (*color(a.get("color")), 1.0)
    if a.get("roughness") is not None: bsdf.inputs["Roughness"].default_value = float(a["roughness"])
    if a.get("metallic") is not None: bsdf.inputs["Metallic"].default_value = float(a["metallic"])
    if a.get("glass") is not None or a.get("transmission") is not None:
        clear = 0.0 if a.get("glass") is False else float(a.get("transmission", 1.0))
        bsdf.inputs["Transmission Weight"].default_value = clear
        if clear > 0:
            if a.get("roughness") is None: bsdf.inputs["Roughness"].default_value = 0.0
            if a.get("color") is None: bsdf.inputs["Base Color"].default_value = (1, 1, 1, 1)
            light_through(nt, bsdf)
    if a.get("ior") is not None: bsdf.inputs["IOR"].default_value = float(a["ior"])
    if a.get("alpha") is not None: bsdf.inputs["Alpha"].default_value = float(a["alpha"])
    if a.get("emission") is not None:
        bsdf.inputs["Emission Color"].default_value = (*color(a["emission"]), 1.0)
        bsdf.inputs["Emission Strength"].default_value = float(a.get("emission_strength", 2.0))
    detail = name
    if a.get("image"):
        path = os.path.abspath(str(a["image"]))
        if not os.path.isfile(path): raise ValueError(f"texture image not found: {path}")
        img = bpy.data.images.load(path, check_existing=True)
        tex = next((n for n in nt.nodes if n.type == "TEX_IMAGE"), None) or nt.nodes.new("ShaderNodeTexImage")
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if o.type == "MESH" and not o.data.uv_layers:
            activate(o); bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=math.radians(66)); bpy.ops.object.mode_set(mode="OBJECT")
        if a.get("pack", True): img.pack()
        detail += f" with texture {os.path.basename(path)}"
    if o.data.materials and a.get("replace", True): o.data.materials[0] = m
    else: o.data.materials.append(m)
    return f"{detail} on {o.name}"

def op_light(a):
    # A lamp that is there already is changed: "raise the candles" made a second set of candles, or was not done at all.
    there = bpy.data.objects.get(str(a.get("name"))) if a.get("name") else None
    if there is not None and there.type == "LIGHT":
        if a.get("energy") is not None: there.data.energy = float(a["energy"])
        if a.get("color") is not None: there.data.color = color(a["color"], (1, 1, 1))
        if a.get("size") is not None and there.data.type == "AREA": there.data.size = float(a["size"])
        if a.get("location") is not None: there.location = vec(a["location"])
        if a.get("look_at") is not None: look_at(there, a["look_at"])
        return f"{there.name}, changed: energy {there.data.energy:g}"
    kind = str(a.get("kind", "area")).upper()
    if kind not in ("SUN", "POINT", "AREA", "SPOT"): raise ValueError("light kind: sun, point, area or spot")
    d = bpy.data.lights.new(name=str(a.get("name", kind.title())), type=kind)
    d.energy = float(a.get("energy", 3.0 if kind == "SUN" else 500.0))
    d.color = color(a.get("color"), (1, 1, 1))
    if kind == "AREA": d.size = float(a.get("size", 3.0))
    o = bpy.data.objects.new(d.name, d); bpy.context.collection.objects.link(o)
    o.location = vec(a.get("location"), (4, -4, 6))
    look_at(o, a.get("look_at", [0, 0, 0]))
    return o.name

def look_at(o, target):
    t = obj(target).location if isinstance(target, str) else vec(target)
    o.rotation_euler = (t - o.location).to_track_quat("-Z", "Y").to_euler()

def op_camera(a):
    name = str(a.get("name", "Camera"))
    o = bpy.data.objects.get(name)
    if o is None:
        d = bpy.data.cameras.new(name); o = bpy.data.objects.new(name, d); bpy.context.collection.objects.link(o)
    o.data.lens = float(a.get("lens", 50))
    o.location = vec(a.get("location"), (7, -7, 5))
    look_at(o, a.get("look_at", [0, 0, 0]))
    bpy.context.scene.camera = o
    return o.name

def op_world(a):
    w = bpy.context.scene.world or bpy.data.worlds.new("World"); bpy.context.scene.world = w
    w.use_nodes = True
    bg = next((n for n in w.node_tree.nodes if n.type == "BACKGROUND"), None)
    if bg: bg.inputs["Color"].default_value = (*color(a.get("color"), (0.05, 0.05, 0.06)), 1); bg.inputs["Strength"].default_value = float(a.get("strength", 1.0))
    return "world"

def op_timeline(a):
    s = bpy.context.scene
    s.render.fps = int(a.get("fps", 24))
    s.frame_start = int(a.get("frame_start", 1))
    if a.get("seconds") is not None: s.frame_end = s.frame_start + int(round(float(a["seconds"]) * s.render.fps)) - 1
    if a.get("frame_end") is not None: s.frame_end = int(a["frame_end"])
    return f"frames {s.frame_start}-{s.frame_end} at {s.render.fps} fps"

def op_keyframe(a):
    o = target(a); f = int(a["frame"])
    keyed = []
    for prop in ("location", "rotation", "scale"):
        if a.get(prop) is None: continue
        if prop == "location": o.location = vec(a[prop]); o.keyframe_insert("location", frame=f)
        if prop == "rotation": o.rotation_euler = rad(a[prop]); o.keyframe_insert("rotation_euler", frame=f)
        if prop == "scale":
            sc = a[prop]; o.scale = vec([sc, sc, sc] if isinstance(sc, (int, float)) else sc); o.keyframe_insert("scale", frame=f)
        keyed.append(prop)
    if not keyed: raise ValueError("keyframe needs location, rotation or scale")
    return f"{o.name} {'/'.join(keyed)} at frame {f}"

def op_turntable(a):
    """A camera that circles a target over the scene's frame range (one full turn unless turns says otherwise)."""
    s = bpy.context.scene
    target = obj(a["object"]) if a.get("object") else None
    center = target.location.copy() if target else vec(a.get("center"))
    radius = float(a.get("radius", 8)); height = float(a.get("height", 3)); turns = float(a.get("turns", 1))
    pivot = bpy.data.objects.new("CameraPivot", None); bpy.context.collection.objects.link(pivot); pivot.location = center
    cam = bpy.data.objects.get(a.get("camera", "Camera"))
    if cam is None or cam.type != "CAMERA":
        d = bpy.data.cameras.new("Camera"); cam = bpy.data.objects.new("Camera", d); bpy.context.collection.objects.link(cam)
    cam.parent = pivot; cam.location = Vector((0, -radius, height))
    c = cam.constraints.new("TRACK_TO"); c.target = target or pivot; c.track_axis = "TRACK_NEGATIVE_Z"; c.up_axis = "UP_Y"
    s.camera = cam
    pivot.rotation_euler = (0, 0, 0); pivot.keyframe_insert("rotation_euler", frame=s.frame_start)
    pivot.rotation_euler = (0, 0, math.tau * turns); pivot.keyframe_insert("rotation_euler", frame=s.frame_end)
    for fc in (pivot.animation_data.action.fcurves if pivot.animation_data and pivot.animation_data.action and hasattr(pivot.animation_data.action, "fcurves") else []):
        for k in fc.keyframe_points: k.interpolation = "LINEAR"
    return f"camera turntable around {target.name if target else 'center'} frames {s.frame_start}-{s.frame_end}"

def op_render_settings(a):
    s = bpy.context.scene
    eng = str(a.get("engine", "eevee")).lower()
    s.render.engine = {"eevee": "BLENDER_EEVEE", "cycles": "CYCLES", "workbench": "BLENDER_WORKBENCH"}.get(eng, "BLENDER_EEVEE")
    s.render.resolution_x = int(a.get("width", 1280)); s.render.resolution_y = int(a.get("height", 720))
    s.render.resolution_percentage = 100
    s["engine_asked"] = 1 if a.get("engine") else 0
    if s.render.engine == "CYCLES": s.cycles.samples = int(a.get("samples", 64)); fine_light(s)
    elif s.render.engine == "BLENDER_EEVEE" and a.get("samples"): s.eevee.taa_render_samples = int(a["samples"])
    return f"{s.render.engine} {s.render.resolution_x}x{s.render.resolution_y}"

def image_stats(path):
    img = bpy.data.images.load(path, check_existing=False)
    px = list(img.pixels[:])
    bpy.data.images.remove(img)
    lum = [0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2] for i in range(0, len(px), 4 * 16)]
    n = len(lum) or 1; mean = sum(lum) / n
    std = (sum((x - mean) ** 2 for x in lum) / n) ** 0.5
    return {"mean": round(mean, 4), "std": round(std, 4)}

def cut_off(s):
    """What the camera does not show whole: "Roof (cut off at the top)". Ground, sea and sky that fill the picture are meant to go on."""
    from bpy_extras.object_utils import world_to_camera_view
    bpy.context.view_layer.update()
    said = []
    for o in s.objects:
        if o.type not in ("MESH", "FONT", "CURVE") or o.hide_render: continue
        pts = [world_to_camera_view(s, s.camera, o.matrix_world @ Vector(c)) for c in o.bound_box]
        if all(p.z <= 0 for p in pts): said.append(f"{o.name} (behind the camera)"); continue
        if any(p.z <= 0 for p in pts): continue
        x0, x1 = min(p.x for p in pts), max(p.x for p in pts); y0, y1 = min(p.y for p in pts), max(p.y for p in pts)
        if x1 - x0 > 1.2: continue
        if x1 < 0 or x0 > 1 or y1 < 0 or y0 > 1: said.append(f"{o.name} (outside the picture)"); continue
        sides = [n for n, out_ in (("left", x0 < -0.02), ("right", x1 > 1.02), ("bottom", y0 < -0.02), ("top", y1 > 1.02)) if out_]
        if sides: said.append(f"{o.name} (cut off at the {' and '.join(sides)})")
    # Stars, trees or flakes made in a loop: some of them lie outside on purpose. They are named only when none of their kind is seen whole.
    kind = lambda n: n.rstrip("0123456789._- ")
    of = lambda names: {k: sum(1 for n in names if kind(n) == k) for k in {kind(n) for n in names}}
    out_ = of([t.split(" (")[0] for t in said]); all_ = of([o.name for o in s.objects if not o.hide_render])
    return [t for t in said if all_.get(kind(t.split(" (")[0]), 0) < 4 or out_[kind(t.split(" (")[0])] == all_[kind(t.split(" (")[0])]]

def see_through(o):
    for m in o.data.materials:
        b = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if m and m.use_nodes else None
        if b and (b.inputs["Alpha"].default_value < 0.95 or b.inputs["Transmission Weight"].default_value > 0.3): return True
    return False

def covered(s):
    """What stands in the picture and yet cannot be seen, because something else is before it: "Window (behind Cap)"."""
    from bpy_extras.object_utils import world_to_camera_view
    bpy.context.view_layer.update(); dg = bpy.context.evaluated_depsgraph_get(); cam = s.camera.matrix_world.translation.copy()
    things = [o for o in s.objects if o.type == "MESH" and not o.hide_render and len(o.data.polygons)]
    if s.camera.data.type != "PERSP" or len(things) > 250: return []
    clear = {o.name for o in things if see_through(o)}
    kind = lambda n: n.rstrip("0123456789._- "); hid = {}; all_ = {}
    for o in things:
        e = o.evaluated_get(dg); me = e.to_mesh(); pts = [e.matrix_world @ p.center for p in me.polygons]; e.to_mesh_clear()
        pts = pts[:: max(1, len(pts) // 60)]; by = {}; seen = tried = 0
        for p in pts:
            v = world_to_camera_view(s, s.camera, p)
            if v.z <= 0 or not (0 <= v.x <= 1 and 0 <= v.y <= 1): continue
            tried += 1; way = p - cam; far = way.length; way.normalize(); start = cam; left = far; first = None
            for _ in range(8):
                hit, at, _n, _i, who, _m = s.ray_cast(dg, start, way, distance=left)
                if not hit or who.name == o.name or (at - cam).length >= far * 0.999: break
                if who.name not in clear: first = who.name; break
                start = at + way * 1e-3; left = far - (start - cam).length
                if left <= 0: break
            if first is None: seen += 1; break
            by[first] = by.get(first, 0) + 1
        if tried < 3: continue
        all_[kind(o.name)] = all_.get(kind(o.name), 0) + 1
        if not seen and by: hid.setdefault(kind(o.name), []).append((o.name, max(by, key=by.get)))
    # One tree behind another is a forest: a kind is named when none of it is seen.
    return [f"{n} (behind {b})" for k, v in hid.items() if len(v) == all_[k] for n, b in v[:2]]

def sunk(s):
    """Flat things, like a window, a door or a dot, that go partly into what they sit on: "Window (into Teapot)". Only the side that should be seen counts, so a stone lying in the ground is fine."""
    from mathutils.bvhtree import BVHTree
    bpy.context.view_layer.update(); dg = bpy.context.evaluated_depsgraph_get()
    things = [o for o in s.objects if o.type == "MESH" and not o.hide_render and len(o.data.polygons)]
    if len(things) > 250: return []
    boxes = {o.name: box(o) for o in things}; trees = {}; said = []
    size = lambda o: max(boxes[o.name][1][k] - boxes[o.name][0][k] for k in range(3))
    # A handle goes into the pot on purpose, and a pane sits in its frame.
    meant = lambda o: o.get("made_as") in ("torus", "tube") or see_through(o)
    def tree(o):
        if o.name not in trees:
            e = o.evaluated_get(dg); me = e.to_mesh()
            trees[o.name] = BVHTree.FromPolygons([e.matrix_world @ v.co for v in me.vertices], [tuple(p.vertices) for p in me.polygons]); e.to_mesh_clear()
        return trees[o.name]
    for o in things:
        ext = sorted((max(c[i] for c in o.bound_box) - min(c[i] for c in o.bound_box)) * abs(o.scale[i]) for i in range(3))
        if ext[0] < 1e-4 or ext[0] > 0.5 * ext[1] or meant(o): continue
        a = boxes[o.name]; mid = Vector([(a[0][k] + a[1][k]) / 2 for k in range(3)])
        for t in things:
            b = boxes[t.name]
            if t is o or size(t) < 1.5 * size(o) or min(b[1][k] - b[0][k] for k in range(3)) < 1e-3 or any(a[0][k] > b[1][k] or b[0][k] > a[1][k] for k in range(3)): continue
            at, out_, _, _ = tree(t).find_nearest(mid)
            if at is None: continue
            if out_.dot(at - Vector([(b[0][k] + b[1][k]) / 2 for k in range(3)])) < 0: out_ = -out_
            e = o.evaluated_get(dg); me = e.to_mesh(); rot = e.matrix_world.to_3x3().inverted_safe().transposed()
            front = [e.matrix_world @ p.center for p in me.polygons if (rot @ p.normal).normalized().dot(out_) > 0.3]; e.to_mesh_clear()
            # Few faces say little: the corners between a face and the middle are asked too.
            if len(front) < 8: front = [mid + (c - mid) * f + out_ * ext[0] * 0.5 for c in [o.matrix_world @ Vector(c) for c in o.bound_box] for f in (0.3, 0.6, 0.9) if (c - mid).dot(out_) > 0]
            if not front: continue
            n = 0
            for p in front[:: max(1, len(front) // 200)]:
                near, way, _, _ = tree(t).find_nearest(p)
                if near is not None and (p - near).dot(way) < -0.02 * ext[1]: n += 1
            part = n / len(front[:: max(1, len(front) // 200)])
            if part > 0.12: said.append(f"{o.name} (into {t.name})"); break
    return said

def loose_parts(s):
    """Groups of things that touch nothing else: "Lamp (0.40 away from Body)", the widest gap first. What stands on the ground touches the ground; what is far from everything, like a moon or a star, is meant to be there."""
    from mathutils.bvhtree import BVHTree
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    things = [o for o in s.objects if o.type == "MESH" and not o.hide_render and len(o.data.polygons)]
    if len(things) < 2 or len(things) > 250: return []
    boxes = [box(o) for o in things]; trees = {}
    def tree(i):
        if i not in trees:
            e = things[i].evaluated_get(dg); me = e.to_mesh()
            pts = [e.matrix_world @ v.co for v in me.vertices]
            trees[i] = (BVHTree.FromPolygons(pts, [tuple(p.vertices) for p in me.polygons]), pts[:: max(1, len(pts) // 1500)]); e.to_mesh_clear()
        return trees[i]
    def size(i): return max(boxes[i][1][k] - boxes[i][0][k] for k in range(3))
    def box_gap(i, j): return math.sqrt(sum(max(0.0, boxes[i][0][k] - boxes[j][1][k], boxes[j][0][k] - boxes[i][1][k]) ** 2 for k in range(3)))
    def gap(i, j):
        if inside(i, j) or inside(j, i): return 0.0
        (ti, pi), (tj, pj) = tree(i), tree(j)
        if ti.overlap(tj): return 0.0
        near = [t.find_nearest(p)[3] for t, pts in ((tj, pi), (ti, pj)) for p in pts]
        return min([d for d in near if d is not None] or [1e9])
    def inside(p, q):
        """A thing in the middle of a closed one: a ray from it meets the outer one an odd number of times."""
        if not all(boxes[p][0][k] >= boxes[q][0][k] and boxes[p][1][k] <= boxes[q][1][k] for k in range(3)): return False
        t = tree(q)[0]; at = Vector([(boxes[p][0][k] + boxes[p][1][k]) / 2 for k in range(3)]); way = Vector((0.31, 0.47, 0.83)).normalized(); n = 0
        while n < 50:
            hit = t.ray_cast(at, way)
            if hit[0] is None: break
            n += 1; at = hit[0] + way * 1e-4
        return n % 2 == 1
    group = list(range(len(things)))
    def root(i):
        while group[i] != i: i = group[i]
        return i
    for i in range(len(things)):
        for j in range(i):
            if root(i) == root(j): continue
            tol = max(0.02, 0.08 * min(size(i), size(j)))
            if box_gap(i, j) <= tol and gap(i, j) <= tol: group[root(i)] = root(j)
    groups = {}
    for i in range(len(things)): groups.setdefault(root(i), []).append(i)
    # The rest is measured from the group that holds the ground, or the biggest thing where there is none.
    main = root(max(range(len(things)), key=size)); said = []
    for r, members in groups.items():
        if r == main: continue
        others = [j for j in range(len(things)) if j not in members]
        d, j = min((min(gap(i, k) for i in members[:6]), k) for k in sorted(others, key=lambda k: min(box_gap(i, k) for i in members))[:3])
        if d <= 5 * max(size(i) for i in members): said.append((d, f"{' + '.join(things[i].name for i in members[:4])}{' and more' if len(members) > 4 else ''} ({d:.2f} away from {things[j].name})"))
    return [t for _, t in sorted(said, reverse=True)]

def seen_by_camera(s):
    try: missing = cut_off(s) if s.camera else []
    except Exception: missing = []
    try: loose = loose_parts(s)
    except Exception: loose = []
    try: hid = covered(s) if s.camera else []
    except Exception: hid = []
    try: loose = loose + [f"{t}, SUNK" for t in sunk(s)]
    except Exception: pass
    return missing, loose, hid

def fine_light(s):
    """Real light and glass on the graphics card where there is one, without grain. False when only the processor is there."""
    s.cycles.use_denoising = True; s.cycles.use_adaptive_sampling = True; s.cycles.transmission_bounces = 12; s.cycles.transparent_max_bounces = 16
    s.cycles.caustics_refractive = s.cycles.caustics_reflective = False
    try:
        c = bpy.context.preferences.addons["cycles"].preferences
        for t in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try: c.compute_device_type = t; c.get_devices()
            except Exception: continue
            if any(d.type == t for d in c.devices):
                for d in c.devices: d.use = d.type == t
                s.cycles.device = "GPU"; return True
    except Exception: pass
    s.cycles.device = "CPU"; return False

def op_render_still(a):
    s = bpy.context.scene
    if s.camera is None: raise ValueError("the scene has no camera: add one with the camera op")
    path = os.path.abspath(str(a["output"]))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    s.frame_set(int(a.get("frame", s.frame_start)))
    s.render.image_settings.file_format = "PNG"; s.render.filepath = path
    glass = any(o.type == "MESH" and not o.hide_render and see_through(o) for o in s.objects)
    # A single picture is worth the better light: Cycles, when the graphics card does it in seconds or when glass has to be seen through.
    # EEVEE shows nothing of what stands behind or in glass: a ship in its bottle was simply not there (24 December 2026).
    if s.render.engine == "BLENDER_EEVEE" and (glass or not s.get("engine_asked")):
        s.render.engine = "CYCLES"
        if fine_light(s): s.cycles.samples = 96
        elif glass: s.cycles.samples = 48
        else: s.render.engine = "BLENDER_EEVEE"
    elif s.render.engine == "CYCLES": fine_light(s)
    try: bpy.ops.render.render(write_still=True)
    except RuntimeError as e:
        # The local model may fill the card: then the processor draws it.
        if s.render.engine != "CYCLES" or s.cycles.device != "GPU": raise
        s.cycles.device = "CPU"; s.cycles.samples = min(s.cycles.samples, 48); bpy.ops.render.render(write_still=True)
    out["files"][path] = image_stats(path)
    missing, loose, hid = seen_by_camera(s)
    said = path + (f" ({'Cycles, so that one sees through the glass' if glass else 'Cycles'})" if s.render.engine == "CYCLES" else "")
    if missing: said += f". NOT WHOLE IN THE PICTURE: {', '.join(missing[:12])}. Move the camera back or aim it so that what matters is seen"
    deep = [t[:-6] for t in loose if t.endswith(", SUNK")]; loose = [t for t in loose if not t.endswith(", SUNK")]
    if deep: said += f". SUNK, partly inside what it should sit on: {', '.join(deep[:12])}. {{op: transform, object, on}} lays each of them on the surface"
    if loose: said += f". HANGS IN THE AIR, touches nothing: {'; '.join(loose[:12])}. Right for smoke or a cloud; a part of something has to be moved or made bigger until it touches"
    if hid: said += f". CANNOT BE SEEN, something else is before it: {', '.join(hid[:12])}. Right for a part inside another; what was ordered has to be moved until it shows"
    return said

def op_render_animation(a):
    """Frame by frame into a folder; a frame already on disk is kept, so a rerun after an interruption resumes."""
    s = bpy.context.scene
    if s.camera is None: raise ValueError("the scene has no camera: add one with the camera op")
    folder = os.path.abspath(str(a["output_dir"])); os.makedirs(folder, exist_ok=True)
    s.render.image_settings.file_format = "PNG"
    done = skipped = 0
    for f in range(s.frame_start, s.frame_end + 1):
        path = os.path.join(folder, f"frame_{f:04d}.png")
        if os.path.isfile(path) and os.path.getsize(path) > 0: skipped += 1; continue
        s.frame_set(f); s.render.filepath = path + ".part.png"
        bpy.ops.render.render(write_still=True)
        os.replace(path + ".part.png", path); done += 1
        print(f"PANDESH_FRAME {f}", flush=True)
    first = os.path.join(folder, f"frame_{s.frame_start:04d}.png"); last = os.path.join(folder, f"frame_{s.frame_end:04d}.png")
    out["files"][first] = image_stats(first); out["files"][last] = image_stats(last)
    out["render"] = {"folder": folder, "frame_start": s.frame_start, "frame_end": s.frame_end, "fps": s.render.fps, "rendered": done, "kept": skipped}
    return f"{done} frames rendered, {skipped} kept from an earlier run, in {folder}"

EXPORT = {"glb": lambda p, sel: bpy.ops.export_scene.gltf(filepath=p, export_format="GLB", use_selection=sel),
          "gltf": lambda p, sel: bpy.ops.export_scene.gltf(filepath=p, export_format="GLTF_SEPARATE", use_selection=sel),
          "obj": lambda p, sel: bpy.ops.wm.obj_export(filepath=p, export_selected_objects=sel),
          "fbx": lambda p, sel: bpy.ops.export_scene.fbx(filepath=p, use_selection=sel),
          "stl": lambda p, sel: bpy.ops.wm.stl_export(filepath=p, export_selected_objects=sel)}

def op_export(a):
    fmt = str(a.get("format", "glb")).lower()
    if fmt not in EXPORT: raise ValueError(f"export format: {', '.join(EXPORT)}")
    names = a.get("objects") or []
    if a.get("each"):
        folder = os.path.abspath(str(a["path"])); os.makedirs(folder, exist_ok=True)
        made = []
        for o in [x for x in bpy.data.objects if x.type == "MESH" and (not names or x.name in names)]:
            activate(o); p = os.path.join(folder, f"{o.name}.{fmt}"); EXPORT[fmt](p, True); made.append(p)
        for p in made: out["files"][p] = {"bytes": os.path.getsize(p)}
        return f"{len(made)} {fmt} files in {folder}"
    path = os.path.abspath(str(a["path"])); os.makedirs(os.path.dirname(path), exist_ok=True)
    if names:
        for x in bpy.context.view_layer.objects: x.select_set(x.name in names)
    EXPORT[fmt](path, bool(names))
    out["files"][path] = {"bytes": os.path.getsize(path)}
    return path

def op_import(a):
    path = os.path.abspath(str(a["path"])); ext = os.path.splitext(path)[1].lower()
    before = set(bpy.data.objects.keys())
    if ext in (".glb", ".gltf"): bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".obj": bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".fbx": bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".stl": bpy.ops.wm.stl_import(filepath=path)
    else: raise ValueError(f"cannot import {ext}")
    return f"imported {len(set(bpy.data.objects.keys()) - before)} objects from {os.path.basename(path)}"

OPS = {k[3:]: v for k, v in globals().items() if k.startswith("op_")}

class Asked(dict):
    """The fields of one operation, and which of them were read: what an op does not know is told, never dropped in silence."""
    def __init__(self, a): super().__init__(a); self.read = {"op", "videoDefaulted"}
    def get(self, k, d=None): self.read.add(k); return super().get(k, d)
    def __getitem__(self, k): self.read.add(k); return super().__getitem__(k)
    def unread(self): return [k for k, v in self.items() if k not in self.read and v not in (None, "", False) and v != [] and v != {}]

def inspect_scene():
    s = bpy.context.scene
    objs = []
    for o in bpy.data.objects:
        e = {"name": o.name, "type": o.type, "location": [round(x, 3) for x in o.location], "dimensions": [round(x, 3) for x in o.dimensions]}
        if o.type == "MESH":
            e["vertices"] = len(o.data.vertices); e["faces"] = len(o.data.polygons)
            mats = []
            for m in o.data.materials:
                if m is None: continue
                info = {"name": m.name}
                if m.use_nodes:
                    bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                    if bsdf: info["base_color"] = [round(x, 3) for x in bsdf.inputs["Base Color"].default_value[:3]]
                    imgs = [n.image for n in m.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
                    if imgs: info["textures"] = [{"name": i.name, "size": list(i.size), "packed": bool(i.packed_file)} for i in imgs]
                mats.append(info)
            e["materials"] = mats
            e["uv"] = bool(o.data.uv_layers)
        ad = o.animation_data
        if ad and ad.action:
            act = ad.action
            fcs = list(act.fcurves) if hasattr(act, "fcurves") else [fc for layer in act.layers for strip in layer.strips for bag in strip.channelbags for fc in bag.fcurves]
            frames = sorted({int(k.co[0]) for fc in fcs for k in fc.keyframe_points})
            e["keyframes"] = frames[:50]
        if o.constraints: e["constraints"] = [c.type for c in o.constraints]
        if o.parent: e["parent"] = o.parent.name
        objs.append(e)
    missing, loose, hid = seen_by_camera(s) if req.get("measure") else ([], [], [])
    return {"objects": objs, "not_whole": missing[:12], "loose": [t for t in loose if not t.endswith(", SUNK")][:12], "sunk": [t[:-6] for t in loose if t.endswith(", SUNK")][:12], "covered": hid[:12], "camera": s.camera.name if s.camera else None, "frame_start": s.frame_start, "frame_end": s.frame_end,
            "fps": s.render.fps, "engine": s.render.engine, "resolution": [s.render.resolution_x, s.render.resolution_y],
            "file": bpy.data.filepath or None}

try:
    if req.get("open"):
        bpy.ops.wm.open_mainfile(filepath=os.path.abspath(req["open"]))
    saved_early = False
    for i, a in enumerate(req.get("ops") or []):
        name = str(a.get("op", ""))
        fn = OPS.get(name)
        # The project is on disk before anything long runs: an interrupted render resumes from it (frames on disk are kept).
        if name in ("render_still", "render_animation", "export") and req.get("save") and not saved_early and out["ok"]:
            p = os.path.abspath(req["save"]); os.makedirs(os.path.dirname(p), exist_ok=True)
            bpy.ops.wm.save_as_mainfile(filepath=p, compress=False); saved_early = True
        if fn is None:
            out["ops"].append({"op": name, "ok": False, "detail": f"unknown op (use {', '.join(sorted(OPS))})"}); out["ok"] = False; break
        try:
            asked = Asked(a); said = fn(asked); lost = asked.unread()
            out["ops"].append({"op": name, "ok": True, "detail": f"{said}. NOT USED, {name} has no such field here: {', '.join(lost)}" if lost else said})
        except Exception as e:
            out["ops"].append({"op": name, "ok": False, "detail": f"{type(e).__name__}: {e}"}); out["ok"] = False; break
    if out["ok"] and req.get("save"):
        p = os.path.abspath(req["save"]); os.makedirs(os.path.dirname(p), exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=p, compress=False)
        out["saved"] = p
    if req.get("inspect", True): out["scene"] = inspect_scene()
except Exception as e:
    out["ok"] = False; out["error"] = f"{type(e).__name__}: {e}\n{traceback.format_exc()[-800:]}"
json.dump(out, open(RES, "w", encoding="utf-8"), indent=1)
`;
