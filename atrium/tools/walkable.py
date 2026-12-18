# Works out where a visitor can stand on the ground floor, from the merged scene of sponza/src/light/prepare.ts.
#   python walkable.py <scene folder> <out.png> <out.json>      (needs numpy; Blender's Python has it)
# A cell is free when there is floor under it and nothing solid between ankle and head within a body's width.
# Cloth is left out: the curtains are drawn aside, and brushing one should not stop you.
import json, struct, sys, zlib
import numpy as np

scene, out_png, out_json = sys.argv[1:4]
CELL, RADIUS, START = 0.05, 0.28, (11.0, 0.0)
g = json.load(open(scene + '/scene.gltf')); data = open(scene + '/scene.bin', 'rb').read()
def accessor(i):
    a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; w = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    return np.frombuffer(data, {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']], a['count'] * w, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, w)

x0, x1, z0, z1 = -16.0, 20.0, -8.0, 8.0
W, H = int((x1 - x0) / CELL), int((z1 - z0) / CELL)
solid = np.zeros((H, W), bool); floor = np.zeros((H, W), bool); height = np.full((H, W), -9.0, np.float32)
def mark(grid, points):
    i = ((points[:, 0] - x0) / CELL).astype(int); j = ((points[:, 2] - z0) / CELL).astype(int)
    ok = (i >= 0) & (i < W) & (j >= 0) & (j < H); i, j, y = i[ok], j[ok], points[ok, 1]
    if grid is floor: grid[j, i] = True; np.maximum.at(height, (j, i), y)
    else:
        # Solid means between shin and head above the floor of that cell, so the entrance's lower floor and its steps work too.
        h = np.where(height[j, i] > -5, height[j, i], 0); ok = (y > h + 0.35) & (y < h + 1.75); grid[j[ok], i[ok]] = True

rng = np.random.default_rng(1)
for grid in (floor, solid):
  for mesh in g['meshes']:
    for p in mesh['primitives']:
        if g['materials'][p['material']].get('doubleSided'): continue
        P = accessor(p['attributes']['POSITION']); T = P[accessor(p['indices']).reshape(-1, 3).astype(np.int64)]
        low, high = T[:, :, 1].min(1), T[:, :, 1].max(1)
        normal = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); area = np.linalg.norm(normal, axis=1) / 2
        up = normal[:, 1] / (2 * area + 1e-12)
        if True:
            pick = (up > 0.9) & (high < 0.25) & (low > -1.0) if grid is floor else (high > -0.6) & (low < 1.75)
            t, a = T[pick], area[pick]
            # Scatter points over each triangle, a few per cell it covers.
            count = np.maximum(3, (a / CELL ** 2 * 6).astype(int)); owner = np.repeat(np.arange(len(t)), count)
            u = rng.random((len(owner), 2)); flip = u.sum(1) > 1; u[flip] = 1 - u[flip]
            points = t[owner, 0] + (t[owner, 1] - t[owner, 0]) * u[:, :1] + (t[owner, 2] - t[owner, 0]) * u[:, 1:]
            mark(grid, np.concatenate([points, t.reshape(-1, 3)]))

r = int(round(RADIUS / CELL)); yy, xx = np.mgrid[-r:r + 1, -r:r + 1]; disc = xx ** 2 + yy ** 2 <= r ** 2
blocked = np.zeros_like(solid)
for dy, dx in zip(yy[disc], xx[disc]): blocked |= np.roll(np.roll(solid, dy, 0), dx, 1)
# Close pinholes in the floor, then keep what can be reached from the entrance.
filled = floor.copy()
for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)): filled |= np.roll(np.roll(floor, dy, 0), dx, 1)
free = filled & ~blocked
reach = np.zeros_like(free); stack = [(int((START[1] - z0) / CELL), int((START[0] - x0) / CELL))]
assert free[stack[0]], 'the start is not free'
while stack:
    j, i = stack.pop()
    if j < 0 or i < 0 or j >= H or i >= W or reach[j, i] or not free[j, i]: continue
    reach[j, i] = True; stack += [(j + 1, i), (j - 1, i), (j, i + 1), (j, i - 1)]

def png(path, grey):
    rows = b''.join(b'\0' + row.tobytes() for row in grey)
    chunk = lambda kind, body: struct.pack('>I', len(body)) + kind + body + struct.pack('>I', zlib.crc32(kind + body))
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', grey.shape[1], grey.shape[0], 8, 0, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b''))
for _ in range(3):
    near = np.max([np.roll(np.roll(height, dy, 0), dx, 1) for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0))], 0); height = np.where(height < -5, near, height)
# 0 is blocked; anything else is the floor's height: (value - 1) / 200 - 1 metres.
png(out_png, np.where(reach, np.clip(np.round((height + 1) * 200) + 1, 1, 255), 0).astype(np.uint8))
json.dump({'cell': CELL, 'x': x0, 'z': z0, 'width': W, 'height': H, 'radius': RADIUS, 'start': START}, open(out_json, 'w'))
print('free', round(reach.sum() * CELL ** 2, 1), 'm2')
step = 10
print('heights', np.unique(np.round(height[reach], 1)))
for j in range(0, H, step): print(''.join('#' if blocked[j:j + step, i:i + step].mean() > .5 and not reach[j:j + step, i:i + step].any() else ('.' if reach[j:j + step, i:i + step].mean() > .5 else (':' if reach[j:j + step, i:i + step].any() else ' ')) for i in range(0, W, step)), round(z0 + j * CELL, 1))
