# Step 4 of the lit building: from the eight raw bakes to the two maps a page reads. Needs only numpy.
#
#   python src/light/combine.py <raw folder> <out folder> <scene folder> [--sun 1] [--sky 1] [--sky-colour 1,1,1] [--lamps 0] [--lamp-colour 1,0.5,0.17] [--flat]
#
# The evening is the same bake mixed another way: no sun, a little blue sky, and the lamps turned up to what an eye
# used to the dark would see. Ours: --flat --sun 0 --sky 0.025 --sky-colour 0.35,0.55,1 --lamps 12
#
# --flat is for a bake made with --flat: colour only.
#
# colour:    irradiance along the surface normal.
# direction: how that irradiance grows as the normal turns, in world axes (three's), so a shader can say
#            irradiance(n) = colour * (1 + direction . (n - surface normal)).
# Raw rows run from the top of the image, like glTF's v.
import json, math, os, sys
import numpy as np
raw, out, scene = sys.argv[1:4]
opt = lambda name, fallback: float(sys.argv[sys.argv.index('--' + name) + 1]) if '--' + name in sys.argv else fallback
os.makedirs(out, exist_ok=True)
lamps = opt('lamps', 0)  # candela
colour = lambda name, fallback: np.array([float(x) for x in (sys.argv[sys.argv.index('--' + name) + 1] if '--' + name in sys.argv else fallback).split(',')], np.float32)
tint, dusk = colour('lamp-colour', '1,0.5,0.17'), colour('sky-colour', '1,1,1')
info = json.load(open(f'{raw}/bake.json')); size = info['size']

def normals(name, shape):
    n = np.fromfile(f'{raw}/{name}-normal.f16', np.float16).reshape(shape).astype(np.float32)
    return n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)

# Direction changes slowly, and measuring it as small differences makes it the noisiest part. So it is averaged with its
# neighbours, as long as they face the same way: ever wider rings of texels, or the points at the other end of each edge.
def smooth_texels(values, n, used, steps=(1, 2, 4)):
    kernel = {0: 0.375, 1: 0.25, 2: 0.0625}
    for step in steps:
        total, weight = np.zeros_like(values), np.zeros(values.shape[:2], np.float32)
        for y in range(-2, 3):
            for x in range(-2, 3):
                by = lambda v: np.roll(v, (y * step, x * step), (0, 1))
                w = kernel[abs(y)] * kernel[abs(x)] * by(used) * np.maximum((by(n) * n).sum(-1), 0) ** 32
                total += by(values) * w[..., None]; weight += w
        values = total / np.maximum(weight, 1e-6)[..., None]
    return values

def smooth_points(values, n, times):
    global cloth
    edges, base, cloth = [], 0, []
    data = open(f'{scene}/scene.bin', 'rb').read(); gltf = json.load(open(f'{scene}/scene.gltf'))
    def accessor(i):
        a = gltf['accessors'][i]; v = gltf['bufferViews'][a['bufferView']]; w = {'SCALAR': 1, 'VEC3': 3}[a['type']]
        kind = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}[a['componentType']]
        return np.frombuffer(data, kind, a['count'] * w, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, w)
    position = []
    for primitive in next(m for m in gltf['meshes'] if m['name'] == 'fine')['primitives']:
        p = accessor(primitive['attributes']['POSITION']); i = accessor(primitive['indices']).reshape(-1, 3).astype(np.int64) + base
        edges += [i[:, [0, 1]], i[:, [1, 2]], i[:, [2, 0]]]; position.append(p); base += len(p)
        cloth.append(np.full(len(p), gltf['materials'][primitive['material']].get('doubleSided', False)))
    # Points split by a texture seam are one point to the light.
    _, joined = np.unique(np.round(np.concatenate(position) * 2000).astype(np.int64), axis=0, return_inverse=True); joined = joined.ravel()
    # ...unless they face different ways, as at a hard edge or the two faces of a thin sheet.
    _, joined = np.unique(np.stack([joined, *(np.round(n * 2).astype(np.int64).T)], 1), axis=0, return_inverse=True); joined = joined.ravel()
    count = joined.max() + 1
    gather = lambda v, w=None: np.stack([np.bincount(joined, v[:, k], count) for k in range(v.shape[1])], 1) / np.bincount(joined, minlength=count)[:, None]
    v, m = gather(values), gather(n)
    e = joined[np.concatenate(edges)]; e = np.concatenate([e, e[:, ::-1]]); w = np.maximum((m[e[:, 0]] * m[e[:, 1]]).sum(1), 0) ** 8
    total = np.bincount(e[:, 0], w, count) + 1
    for _ in range(times):
        v = (v + np.stack([np.bincount(e[:, 0], v[e[:, 1], k] * w, count) for k in range(v.shape[1])], 1)) / total[:, None]
    return v[joined].astype(np.float32)

for name in ('broad', 'fine'):
    shape = (size, size, 3) if name == 'broad' else (-1, 3)
    read = lambda light, mode: np.fromfile(f'{raw}/{name}-{light}-{mode}.f16', np.float16).reshape(shape).astype(np.float32)
    flat = '--flat' in sys.argv
    E = [read('sun', m) * opt('sun', 1) + read('sky', m) * opt('sky', 1) * dusk + (read('lamps', m) * lamps * tint if lamps else 0) for m in range(1 if flat else 4)]
    n = normals(name, shape)
    if flat:
        if name == 'fine': E[0] = smooth_points(E[0], n, 2)
        np.concatenate([E[0], np.ones(E[0].shape[:-1] + (1,), np.float32)], -1).astype(np.float16).tofile(f'{out}/{name}-colour.f16')
        print(name, 'mean irradiance', E[0].reshape(-1, 3).mean(0))
        continue
    # The same tangents as bake.py, in Blender's axes.
    axis = np.where(np.abs(n[..., 2:3]) > 0.7, np.array([1, 0, 0], np.float32), np.array([0, 0, 1], np.float32))
    t = np.cross(axis, n); t /= np.maximum(np.linalg.norm(t, axis=-1, keepdims=True), 1e-6)
    b = np.cross(n, t)
    luminance = [e @ np.array([0.2126, 0.7152, 0.0722], np.float32) for e in E]
    passes = np.stack(luminance, -1)
    if name == 'broad':
        used = (np.linalg.norm(n, axis=-1) > 0.5).astype(np.float32) * (passes[..., 0] > 0)
        soft = smooth_texels(passes, n, used)
    else:
        # A little for the light itself: eight samples a corner leave single points too bright or too dark.
        E[0] = smooth_points(E[0], n, 2)
        soft = smooth_points(passes, n, 12)
    luminance = [soft[..., k] for k in range(4)]
    # Irradiance taken as a + g.n: three leaning measurements and the straight one fix g exactly.
    c, s = math.sqrt(1 / 3), math.sqrt(2 / 3)
    lean = np.array([[s * math.cos(2 * math.pi * k / 3), s * math.sin(2 * math.pi * k / 3), c - 1] for k in range(3)], np.float32)
    g = np.stack([x - luminance[0] for x in luminance[1:]], -1) @ np.linalg.inv(lean).T
    world = g[..., 0:1] * t + g[..., 1:2] * b + g[..., 2:3] * n
    floor = max(1e-4, float(np.median(luminance[0][luminance[0] > 0])) * 0.01)
    direction = world / np.maximum(luminance[0], floor)[..., None]
    # No direction gives less than no light. For a + g.n that means |g| <= a, or here |d| + d.n <= 1.
    over = np.linalg.norm(direction, axis=-1) + (direction * n).sum(-1)
    direction = np.clip(direction / np.maximum(over, 1)[..., None], -4, 4)
    direction = np.stack([direction[..., 0], direction[..., 2], -direction[..., 1]], -1)
    for label, v in (('colour', E[0]), ('direction', direction)):
        rgba = np.concatenate([v, np.ones(v.shape[:-1] + (1,), np.float32)], -1)
        rgba.astype(np.float16).tofile(f'{out}/{name}-{label}.f16')
    print(name, 'mean irradiance', E[0].reshape(-1, 3).mean(0), 'mean |direction|', np.linalg.norm(direction, axis=-1).mean())
# The other side of the cloth: the same points, lit from behind. Nothing else is seen from its back.
if os.path.exists(f'{raw}/back-sun-0.f16'):
    read = lambda light: np.fromfile(f'{raw}/back-{light}-0.f16', np.float16).reshape(-1, 3).astype(np.float32)
    E = read('sun') * opt('sun', 1) + read('sky') * opt('sky', 1) * dusk + (read('lamps') * lamps * tint if lamps else 0)
    E = smooth_points(E, -normals('fine', (-1, 3)), 2) * np.concatenate(cloth)[:, None]
    np.concatenate([E, np.ones((len(E), 1), np.float32)], -1).astype(np.float16).tofile(f'{out}/back-colour.f16')
    print('back mean irradiance', E[np.concatenate(cloth)].mean(0))
json.dump({'size': size, 'samples': info['samples'], 'lamps': (tint * lamps).tolist()}, open(f'{out}/light.json', 'w'))
