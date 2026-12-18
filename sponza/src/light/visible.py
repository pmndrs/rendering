# Step 2 of the lit building: which triangles can a visitor on the ground floor see?
#
#   blender -b --factory-startup -P src/light/visible.py -- <scene folder>
#
# Writes visible.json: for each broad material, the triangles (as merged by prepare.ts --no-unwrap) that at least one of many
# eye positions sees. A near miss only costs sharpness: unseen parts still get light, with far fewer texels.
import json, os, sys
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
folder = os.path.abspath(sys.argv[sys.argv.index('--') + 1])
gltf = json.load(open(f'{folder}/scene.gltf')); data = open(f'{folder}/scene.bin', 'rb').read()
def accessor(i):
    a = gltf['accessors'][i]; v = gltf['bufferViews'][a['bufferView']]; n = {'SCALAR': 1, 'VEC3': 3}[a['type']]
    x = np.frombuffer(data, {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']], a['count'] * n, v.get('byteOffset', 0) + a.get('byteOffset', 0))
    return x.reshape(-1, n) if n > 1 else x
rng = np.random.default_rng(1)
parts, P, I, base = [], [], [], 0
for mesh in gltf['meshes']:
    for p in mesh['primitives']:
        name = gltf['materials'][p['material']]['name']
        pos = accessor(p['attributes']['POSITION']); idx = accessor(p['indices']).reshape(-1, 3).astype(np.int64)
        parts.append((name, pos, idx))
        if name in ('dirt_decal', 'glass'): continue  # seen through, or a film on the wall behind
        P.append(pos); I.append(idx + base); base += len(pos)
tree = BVHTree.FromPolygons(np.concatenate(P).tolist(), np.concatenate(I).tolist(), all_triangles=True)
# Court, arcades and the entrance passage, from a low crouch to a raised phone above whatever floor is there. Eyes
# inside a column see nothing and do no harm.
eyes = []
for x, z in zip(rng.uniform(-13, 19.4, 4600), rng.uniform(-6.2, 6.2, 4600)):
    floor = tree.ray_cast(Vector((x, 1.2, z)), Vector((0, -1, 0)), 2.4)[0]
    if floor is not None: eyes.append((x, floor.y + rng.uniform(1.0, 2.2), z))
# The street, where the visitor waits for the door. The model has no ground there; the walk lays paving at -0.87.
eyes += [(x, -0.87 + y, z) for x, y, z in zip(rng.uniform(19.9, 25, 500), rng.uniform(1.0, 2.2, 500), rng.uniform(-5, 5, 500))]
eyes = np.array(eyes)
print('eyes', len(eyes), 'of them in the passage', int(((eyes[:, 0] > 12.5) & (eyes[:, 0] < 19.5)).sum()))
out = {}
for name, pos, idx in parts:
    a, b, c = (pos[idx[:, k]] for k in range(3))
    # Finer parts keep their light per vertex (FINE in prepare.ts), and take no room in the lightmap.
    if np.linalg.norm(np.cross(b - a, c - a), axis=1).mean() / 2 < 0.003: continue
    a, b, c = (pos[idx[:, k]].astype(np.float64) for k in range(3))
    cross = np.cross(b - a, c - a); area = np.linalg.norm(cross, axis=1) / 2; n = cross / np.maximum(area * 2, 1e-12)[:, None]
    both = name.startswith('cloth') or name in ('glass', 'lamp_glass_01')
    seen = np.zeros(len(idx), bool)
    tries = np.clip((area / 0.05).astype(int), 1, 40) * 100
    for t in range(len(idx)):
        for _ in range(tries[t]):
            u, v = rng.random(2)
            if u + v > 1: u, v = 1 - u, 1 - v
            point = a[t] + u * (b[t] - a[t]) + v * (c[t] - a[t])
            ray = eyes[rng.integers(len(eyes))] - point; distance = np.linalg.norm(ray); ray /= distance
            facing = ray @ n[t]
            if facing <= 0.01:
                if not both: continue
            start = point + n[t] * (0.004 if facing > 0 else -0.004)
            if tree.ray_cast(Vector(start), Vector(ray), distance)[0] is None: seen[t] = True; break
    # Chance still misses small triangles, and one judged unseen gets less than a texel and shows black. So whatever
    # touches a seen triangle, or one that touches one, counts as seen.
    _, corner = np.unique(np.round(pos * 1000).astype(np.int64), axis=0, return_inverse=True); corner = corner.ravel()[idx]
    for _ in range(2):
        touched = np.zeros(corner.max() + 1, bool); touched[corner[seen]] = True
        seen |= touched[corner].any(1)
    out[name] = np.nonzero(seen)[0].tolist()
    json.dump(out, open(f'{folder}/visible.json', 'w'))
    print(f'SEEN {name}: {seen.sum()} of {len(idx)} triangles, {area[seen].sum():.0f} of {area.sum():.0f} m2', flush=True)
