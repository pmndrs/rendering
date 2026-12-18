# The dollhouse on its pedestal: a 1:40 Sponza, cut down its long axis so that one half swings open on hinges.
#
#   blender -b --factory-startup -P atrium/tools/dollhouse.py -- sponza/dist/light/scene2 atrium/public/props/dollhouse.glb [--preview atrium/tools/dollhouse-preview]
#
# Run from the repository root. Reads the merged building of sponza/src/light/prepare.ts and only reads it.
# Built from the real geometry: the base colour is sampled from the textures onto each triangle, the building is welded,
# cut in two along the court's axis, each half is simplified twice, and how open each point is to the sky is
# multiplied into its colour, so the arcades are dim and the court is bright without any light in the page.
# Takes about two minutes. Pictures, with --preview, are Workbench only, so the GPU can stay on a bake.
#
# Out, y up, metres, origin on the floor under the middle of the pedestal, long axis along x as in the building:
#   pedestal                          a round carved stone table. No texture of its own: its UVs are at the building's scale for
#                                     stones_01_tile, and its material is named after that texture
#   house_fixed > house_fixed_lod0..1 the half on the +z side
#   house_door  > house_door_lod0..1  the half on the -z side. Both parent nodes sit on the hinge, a vertical line at the
#                                     fountain (-x) end of the cut, and are already turned 30 degrees each way from it,
#                                     so the house stands open towards +x, the entrance
# The house is one material with the colour in COLOR_0 (linear): stone, the wooden frame and the brass hinges alike.
import bpy, bmesh, json, math, os, sys, time
import numpy as np
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
scene_dir, out = map(os.path.abspath, argv[:2])
preview = os.path.abspath(argv[argv.index('--preview') + 1]) if '--preview' in argv else None
started = time.time()
def say(*a): print(f'[{time.time() - started:6.1f}s]', *a, flush=True)

SCALE = 1 / 40
# Triangles for both halves together, frames and hinges included.
LODS = {'lod0': 30000, 'lod1': 8000}
# A round stone table, low enough to look down into the house, wide enough for the house standing open on it:
# both halves turned OPEN degrees from the hinge, like a book stood on end. It stays that way; nothing swings.
PEDESTAL_HEIGHT, RADIUS, OPEN = 0.85, 0.82, 30
# The blank outer walls are left out, so the house is its rooms and arcades from every side. --shell keeps them.
SHELL = '--shell' in argv
BOARD, MARGIN = 0.012, 0.012
WOOD, BRASS = (0.30, 0.15, 0.06), (0.55, 0.38, 0.12)
# Left out: cloth, ivy (none in this file), lamp glass and bulbs, window glass, the dirt film, and the metal work
# (curtain rods, chains, lamp arms), which at 1:40 is thinner than a hair and only leaves shards.
SKIP = ('cloth_', 'dirt_decal', 'lamp_glass', 'light_bulb', 'glass', 'metal_door')

gltf = json.load(open(os.path.join(scene_dir, 'scene.gltf')))
data = open(os.path.join(scene_dir, gltf['buffers'][0]['uri']), 'rb').read()
info = json.load(open(os.path.join(scene_dir, 'bake.json')))
def accessor(i):
    a = gltf['accessors'][i]; v = gltf['bufferViews'][a['bufferView']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    x = np.frombuffer(data, {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']], a['count'] * n, v.get('byteOffset', 0) + a.get('byteOffset', 0))
    return x.reshape(-1, n) if n > 1 else x

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# Textures as small linear images: a triangle at 1:40 shows its texture's colour, not its pattern.
textures = {}
def texture(path, size=32):
    if path not in textures:
        image = bpy.data.images.load(os.path.join(scene_dir, path))
        w, h = image.size; px = np.empty(w * h * 4, np.float32); image.pixels.foreach_get(px)
        px = px.reshape(h, w, 4)[:, :, :3]
        # Blender hands over the stored sRGB values; average light, not code values.
        px = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
        textures[path] = px.reshape(size, h // size, size, w // size, 3).mean((1, 3))
        bpy.data.images.remove(image)
    return textures[path]

# Points spread over a triangle, so a large one averages many texels rather than landing on one,
# pulled in from the edges, where the next part of an atlas begins.
g = np.linspace(0, 1, 6)
bary = (np.array([(a, b, 1 - a - b) for a in g for b in g if a + b <= 1 + 1e-9]) + 1 / 3) / 2

positions, triangles, colours, base = [], [], [], 0
for mesh in gltf['meshes']:
    for p in mesh['primitives']:
        name = gltf['materials'][p['material']]['name']
        if name.startswith(SKIP): continue
        P = accessor(p['attributes']['POSITION']).astype(np.float64)
        U = accessor(p['attributes']['TEXCOORD_0']).astype(np.float64)
        I = accessor(p['indices']).reshape(-1, 3).astype(np.int64)
        spec = info['colours'].get(name.split('__')[0]) or info['colours'].get(name, {})
        factor = np.array(spec.get('factor', [1, 1, 1, 1])[:3])
        if spec.get('png'):
            t = texture(spec['png']); s = t.shape[0]
            uv = np.einsum('kj,tjc->tkc', bary, U[I])
            # glTF counts v from the top, the image rows from the bottom. Wrap: floors and walls tile.
            col = np.floor(np.mod(uv[..., 0], 1) * s).astype(int) % s
            row = np.floor(np.mod(1 - uv[..., 1], 1) * s).astype(int) % s
            c = t[row, col].mean(1) * factor
        else:
            c = np.tile(factor, (len(I), 1))
        if name == 'stones_01_tile':
            # How many metres one repeat of this texture covers on the building, for the pedestal's UVs.
            T, W = P[I], U[I]
            area3 = np.linalg.norm(np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]), axis=1)
            e1, e2 = W[:, 1] - W[:, 0], W[:, 2] - W[:, 0]; area2 = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0])
            ok = area2 > 1e-8
            stone_scale = float(np.median(np.sqrt(area3[ok] / area2[ok])))
            stone_colour = texture(spec['png']).mean((0, 1))
        positions.append(P); triangles.append(I + base); colours.append(c); base += len(P)
P, I, C = np.concatenate(positions), np.concatenate(triangles), np.concatenate(colours)
say('read', len(I), 'triangles; stones_01_tile repeats every', round(stone_scale, 3), 'm')

# Weld: the merged file splits vertices along every UV seam and between materials, and a simplifier
# treats each split as an edge of the surface that it must keep.
_, first, remap = np.unique(np.round(P / 0.003).astype(np.int64), axis=0, return_index=True, return_inverse=True)
P, I = P[first], remap.reshape(-1)[I]
keep = (I[:, 0] != I[:, 1]) & (I[:, 1] != I[:, 2]) & (I[:, 0] != I[:, 2])
I, C = I[keep], C[keep]
_, unique = np.unique(np.sort(I, 1), axis=0, return_index=True)
I, C = I[np.sort(unique)], C[np.sort(unique)]

def components(n, I):
    label = np.arange(n)
    a = np.concatenate([I[:, 0], I[:, 1], I[:, 2]]); b = np.concatenate([I[:, 1], I[:, 2], I[:, 0]])
    while True:
        m = np.minimum(label[a], label[b])
        before = label.copy(); np.minimum.at(label, a, m); np.minimum.at(label, b, m)
        label = label[label]
        if np.array_equal(label, before): return label
def extent(P, I):
    """The size of the connected piece each triangle belongs to."""
    label = components(len(P), I)
    lo = np.full((len(P), 3), np.inf); hi = np.full((len(P), 3), -np.inf)
    np.minimum.at(lo, label, P); np.maximum.at(hi, label, P)
    return np.linalg.norm(hi - lo, axis=1)[label[I[:, 0]]]
# Pieces small all over vanish at 1:40 and only come back from the simplifier as shards.
big = extent(P, I) > 0.45
I, C = I[big], C[big]
say('welded to', len(P), 'points,', len(I), 'triangles after dropping small pieces')

# Where the house goes: the building's middle along x over the pedestal's middle, its cut (the court's axis, z = 0)
# along the pedestal's long middle line, its lowest point on a wooden base board on the pedestal top.
used = np.unique(I)
gmin, gmax = P[used].min(0), P[used].max(0)
centre_x = (gmin[0] + gmax[0]) / 2
floor_z = PEDESTAL_HEIGHT + BOARD
def place(p):  # glTF building metres to Blender model metres, z up; Blender's -y is glTF's +z
    return np.stack([(p[:, 0] - centre_x) * SCALE, -p[:, 2] * SCALE, (p[:, 1] - gmin[1]) * SCALE + floor_z], 1)
Pm = place(P)
if not SHELL:
    # The outer walls are blank sheets that hide everything. A wall is one of them when, looking the way it faces,
    # away from the middle of the building, there is nothing more of the building to meet. Floors and roofs stay.
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromPolygons(Pm.tolist(), I.tolist(), all_triangles=True)
    T = Pm[I]; middle = T.mean(1)
    normal = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); normal /= np.maximum(np.linalg.norm(normal, axis=1), 1e-12)[:, None]
    keep = np.ones(len(I), bool)
    for i in np.flatnonzero(np.abs(normal[:, 2]) < 0.35):
        axis = 0 if abs(normal[i, 0]) > abs(normal[i, 1]) else 1
        away = Vector((0, 0, 0)); away[axis] = 1 if middle[i, axis] > 0 else -1
        keep[i] = tree.ray_cast(Vector(middle[i]) + away * 0.002, away)[0] is not None
    # The flat lids that ran from the roof out to those walls go with them: level, near the top, open sky above.
    top = Pm[:, 2].max()
    for i in np.flatnonzero((np.abs(normal[:, 2]) > 0.9) & (middle[:, 2] > floor_z + (top - floor_z) * 0.7)):
        keep[i] = tree.ray_cast(Vector(middle[i]) + Vector((0, 0, 0.002)), Vector((0, 0, 1)))[0] is not None
    say('left out', (~keep).sum(), 'triangles of outer wall')
    I, C = I[keep], C[keep]; used = np.unique(I)
lo, hi = Pm[used].min(0), Pm[used].max(0)
# The hinge: a vertical line at the fountain end of the cut, flush with the end wall, so that neither half's
# board reaches past it and the door clears the fixed half at every angle.
HINGE = Vector((lo[0], 0.0, PEDESTAL_HEIGHT))
say('house', np.round(hi - lo, 3), 'm; x', np.round([lo[0], hi[0]], 3), 'y', np.round([lo[1], hi[1]], 3), 'top', round(hi[2], 3))

def new_mesh(name, V, F, corner_colours=None):
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(V)); me.vertices.foreach_set('co', np.asarray(V, np.float32).ravel())
    F = np.asarray(F, np.int64)
    me.loops.add(F.size); me.loops.foreach_set('vertex_index', F.astype(np.int32).ravel())
    me.polygons.add(len(F)); me.polygons.foreach_set('loop_start', np.arange(0, F.size, F.shape[1], dtype=np.int32))
    if corner_colours is not None:
        a = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER')
        rgba = np.concatenate([corner_colours, np.ones((len(corner_colours), 1))], 1)
        a.data.foreach_set('color', rgba.astype(np.float32).ravel())
        me.color_attributes.active_color_name = me.color_attributes.default_color_name = 'Col'
    me.update(calc_edges=True); me.validate()
    return me

def link(name, me, parent=None):
    o = bpy.data.objects.new(name, me); scene.collection.objects.link(o)
    if parent: o.parent = parent
    return o

source = new_mesh('source', Pm, I, np.repeat(C, 3, 0))

# The two halves, cut at full detail so that each one's simplifier keeps the cut as an edge to hold.
# Blender's y > 0 is glTF's z < 0: the door.
def cut(me, door):
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, 0), plane_no=(0, 1, 0),
                           clear_inner=door, clear_outer=not door)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    half = bpy.data.meshes.new('door' if door else 'fixed'); bm.to_mesh(half); bm.free()
    return half
halves = {door: cut(source, door) for door in (False, True)}
say('cut:', {('door' if k else 'fixed'): len(v.polygons) for k, v in halves.items()})

def simplify(me, triangles):
    o = link('work', me.copy())
    m = o.modifiers.new('simplify', 'DECIMATE'); m.decimate_type = 'COLLAPSE'; m.use_collapse_triangulate = True
    m.ratio = min(1, triangles / len(me.polygons))
    result = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(o)
    return result

def arrays(me):
    V = np.empty(len(me.vertices) * 3, np.float32); me.vertices.foreach_get('co', V)
    F = np.empty(len(me.polygons) * 3, np.int32); me.polygons.foreach_get('vertices', F)
    col = np.empty(len(me.loops) * 4, np.float32); me.color_attributes['Col'].data.foreach_get('color', col)
    return V.reshape(-1, 3).astype(np.float64), F.reshape(-1, 3).astype(np.int64), col.reshape(-1, 3, 4)[:, :, :3].astype(np.float64)

def clean(V, F, colour):
    """Drops what simplifying leaves behind: slivers with no area, and small loose shards."""
    e1, e2 = V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]
    area = np.linalg.norm(np.cross(e1, e2), axis=1) / 2
    ok = area > 1e-9
    F, colour = F[ok], colour[ok]
    ok = extent(V, F) > 0.45 * SCALE * 1.5
    return compact(V, F[ok], colour[ok])

def compact(V, F, colour):
    used, F = np.unique(F, return_inverse=True)
    return V[used], F.reshape(-1, 3), colour

# What can be seen of a half from outside, closed or open, from anywhere above the pedestal's top. The rest (the backs of
# walls, rooms shut in by the outer shell) only takes triangles from what can be seen, and the fewer there are, the
# more that matters. Faces next to a seen one are kept too, so that a part smaller than the gap between rays survives.
def seen(me, door, rings):
    from mathutils.bvhtree import BVHTree
    V, F, colour = arrays(me)
    tree = BVHTree.FromPolygons(V.tolist(), F.tolist(), all_triangles=True)
    hit = np.zeros(len(F), bool)
    middle = Vector(((lo[0] + hi[0]) / 2, (hi[1] if door else lo[1]) / 2, (lo[2] + hi[2]) / 2))
    for elevation in (4, 15, 30, 50, 75):
        for azimuth in range(0, 360, 15):
            e, a = math.radians(elevation), math.radians(azimuth)
            eye = middle + 1.6 * Vector((math.cos(e) * math.cos(a), math.cos(e) * math.sin(a), math.sin(e)))
            forward = (middle - eye).normalized(); right = forward.cross(Vector((0, 0, 1))).normalized(); up = right.cross(forward)
            for i in np.linspace(-0.42, 0.42, 200):
                for j in np.linspace(-0.25, 0.3, 130):
                    index = tree.ray_cast(eye, forward + right * i + up * j)[2]
                    if index is not None: hit[index] = True
    for _ in range(rings):
        near = np.zeros(len(V), bool); near[F[hit].ravel()] = True
        hit |= near[F].any(1)
    say('door' if door else 'fixed', 'half:', hit.sum(), 'of', len(F), 'triangles can be seen')
    V, F, colour = compact(V, F[hit], colour[hit])
    return new_mesh('seen', V, F, colour.reshape(-1, 3))

# A cut edge of a wall, floor or roof becomes a strip of wood lying on the cut, a little proud of it,
# so that each cut face is framed like the edge of a sawn board.
def section(V, F, door, width):
    edges = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    # Only the open edges on the cut: a wall that happens to lie in the plane keeps its face.
    edges, uses = np.unique(np.sort(edges, 1), axis=0, return_counts=True)
    flat = np.abs(V[:, 1]) < 2e-4
    edges = edges[(uses == 1) & flat[edges[:, 0]] & flat[edges[:, 1]]]
    a, b = V[edges[:, 0]][:, [0, 2]], V[edges[:, 1]][:, [0, 2]]
    d = b - a; length = np.linalg.norm(d, axis=1); ok = length > width * 0.25
    a, b, d, length = a[ok], b[ok], d[ok], length[ok]
    d /= length[:, None]; n = np.stack([-d[:, 1], d[:, 0]], 1) * width / 2
    a, b = a - d * width / 2, b + d * width / 2
    proud = -0.0006 if door else 0.0006
    quads = np.stack([a - n, b - n, b + n, a + n], 1)  # (k, 4, 2) in x, z
    verts = np.stack([quads[..., 0], np.full(quads.shape[:2], proud), quads[..., 1]], 2).reshape(-1, 3)
    k = np.arange(len(quads))[:, None] * 4
    faces = np.concatenate([k + [0, 1, 2], k + [0, 2, 3]])
    return verts, faces

def box(x0, x1, y0, y1, z0, z1):
    v = np.array([(x, y, z) for z in (z0, z1) for y in (y0, y1) for x in (x0, x1)], np.float64)
    q = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    return v, np.array([t for a, b, c, d in q for t in ((a, b, c), (a, c, d))])

def cylinder(centre, radius, z0, z1, sides):
    a = np.linspace(0, 2 * math.pi, sides, endpoint=False)
    ring = np.stack([centre[0] + radius * np.cos(a), centre[1] + radius * np.sin(a)], 1)
    v = np.concatenate([np.c_[ring, np.full(sides, z0)], np.c_[ring, np.full(sides, z1)], [(centre[0], centre[1], z0), (centre[0], centre[1], z1)]])
    f = []
    for i in range(sides):
        j = (i + 1) % sides
        f += [(i, j, sides + j), (i, sides + j, sides + i), (2 * sides, j, i), (2 * sides + 1, sides + i, sides + j)]
    return v, np.array(f)

def extras(door, V, F, lod):
    """The made parts of one half: its base board, the wood on its cut, and its share of the hinge."""
    side = 1 if door else -1
    parts = []
    y_out = (hi[1] if door else lo[1]) + side * MARGIN
    parts.append((box(lo[0], hi[0] + MARGIN, min(0, y_out), max(0, y_out), PEDESTAL_HEIGHT, floor_z), WOOD))
    parts.append((section(V, F, door, {'lod0': 0.003, 'lod1': 0.004}[lod]), WOOD))
    # Hinges: a knuckle on the line, top and bottom, and a leaf on each half's end wall. The knuckles go with the
    # fixed half; turning about their own axis, they look the same at any angle.
    sides = {'lod0': 12, 'lod1': 8}[lod]
    for z0 in (floor_z + 0.03, hi[2] - 0.07):
        if not door: parts.append((cylinder(HINGE, 0.0045, z0, z0 + 0.04, sides), BRASS))
        y0, y1 = sorted((0.0, side * 0.022))
        parts.append((box(HINGE.x - 0.0012, HINGE.x, y0, y1, z0 + 0.003, z0 + 0.037), BRASS))
    return parts

def assemble(V, F, colour, parts):
    Vs, Fs, Cs, base = [V], [F], [colour], len(V)
    for (v, f), c in parts:
        Vs.append(v); Fs.append(f + base); Cs.append(np.tile(c, (len(f), 3, 1))); base += len(v)
    return np.concatenate(Vs), np.concatenate(Fs), np.concatenate(Cs)

# Directions spread evenly over a ball, and how much each counts: light comes mostly from above.
RAYS = [Vector((math.cos(i * 2.39996) * math.sqrt(1 - z * z), math.sin(i * 2.39996) * math.sqrt(1 - z * z), z)) for i, z in enumerate(np.linspace(-0.97, 0.97, 40))]
WEIGHTS = np.array([0.5 + 0.5 * d.z for d in RAYS])
def shade(V, F):
    """How open each point of a half is, 0.25 to 1. The walls are one face thick and seen from both sides, so a point
    looks every way round and the two sides share one answer. The other half is not in the way: the house stands open."""
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromPolygons(V.tolist(), F.tolist(), all_triangles=True)
    out = np.empty(len(V))
    for i, p in enumerate(V):
        p = Vector(p)
        clear = [tree.ray_cast(p + d * 0.002, d, 0.25)[0] is None for d in RAYS]
        out[i] = WEIGHTS[clear].sum() / WEIGHTS.sum()
    return np.clip(0.25 + 0.95 * out, 0, 1)

def finish(name, V, F, colour):
    colour = colour * shade(V, F)[F][:, :, None]
    # One colour per point, the faces around it averaged by area: a colour per corner would split every point three
    # ways and triple the file.
    area = np.linalg.norm(np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]), axis=1)[:, None, None]
    total = np.zeros((len(V), 3)); weight = np.zeros(len(V))
    np.add.at(total, F.ravel(), (colour * area).reshape(-1, 3)); np.add.at(weight, F.ravel(), np.repeat(area.ravel(), 3))
    point = total / np.maximum(weight, 1e-12)[:, None]
    me = new_mesh(name + '_', V, F)
    a = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    a.data.foreach_set('color', np.c_[point, np.ones(len(point))].astype(np.float32).ravel())
    me.color_attributes.active_color_name = me.color_attributes.default_color_name = 'Col'
    # Smooth across gentle bends, sharp at the building's corners and at every made part's edge. Normals weighted by
    # area, so a big flat wall stays flat instead of shading towards the small faces at its corners.
    bm = bmesh.new(); bm.from_mesh(me)
    for f in bm.faces: f.smooth = True
    # Only between large faces, though: every sharp edge doubles its points in the file, and on small parts
    # nobody can tell.
    for e in bm.edges:
        e.smooth = not (e.is_manifold and e.calc_face_angle(0) > math.radians(35) and min(f.calc_area() for f in e.link_faces) > 2e-4)
    bm.to_mesh(me); bm.free()
    o = link('work', me)
    m = o.modifiers.new('normals', 'WEIGHTED_NORMAL'); m.mode = 'FACE_AREA'; m.weight = 100; m.keep_sharp = True
    result = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(o); result.name = name
    return result

material = bpy.data.materials.new('dollhouse'); material.use_nodes = True
nodes = material.node_tree.nodes; bsdf = nodes['Principled BSDF']
attribute = nodes.new('ShaderNodeVertexColor'); attribute.layer_name = 'Col'
material.node_tree.links.new(attribute.outputs['Color'], bsdf.inputs['Base Color'])
bsdf.inputs['Roughness'].default_value = 0.85
material.use_backface_culling = False  # glTF doubleSided: the building's walls are one face thick

root = bpy.data.objects.new('dollhouse', None); scene.collection.objects.link(root)
pivots = {}
for door in (False, True):
    pivots[door] = bpy.data.objects.new('house_door' if door else 'house_fixed', None)
    scene.collection.objects.link(pivots[door]); pivots[door].parent = root
    # The hinge sits back from the middle so that the open house is centred on the table. A turn about Blender's z is
    # the same turn about glTF's y.
    pivots[door].location = (-0.33, 0, PEDESTAL_HEIGHT); pivots[door].rotation_euler = (0, 0, math.radians(OPEN if door else -OPEN))
visible = {door: seen(halves[door], door, 2) for door in (False, True)}

for lod, target in LODS.items():
    for door in (False, True):
        name = f"house_{'door' if door else 'fixed'}_{lod}"
        aim = target / 2
        for attempt in range(3):
            V, F, colour = clean(*arrays(simplify(visible[door], aim)))
            parts = extras(door, V, F, lod)
            made = sum(len(f) for (v, f), c in parts)
            if abs(len(F) + made - target / 2) < target * 0.02: break
            aim *= (target / 2 - made) / max(1, len(F))
        V, F, colour = assemble(V, F, colour, parts)
        me = finish(name, V - np.array(HINGE), F, colour); me.materials.append(material)
        link(name, me, pivots[door])
        say(name, len(F), 'triangles', f'({made} of them frame, board and hinge)')

# The table, turned on a lathe: a stepped foot, a baluster stem, and a moulded top. (height, radius), in metres.
profile = [(0, .52), (.07, .52), (.07, .47), (.09, .49), (.11, .47), (.11, .40), (.16, .33), (.24, .29), (.45, .27), (.60, .29),
           (.68, .34), (.72, .44), (.74, .60), (.76, .74), (.77, .78), (.77, .80), (.79, .80), (.79, RADIUS), (PEDESTAL_HEIGHT, RADIUS)]
SIDES = 32
pv = [(r * math.cos(k * 2 * math.pi / SIDES), r * math.sin(k * 2 * math.pi / SIDES), z) for z, r in profile for k in range(SIDES)]
pf = [(i * SIDES + k, i * SIDES + (k + 1) % SIDES, (i + 1) * SIDES + (k + 1) % SIDES, (i + 1) * SIDES + k) for i in range(len(profile) - 1) for k in range(SIDES)]
n = len(pv)
pf += [tuple(range(n - SIDES, n)), tuple(range(SIDES - 1, -1, -1))]
me = bpy.data.meshes.new('pedestal'); me.from_pydata(pv, [], pf); me.update()
bm = bmesh.new(); bm.from_mesh(me)
bmesh.ops.triangulate(bm, faces=bm.faces[:])
# UVs at the building's metres per repeat: wrapped round the side, laid flat on the top. Smooth round the table,
# sharp at each step of the profile.
uv = bm.loops.layers.uv.new('UVMap')
for f in bm.faces:
    level = abs(f.normal.z) > 0.9
    turn = math.atan2(f.calc_center_median().y, f.calc_center_median().x)
    for l in f.loops:
        c = l.vert.co
        # Each corner's angle taken near its face's, so the seam does not smear one repeat across a whole face.
        a = turn + (math.atan2(c.y, c.x) - turn + math.pi) % (2 * math.pi) - math.pi
        l[uv].uv = (c.x / stone_scale, c.y / stone_scale) if level else (a * 0.5 / stone_scale, c.z / stone_scale)
    f.smooth = True
for e in bm.edges:
    e.smooth = abs(e.verts[0].co.z - e.verts[1].co.z) > 1e-5
bm.to_mesh(me); bm.free()
stone = bpy.data.materials.new('stones_01_tile'); stone.use_nodes = True
stone.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*stone_colour, 1)
stone.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
stone.diffuse_color = (*stone_colour, 1)
stone.use_backface_culling = True
me.materials.append(stone)
pedestal = link('pedestal', me, root)
say('pedestal', len(me.polygons), 'triangles; radius', RADIUS, 'height', PEDESTAL_HEIGHT)

os.makedirs(os.path.dirname(out), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=False, export_vertex_color='ACTIVE',
                          export_all_vertex_colors=False, export_extras=False, export_cameras=False, export_lights=False,
                          export_animations=False, export_materials='EXPORT', use_selection=False)

# Blender writes colours as floats, twelve bytes a point. Bytes are plenty for a colour sampled from a 32-pixel texture.
def repack(path):
    import struct
    d = open(path, 'rb').read()
    n = struct.unpack('<I', d[12:16])[0]; g = json.loads(d[20:20 + n])
    blob = d[28 + n:28 + n + struct.unpack('<I', d[20 + n:24 + n])[0]]
    views = [blob[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']] for v in g['bufferViews']]
    for m in g['meshes']:
        for p in m['primitives']:
            if 'COLOR_0' not in p['attributes']: continue
            a = g['accessors'][p['attributes']['COLOR_0']]
            assert a['componentType'] == 5126 and a['type'] == 'VEC3' and not a.get('byteOffset')
            assert sum(x.get('bufferView') == a['bufferView'] for x in g['accessors']) == 1
            x = np.frombuffer(views[a['bufferView']], np.float32, a['count'] * 3).reshape(-1, 3)
            views[a['bufferView']] = np.c_[np.round(np.clip(x, 0, 1) * 255), np.full(len(x), 255)].astype(np.uint8).tobytes()
            a.update(componentType=5121, normalized=True, type='VEC4'); a.pop('min', None); a.pop('max', None)
            g['bufferViews'][a['bufferView']].pop('byteStride', None)
    for m in g['meshes']:
        p = m['primitives'][0]
        say(f"{m['name']:18s}", g['accessors'][p['indices']]['count'] // 3, 'triangles,', g['accessors'][p['attributes']['POSITION']]['count'], 'points in the file')
    body = b''
    for v, view in zip(views, g['bufferViews']):
        body += b'\0' * (-len(body) % 4); view['byteOffset'] = len(body); view['byteLength'] = len(v); body += v
    body += b'\0' * (-len(body) % 4); g['buffers'][0]['byteLength'] = len(body)
    j = json.dumps(g, separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4)
    with open(path, 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(j) + 8 + len(body)))
        f.write(struct.pack('<I4s', len(j), b'JSON') + j + struct.pack('<I4s', len(body), b'BIN\0') + body)
repack(out)
say('wrote', out, os.path.getsize(out), 'bytes')
say('hinge', tuple(round(x, 4) for x in HINGE), 'house min', np.round(lo, 4), 'max', np.round(hi, 4))

if not preview: sys.exit()

# Pictures. Workbench only, and small: the GPU is busy with the bake.
os.makedirs(preview, exist_ok=True)
scene.render.engine = 'BLENDER_WORKBENCH'
scene.render.resolution_x, scene.render.resolution_y = 960, 540
scene.view_settings.view_transform = 'Standard'
shading = scene.display.shading
shading.light = 'STUDIO'; shading.color_type = 'VERTEX'; shading.show_shadows = True; shading.shadow_intensity = 0.15
shading.show_cavity = True; shading.cavity_type = 'WORLD'
scene.display.render_aa = '8'
scene.world = bpy.data.worlds.new('w'); scene.world.color = (0.6, 0.6, 0.62)
# The pedestal gets its texture as colours, for the pictures only (the file is already written).
image = texture(info['colours']['stones_01_tile']['png'], 64)
a = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER')
uvs = np.empty(len(me.loops) * 2, np.float32); me.uv_layers['UVMap'].data.foreach_get('uv', uvs); uvs = uvs.reshape(-1, 2)
s = image.shape[0]
c = image[(np.mod(uvs[:, 1], 1) * s).astype(int) % s, (np.mod(uvs[:, 0], 1) * s).astype(int) % s]
a.data.foreach_set('color', np.c_[c, np.ones(len(c))].astype(np.float32).ravel())
floor = bpy.data.meshes.new('floor'); floor.from_pydata([(-3, -3, 0), (3, -3, 0), (3, 3, 0), (-3, 3, 0)], [], [(0, 1, 2, 3)])
fa = floor.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER'); fa.data.foreach_set('color', [0.35, 0.33, 0.3, 1] * 4)
link('floor', floor)
camera = bpy.data.objects.new('camera', bpy.data.cameras.new('camera')); scene.collection.objects.link(camera); scene.camera = camera
camera.data.clip_start = 0.01

def show(file, eye, target, lens=35, lod='lod0'):
    for o in scene.objects:
        if o.name.startswith('house_') and o.type == 'MESH': o.hide_render = not o.name.endswith(lod)
    e, t = Vector(eye), Vector(target)
    camera.data.lens = lens; camera.location = e; camera.rotation_euler = (e - t).to_track_quat('Z', 'Y').to_euler()
    scene.render.filepath = os.path.join(preview, file)
    bpy.ops.render.render(write_still=True)

# The visitor comes in from the entrance (+x) and looks into the open house from standing height.
for lod in LODS: show(f'open-{lod}.png', (2.3, 0.0, 1.62), (0, 0, 1.0), lod=lod)
show('side.png', (1.8, 2.2, 1.62), (0, 0, 0.9))
show('close.png', (0.95, 0.15, 1.35), (0, 0.1, 1.05), lens=28)
say('pictures in', preview)
