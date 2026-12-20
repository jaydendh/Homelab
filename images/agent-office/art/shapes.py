# Shapes and furniture for the office rooms. Used by rooms.py inside Blender.
# A room: x to the right, y from the front (0) to the back wall (3), z up, in metres. The corridor is y -2 to 0.
import math
import random

import bmesh
import bpy
from mathutils import Vector

W, D, H, HALL_D, LIFT_W = 3.6, 3.0, 2.28, 2.0, 1.2
WARM, FIRE, SOFT, MOON = (1.0, 0.66, 0.36), (1.0, 0.42, 0.14), (1.0, 0.80, 0.60), (0.55, 0.68, 1.0)
PLAIN, WALL, RUG, GLOW, BLINK, ALWAYS = 0, 40, 80, 120, 160, 200     # what the page does with a spot

made, mats, info = [], {}, {}

# ---------- materials and shapes ----------


def linear(color):
    parts = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in parts] + [1]


def mat(color, code=PLAIN):
    key = f"{color} {code}"
    if key not in mats:
        m = bpy.data.materials.new(key)
        m.use_nodes = True
        p = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED").inputs
        p["Base Color"].default_value = linear({WALL: "#b9aa98", RUG: "#a08070"}.get(code, color))
        p["Roughness"].default_value = 1.0
        p["Specular IOR Level"].default_value = 0.0
        mats[key] = m
    return mats[key]


def add(mesh, material, at=(0, 0, 0), rot=(0, 0, 0), smooth=True):
    o = bpy.data.objects.new("thing", mesh)
    bpy.context.scene.collection.objects.link(o)
    mesh.materials.append(material)
    if smooth:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    o.location, o.rotation_euler = at, rot
    made.append(o)
    return o


def finish(bm, material, at=(0, 0, 0), rot=(0, 0, 0), smooth=True):
    me = bpy.data.meshes.new("shape")
    bm.to_mesh(me)
    bm.free()
    return add(me, material, at, rot, smooth)


def box(at, size, material, r=0.02, rot=(0, 0, 0)):
    """A box with round edges. `at` is the middle of its bottom."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], (v.co.z + 0.5) * size[2]))
    r = min(r, min(size) * 0.45)
    if r > 0.004:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=r, segments=2 if r > 0.015 else 1, profile=0.5, affect="EDGES")
    return finish(bm, material, at, rot, r > 0.015)


def ball(at, size, material, rot=(0, 0, 0)):
    size = (size,) * 3 if isinstance(size, (int, float)) else size
    u, v = (22, 14) if max(size) > 0.2 else (14, 9) if max(size) > 0.06 else (8, 5)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1)
    for q in bm.verts:
        q.co = Vector((q.co.x * size[0], q.co.y * size[1], q.co.z * size[2]))
    return finish(bm, material, at, rot)


def tube(a, b, r, material, r2=None, n=12, caps=True):
    a, b = Vector(a), Vector(b)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, segments=n, radius1=r, radius2=r if r2 is None else r2, depth=(b - a).length)
    return finish(bm, material, (a + b) / 2, (b - a).to_track_quat("Z", "Y").to_euler())


def lathe(at, outline, material, n=18):
    """Turns an outline of (radius, height) around: pots, lamp shades, mugs."""
    bm = bmesh.new()
    rings = [[bm.verts.new((math.cos(k * math.tau / n) * r, math.sin(k * math.tau / n) * r, z)) for k in range(n)] for r, z in outline]
    for low, high in zip(rings, rings[1:]):
        for k in range(n):
            bm.faces.new((low[k], low[(k + 1) % n], high[(k + 1) % n], high[k]))
    return finish(bm, material, at)


def slab(outline, x, thick, material):
    """A wall standing across x, cut to an outline of (y, z)."""
    bm = bmesh.new()
    a, b = ([bm.verts.new((x + dx, y, z)) for y, z in outline] for dx in (-thick / 2, thick / 2))
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    for k in range(len(outline)):
        j = (k + 1) % len(outline)
        bm.faces.new((a[j], a[k], b[k], b[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    return finish(bm, material, smooth=False)


# ---------- light ----------


def lamp(at, watts, color=WARM, size=0.09, halo=0.5, seen=True):
    light = bpy.data.lights.new("lamp", "POINT")
    light.energy, light.color, light.shadow_soft_size = watts, color, size
    o = bpy.data.objects.new("lamp", light)
    o.location = at
    bpy.context.scene.collection.objects.link(o)
    o["on"] = 1
    if seen:
        info.setdefault("halos", []).append([*at, halo, 1 if color is FIRE else 0])


def panel(at, size, watts, color, aim=(0, 0, 0), on=1):
    """A soft flat light. on=2 stays on when the office is dark (the moon)."""
    light = bpy.data.lights.new("panel", "AREA")
    light.shape, light.size, light.size_y, light.energy, light.color = "RECTANGLE", *size, watts, color
    o = bpy.data.objects.new("panel", light)
    o.location, o.rotation_euler = at, aim
    bpy.context.scene.collection.objects.link(o)
    o["on"] = on


# ---------- things ----------
WOOD, DARK, HONEY, CREAM, BRASS = "#8a5a36", "#5b3a24", "#b57b48", "#f3e6cf", "#c9973f"
BOOKS = ["#b5483a", "#3f6f8f", "#d9a13b", "#4f7f55", "#8a5a86", "#e6d7bb", "#2f4a5c", "#c76b45"]
LEAVES = ["#4c8a50", "#3a7346", "#6aa35c"]
HILLS = ["#e9c79a", "#7f9a78", "#51745c", "#e0734a"]


def bulbs(x0, x1, y, z, sag=0.1, n=9):
    """Fairy lights on a string."""
    spots = [(x0 + (x1 - x0) * k / n, y, z - sag * math.sin(math.pi * ((k / n * 2) % 1))) for k in range(n + 1)]
    for a, b in zip(spots, spots[1:]):
        tube(a, b, 0.005, mat("#4a3a2c"), n=4, caps=False)
    for x, yy, zz in spots:
        ball((x, yy, zz - 0.03), (0.022, 0.022, 0.03), mat("#ffd58a", GLOW))


def plant(x, y, size=1.0, pot="#c8703f"):
    s = size
    lathe((x, y, 0.02), [(0.0, 0), (0.12 * s, 0), (0.165 * s, 0.24 * s), (0.15 * s, 0.24 * s), (0.13 * s, 0.2 * s), (0.0, 0.2 * s)], mat(pot), 16)
    for k in range(13):
        a, lean = k * 2.4, 0.25 + 0.75 * (k % 4) / 3
        ball((x + math.cos(a) * lean * 0.25 * s, y + math.sin(a) * lean * 0.25 * s, (0.5 + 0.12 * (k % 3) - 0.06 * lean) * s),
             (0.085 * s, 0.03 * s, 0.23 * s), mat(LEAVES[k % 3]), (0, lean * 0.9, a))


def small_plant(x, y, z, pot=CREAM):
    lathe((x, y, z), [(0.0, 0), (0.045, 0), (0.06, 0.09), (0.0, 0.085)], mat(pot), 12)
    for k in range(7):
        a = k * 2.4
        ball((x + math.cos(a) * 0.05, y + math.sin(a) * 0.05, z + 0.14 + 0.02 * (k % 3)), (0.035, 0.014, 0.075), mat(LEAVES[k % 3]), (0, 0.6, a))


def mug(x, y, z, color="#e2574c"):
    lathe((x, y, z), [(0.0, 0), (0.042, 0), (0.048, 0.1), (0.04, 0.1), (0.038, 0.08), (0.0, 0.08)], mat(color), 12)
    tube((x + 0.045, y, z + 0.075), (x + 0.078, y, z + 0.05), 0.01, mat(color), n=6)


def books(x0, x1, y, z, high=0.3, gap=0.12):
    x = x0
    while x < x1 - 0.05:
        w, h = random.uniform(0.035, 0.075), random.uniform(0.68, 0.96) * high
        if x + w > x1:
            break
        if random.random() > gap:
            box((x + w / 2, y - random.uniform(0, 0.02), z), (w * 0.93, 0.17, h), mat(random.choice(BOOKS)), 0.006)
        x += w


def shelf_case(x, w, z=0.0, rows=3, step=0.4, y=D, wood=WOOD):
    h = rows * step + 0.05
    box((x, y - 0.02, z), (w, 0.03, h), mat(DARK), 0)
    for s in (-1, 1):
        box((x + s * (w / 2 - 0.02), y - 0.14, z), (0.045, 0.28, h), mat(wood), 0.008)
    for r in range(rows + 1):
        box((x, y - 0.14, z + r * step), (w, 0.28, 0.04), mat(wood), 0.008)
    for r in range(rows):
        a, b, zz, kind = x - w / 2 + 0.06, x + w / 2 - 0.06, z + r * step + 0.04, random.random()
        if kind < 0.28 and w > 0.8:
            books(a, x - 0.04, y - 0.15, zz, step * 0.8)
            small_plant(x + w * 0.2, y - 0.16, zz)
        elif kind < 0.42 and w > 0.8:
            books(x + 0.05, b, y - 0.15, zz, step * 0.8)
            ball((x - w * 0.22, y - 0.16, zz + 0.08), 0.08, mat(random.choice(["#d9a13b", "#b5483a", "#6f9aa8"])))
        else:
            books(a, b, y - 0.15, zz, step * 0.8)


def curtains(x, w, z0, z1, color):
    for s in (-1, 1):
        for k in range(5):
            xx, yy = x + s * (w / 2 + 0.16 - k * 0.055), D - 0.08 - 0.015 * (k % 2)
            tube((xx, yy, z0), (xx, yy, z1), 0.037, mat(color), n=8)
        ball((x + s * (w / 2 + 0.28), D - 0.085, z1 + 0.02), 0.032, mat(BRASS))
    tube((x - w / 2 - 0.27, D - 0.085, z1 + 0.02), (x + w / 2 + 0.27, D - 0.085, z1 + 0.02), 0.016, mat(BRASS), n=8)


def window(x, w=1.2, z=1.0, h=0.95, drapes="#b5563f"):
    """The page draws what is outside: night or day."""
    frame = mat(CREAM)
    info.setdefault("windows", []).append([x, D - 0.045, z + h / 2, w, h])
    box((x, D - 0.02, z), (w, 0.03, h), mat("#223055"), 0)
    for dx in (-w / 2, w / 2):
        box((x + dx, D - 0.05, z - 0.03), (0.06, 0.09, h + 0.06), frame, 0.01)
    box((x, D - 0.055, z), (0.035, 0.05, h), frame, 0.008)
    box((x, D - 0.055, z + h * 0.52), (w, 0.05, 0.035), frame, 0.008)
    box((x, D - 0.05, z + h), (w + 0.06, 0.09, 0.06), frame, 0.01)
    box((x, D - 0.09, z - 0.06), (w + 0.2, 0.18, 0.05), frame, 0.012)
    small_plant(x - w * 0.3, D - 0.11, z - 0.01, "#c8703f")
    if drapes:
        curtains(x, w, z - 0.3, z + h + 0.1, drapes)
    panel((x, D - 0.14, z + h / 2), (w, h), 5, MOON, (math.radians(-90), 0, 0), on=2)


def picture(x, z, w, h, colors=HILLS, frame=HONEY):
    box((x, D - 0.02, z), (w + 0.07, 0.035, h + 0.07), mat(frame), 0.01)
    box((x, D - 0.042, z + 0.035), (w, 0.012, h), mat(colors[0]), 0)
    for k, color in enumerate(colors[1:-1]):      # hills and a sun
        box((x, D - 0.05 - k * 0.003, z + 0.035), (w, 0.008, h * (0.5 - 0.2 * k)), mat(color), 0)
    if len(colors) > 1:
        ball((x + w * 0.22, D - 0.052, z + h * 0.78), (w * 0.1, 0.008, w * 0.1), mat(colors[-1]))


def floor_lamp(x, y, watts=26):
    lathe((x, y, 0), [(0.0, 0.03), (0.13, 0.03), (0.14, 0.0)], mat(BRASS), 16)
    tube((x, y, 0.02), (x, y, 1.42), 0.014, mat(BRASS), n=8)
    lathe((x, y, 1.3), [(0.2, 0.0), (0.13, 0.28)], mat("#ffd9a0", GLOW), 20)
    lamp((x, y, 1.36), watts, halo=1.0)


def desk_lamp(x, y, z, shade="#ffcf8a", watts=8):
    lathe((x, y, z), [(0.0, 0.025), (0.07, 0.025), (0.075, 0.0)], mat(BRASS), 14)
    tube((x, y, z), (x + 0.03, y, z + 0.3), 0.01, mat(BRASS), n=6)
    lathe((x + 0.04, y, z + 0.27), [(0.115, 0.0), (0.06, 0.13), (0.0, 0.135)], mat(shade, GLOW), 16)
    lamp((x + 0.04, y - 0.02, z + 0.25), watts, size=0.05, halo=0.55)


def hanging_lamp(x, y, z, r, watts, halo):
    tube((x, y, z + r * 0.6), (x, y, 2.6), 0.008, mat(DARK), n=5)
    lathe((x, y, z), [(r, 0.0), (r * 0.74, r * 0.45), (r * 0.2, r * 0.75), (0.0, r * 0.75)], mat("#ffcf8a", GLOW), 22)
    lamp((x, y, z - 0.05), watts, halo=halo)


def rug(x, y, rx, ry, round_=True, code=RUG, color="#a08070"):
    cream, own = mat(CREAM), mat(color, code)
    if round_:
        for k, (s, m) in enumerate([(1.0, cream), (0.93, own), (0.66, cream), (0.62, own)]):
            tube((x, y, 0.0), (x, y, 0.016 + 0.004 * k), 1, m, n=40).scale = (rx * s, ry * s, 1)
    else:
        box((x, y, 0), (rx * 2, ry * 2, 0.018), cream, 0.008)
        box((x, y, 0), (rx * 2 - 0.14, ry * 2 - 0.02, 0.022), own, 0.008)
        for s in (-1, 1):
            box((x + s * (rx - 0.28), y, 0), (0.05, ry * 2 - 0.03, 0.026), cream, 0)


def put_desk(x, y):
    """A wooden desk. The screen looks at the chair on its left and at us; the page draws what is on it."""
    top, leg = mat(HONEY), mat(DARK)
    box((x, y, 0.6), (1.7, 0.82, 0.06), top, 0.025)
    for sx in (-0.77, 0.77):
        for sy in (-0.33, 0.33):
            tube((x + sx, y + sy, 0.0), (x + sx * 0.97, y + sy * 0.97, 0.6), 0.024, leg, 0.034, 10)
    box((x + 0.48, y, 0.13), (0.5, 0.68, 0.46), mat(WOOD), 0.02)
    for k in range(2):
        box((x + 0.48, y - 0.345, 0.18 + k * 0.2), (0.42, 0.02, 0.17), mat(HONEY), 0.008)
        ball((x + 0.48, y - 0.365, 0.265 + k * 0.2), (0.026, 0.016, 0.018), mat(BRASS))
    a, mx, my = math.radians(-32), x + 0.4, y + 0.1

    def put(dy, z, size, m, r=0.01):
        box((mx + dy * math.sin(a), my - dy * math.cos(a), z), size, m, r, (0, 0, a))

    put(0, 0.66, (0.3, 0.2, 0.02), leg)
    put(-0.04, 0.67, (0.06, 0.04, 0.2), leg)
    put(0, 0.83, (0.86, 0.05, 0.56), mat("#2b2320"), 0.02)
    info["screen"] = [mx + 0.03 * math.sin(a), my - 0.03 * math.cos(a), 1.11, 0.79, 0.49, -32]
    panel((mx + 0.1 * math.sin(a), my - 0.1 * math.cos(a), 1.1), (0.7, 0.45), 1.6, (0.75, 0.85, 1.0), (math.radians(90), 0, a))
    box((x - 0.4, y - 0.05, 0.66), (0.17, 0.46, 0.022), mat("#efe6d6"), 0.008, (0, 0, math.radians(8)))
    for k in range(3):
        box((x - 0.45 + k * 0.05, y - 0.05, 0.68), (0.036, 0.4, 0.01), mat("#cbbca3"), 0.003, (0, 0, math.radians(8)))


def turned(x, y, heading):
    a = math.radians(heading)
    return a, lambda dx, dy, z: (x + dx * math.cos(a) - dy * math.sin(a), y + dx * math.sin(a) + dy * math.cos(a), z)


def swivel(x, y, heading, color="#7a4a38"):
    a, at = turned(x, y, heading)
    box(at(0, 0.02, 0.2), (0.5, 0.48, 0.11), mat(color), 0.05, (0, 0, a))
    box(at(0, 0.27, 0.3), (0.48, 0.11, 0.56), mat(color), 0.05, (0, 0, a))
    tube(at(0, 0.02, 0.05), at(0, 0.02, 0.2), 0.03, mat(BRASS), n=8)
    for k in range(5):
        b = k * math.tau / 5
        tube(at(0, 0.02, 0.06), at(math.cos(b) * 0.24, 0.02 + math.sin(b) * 0.24, 0.03), 0.02, mat(DARK), n=6)


def armchair(x, y, heading, color="#a6523c"):
    a, at = turned(x, y, heading)

    def part(dx, dy, z, size, r=0.07, m=None):
        box(at(dx, dy, z), size, m or mat(color), r, (0, 0, a))

    part(0, 0, 0.1, (0.82, 0.74, 0.2))
    part(0, -0.03, 0.24, (0.56, 0.62, 0.13), 0.06)
    part(0, 0.31, 0.12, (0.8, 0.2, 0.82), 0.09)
    for s in (-1, 1):
        part(s * 0.35, -0.02, 0.1, (0.16, 0.7, 0.46))
        for t in (-1, 1):
            part(s * 0.33, t * 0.28, 0.0, (0.05, 0.05, 0.12), 0, mat(DARK))


def sofa(x, y, w, color):
    c = mat(color)
    box((x, y, 0.1), (w, 0.8, 0.2), c, 0.06)
    for s in (-1, 1):
        box((x + s * (w / 4 - 0.02), y - 0.04, 0.24), (w / 2 - 0.1, 0.66, 0.15), c, 0.06)
        box((x + s * (w / 4 - 0.02), y + 0.26, 0.34), (w / 2 - 0.1, 0.2, 0.46), c, 0.08)
        box((x + s * (w / 2 - 0.06), y - 0.01, 0.1), (0.18, 0.8, 0.46), c, 0.08)
    box((x, y + 0.34, 0.12), (w, 0.16, 0.66), c, 0.07)
    box((x - w * 0.28, y + 0.12, 0.4), (0.36, 0.13, 0.34), mat("#e0a458"), 0.06, (math.radians(-18), 0, 0.2))
    box((x + w * 0.3, y + 0.12, 0.4), (0.34, 0.13, 0.32), mat("#6f8a6a"), 0.06, (math.radians(-18), 0, -0.25))


def cat(x, y, z):
    fur, dark = mat("#e09a4e"), mat("#b9702f")
    ball((x, y, z + 0.1), (0.2, 0.15, 0.11), fur)
    ball((x - 0.15, y - 0.07, z + 0.12), (0.09, 0.085, 0.08), fur)
    for s in (-1, 1):
        tube((x - 0.15 + s * 0.045, y - 0.06, z + 0.18), (x - 0.15 + s * 0.055, y - 0.06, z + 0.24), 0.028, dark, 0.004, 6)
    for k in range(7):
        a = 0.2 + k * 0.36
        ball((x + 0.02 + math.cos(a) * 0.2, y - 0.02 - math.sin(a) * 0.15, z + 0.04), 0.035, dark if k % 2 else fur)
    for k in range(3):
        ball((x - 0.02 + k * 0.07, y, z + 0.175 - 0.01 * k), (0.018, 0.1, 0.03), dark)


def side_table(x, y, r=0.18):
    tube((x, y, 0), (x, y, 0.4), 0.02, mat(DARK), n=8)
    lathe((x, y, 0.4), [(0.0, 0), (r, 0), (r, 0.03), (0.0, 0.03)], mat(HONEY))


# ---------- the shell of a room ----------
SIDE = [(0, -0.1), (D, -0.1), (D, H), (1.9, H), (0, 1.12)]
SIDE_TOP = [(0.0, 1.1), (1.9, H - 0.02), (D, H - 0.02), (D, H + 0.03), (1.88, H + 0.03), (-0.02, 1.14)]


def shell(w, lamps=True, open_front=False, strings=True, floor=("#a8744a", "#b07c50", "#9f6c44")):
    for k in range(8):                                        # wooden floor
        box((w / 2, (k + 0.5) * D / 8, -0.1), (w, D / 8 * 0.985, 0.1), mat(floor[k % len(floor)]), 0.004)
    box((w / 2, D + 0.03, -0.1), (w, 0.06, H + 0.1), mat("#cbb79c", WALL), 0)
    panels, count = mat("#9a6a43"), round(w / 0.36)           # wood up to the hip
    box((w / 2, D - 0.008, 0), (w, 0.02, 0.8), panels, 0)
    for k in range(count):
        box(((k + 0.5) * w / count, D - 0.022, 0.16), (w / count - 0.07, 0.014, 0.54), mat("#a87549"), 0.006)
    box((w / 2, D - 0.025, 0), (w, 0.045, 0.1), mat(WOOD), 0.008)
    box((w / 2, D - 0.03, 0.78), (w, 0.06, 0.045), mat(WOOD), 0.01)
    for s, x in ((1, 0.025), (-1, w - 0.025)):
        slab(SIDE, x, 0.05, mat("#cbb79c", WALL))
        slab([(0.02, 0), (D, 0), (D, 0.8), (0.02, 0.8)], x + s * 0.03, 0.014, panels)
        slab([(0.0, 0.78), (D, 0.78), (D, 0.825), (0.0, 0.825)], x + s * 0.037, 0.03, mat(WOOD))
        slab(SIDE_TOP, x, 0.07, mat(WOOD))
    box((w / 2, D + 0.02, H - 0.02), (w, 0.1, 0.05), mat(WOOD), 0.01)
    if strings:
        for k in range(round(w / W)):
            bulbs(k * W + 0.08, (k + 1) * W - 0.08, D - 0.07, H - 0.06)
        lamp((w / 2, D - 0.35, H - 0.1), 5 * w / W, WARM, 0.3, seen=False)
    if open_front:                                            # a low wooden front with glass, the doorway on the right
        box((1.31, 0.03, 0), (2.5, 0.05, 0.3), mat(WOOD), 0.012)
        for k in range(5):
            box((0.31 + k * 0.5, 0.0, 0.06), (0.42, 0.02, 0.18), mat(HONEY), 0.006)
        box((1.31, 0.03, 0.62), (2.54, 0.07, 0.045), mat(HONEY), 0.012)
        for x in (0.08, 1.31, 2.55):
            box((x, 0.03, 0), (0.06, 0.07, 0.66), mat(HONEY), 0.012)
        info["glass"] = [1.31, 0.03, 0.46, 2.44, 0.32]
    if lamps:
        panel((w / 2, 1.1, 3.4), (w * 0.8, 2.2), 62 * w / W, SOFT)
    panel((w / 2, -2.6, 1.7), (w, 1.6), 26 * w / W, SOFT, (math.radians(80), 0, 0))      # from the corridor, so that the front is not dark
    for x in (0.03, w - 0.03):                                # wooden posts at the front end of the walls
        box((x, 0.0, 0), (0.075, 0.07, 1.13), mat(WOOD), 0.01)
