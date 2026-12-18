# Step 3 of the lit building: bakes the bounced sun and the skylight with Blender's Cycles.
#
#   blender -b --factory-startup -P src/light/bake.py -- <scene folder> <sky folder> <out folder> [--samples 256] [--size-scale 1] [--flat]
#
# --flat measures along the surface normal only: a third of the time, and no light direction for combine.py to work out.
#
# Light is measured four ways at every point: along the surface normal and along three directions leaning away from it.
# From those we keep the irradiance along the normal, and how fast it changes as the normal turns, so that a normal
# map still shows in baked light. The sun itself is left out, because the page draws it live with a shadow map.
# Three layers: the sun's bounces, the sky, and the lamps. The lamps burn white at one candela each, so that combine.py can
# choose their colour and strength without baking again.
# Units: irradiance as three.js has it (a white wall shows irradiance / pi).
import bpy, json, math, os, struct, sys, time
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:]
scene_dir, sky_dir, out = map(os.path.abspath, argv[:3])
opt = lambda name, fallback: type(fallback)(argv[argv.index('--' + name) + 1]) if '--' + name in argv else fallback
samples, bounces, scale = opt('samples', 256), opt('bounces', 8), opt('size-scale', 1.0)
os.makedirs(out, exist_ok=True)
info = json.load(open(os.path.join(scene_dir, 'bake.json')))
sky = json.load(open(os.path.join(sky_dir, 'sky.json')))
gltf = json.load(open(os.path.join(scene_dir, 'scene.gltf')))
data = open(os.path.join(scene_dir, gltf['buffers'][0]['uri']), 'rb').read()
size = int(info['size'] * scale)

TYPES = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}
def accessor(i):
    a = gltf['accessors'][i]; v = gltf['bufferViews'][a['bufferView']]
    n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    array = np.frombuffer(data, TYPES[a['componentType']], a['count'] * n, v.get('byteOffset', 0) + a.get('byteOffset', 0))
    return array.reshape(-1, n) if n > 1 else array
to_blender = lambda v: np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)

# --render <views.json> paints pictures from those cameras instead: the path-traced truth to hold the bake against.
views = json.load(open(opt('render', ''))) if '--render' in argv else None
# ...with --white, of the light alone: what a camera sees first is white, as in the bake.
coloured = views and '--white' not in argv

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = 'OPTIX'; prefs.refresh_devices()
for d in prefs.devices: d.use = d.type == 'OPTIX'
c = scene.cycles
c.device, c.samples, c.use_adaptive_sampling, c.use_denoising = 'GPU', samples, False, False
c.max_bounces = c.diffuse_bounces = bounces
c.transparent_max_bounces = 16
c.sample_clamp_indirect = 0
c.caustics_reflective = c.caustics_refractive = False

def links(tree): return lambda a, b: tree.links.new(a, b)

# One leaning normal, shared by every material. `mode` 0 is the surface normal; 1 to 3 lean 54.7 degrees from it.
group = bpy.data.node_groups.new('Lean', 'ShaderNodeTree')
group.interface.new_socket('Normal', in_out='OUTPUT', socket_type='NodeSocketVector')
N = group.nodes; L = links(group)
geometry = N.new('ShaderNodeNewGeometry')
def vector(op, a, b):
    n = N.new('ShaderNodeVectorMath'); n.operation = op
    for s, v in ((0, a), (1, b)):
        if isinstance(v, (tuple, list)): n.inputs[s].default_value = v
        elif v is not None: L(v, n.inputs[s])
    return n.outputs[0]
def scaled(a):
    n = N.new('ShaderNodeVectorMath'); n.operation = 'SCALE'; L(a, n.inputs[0]); return n
normal = geometry.outputs['Normal']
# A tangent that does not depend on any UV: across whichever axis the normal is furthest from.
separate = N.new('ShaderNodeSeparateXYZ'); L(normal, separate.inputs[0])
flat = N.new('ShaderNodeMath'); flat.operation = 'ABSOLUTE'; L(separate.outputs[2], flat.inputs[0])
test = N.new('ShaderNodeMath'); test.operation = 'GREATER_THAN'; test.inputs[1].default_value = 0.7; L(flat.outputs[0], test.inputs[0])
axis = N.new('ShaderNodeMix'); axis.data_type = 'VECTOR'
# By name: the node also has a vector for its factor, which comes before both.
ends = lambda node: [next(s for s in node.inputs if s.type == 'VECTOR' and s.name == n) for n in 'AB']
axis_inputs = ends(axis); axis_inputs[0].default_value = (0, 0, 1); axis_inputs[1].default_value = (1, 0, 0)
L(test.outputs[0], axis.inputs[0])
axis_out = [s for s in axis.outputs if s.type == 'VECTOR'][0]
tangent = vector('NORMALIZE', vector('CROSS_PRODUCT', axis_out, normal), None)
bitangent = vector('CROSS_PRODUCT', normal, tangent)
sn, st, sb = scaled(normal), scaled(tangent), scaled(bitangent)
leaning = vector('NORMALIZE', vector('ADD', vector('ADD', sn.outputs[0], st.outputs[0]), sb.outputs[0]), None)
# Only for the point being measured. Light that bounces off a wall on its way there must see the wall's own normal.
path = N.new('ShaderNodeLightPath')
first = N.new('ShaderNodeMix'); first.data_type = 'VECTOR'
fi = ends(first)
first.inputs[0].default_value = 0
if not views: L(path.outputs['Is Camera Ray'], first.inputs[0])
L(normal, fi[0]); L(leaning, fi[1])
L([s for s in first.outputs if s.type == 'VECTOR'][0], N.new('NodeGroupOutput').inputs[0])
def lean(mode):
    a = 2 * math.pi * (mode - 1) / 3
    w = (1, 0, 0) if mode == 0 else (math.sqrt(1 / 3), math.sqrt(2 / 3) * math.cos(a), math.sqrt(2 / 3) * math.sin(a))
    for node, value in zip((sn, st, sb), w): node.inputs['Scale'].default_value = value

lightmap = bpy.data.images.new('lightmap', size, size, alpha=True, float_buffer=True, is_data=True)
def material(name):
    spec = info['colours'][name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    t = m.node_tree; t.nodes.clear(); link = links(t)
    diffuse = t.nodes.new('ShaderNodeBsdfDiffuse'); lean_node = t.nodes.new('ShaderNodeGroup'); lean_node.node_tree = group
    link(lean_node.outputs[0], diffuse.inputs['Normal'])
    if views and spec.get('normal'):
        relief = t.nodes.new('ShaderNodeTexImage'); relief.image = bpy.data.images.load(os.path.join(scene_dir, spec['normal']), check_existing=True); relief.image.colorspace_settings.name = 'Non-Color'
        where = t.nodes.new('ShaderNodeUVMap'); where.uv_map = 'UVMap'; link(where.outputs[0], relief.inputs[0])
        bend = t.nodes.new('ShaderNodeNormalMap'); bend.uv_map = 'UVMap'; bend.inputs['Strength'].default_value = spec['scale']
        link(relief.outputs[0], bend.inputs['Color']); link(bend.outputs[0], diffuse.inputs['Normal'])
    ray = t.nodes.new('ShaderNodeLightPath').outputs['Is Camera Ray']
    # The measured point itself is plain white, so what is baked is light and not colour.
    white = t.nodes.new('ShaderNodeMix'); white.data_type = 'RGBA'
    ci = [s for s in white.inputs if s.type == 'RGBA']; ci[0].default_value = spec['factor'][:3] + [1]; ci[1].default_value = (1, 1, 1, 1)
    white.inputs[0].default_value = 0
    if not coloured: link(ray, white.inputs[0])
    link([s for s in white.outputs if s.type == 'RGBA'][0], diffuse.inputs['Color'])
    result = diffuse.outputs[0]
    if spec.get('png'):
        image = t.nodes.new('ShaderNodeTexImage'); image.image = bpy.data.images.load(os.path.join(scene_dir, spec['png']), check_existing=True)
        uv = t.nodes.new('ShaderNodeUVMap'); uv.uv_map = 'UVMap'; link(uv.outputs[0], image.inputs[0]); link(image.outputs[0], ci[0])
        if spec['blend']:
            clear = t.nodes.new('ShaderNodeBsdfTransparent'); mix = t.nodes.new('ShaderNodeMixShader')
            alpha = t.nodes.new('ShaderNodeMath'); alpha.operation = 'MULTIPLY'; alpha.inputs[1].default_value = spec['factor'][3]; link(image.outputs[1], alpha.inputs[0])
            solid = t.nodes.new('ShaderNodeMath'); solid.operation = 'MAXIMUM'; solid.inputs[1].default_value = 0; link(alpha.outputs[0], solid.inputs[0])
            if not views: link(ray, solid.inputs[1])
            link(solid.outputs[0], mix.inputs[0]); link(clear.outputs[0], mix.inputs[1]); link(result, mix.inputs[2]); result = mix.outputs[0]
    if name.split('__')[0] in ('lamp_glass_01', 'light_bulb'):
        # The lamps are points inside their bulbs: light has to get out, though both can still be measured themselves.
        clear = t.nodes.new('ShaderNodeBsdfTransparent'); mix = t.nodes.new('ShaderNodeMixShader')
        link(ray, mix.inputs[0]); link(clear.outputs[0], mix.inputs[1]); link(result, mix.inputs[2]); result = mix.outputs[0]
    target = t.nodes.new('ShaderNodeTexImage'); target.image = lightmap; t.nodes.active = target
    link(result, t.nodes.new('ShaderNodeOutputMaterial').inputs[0])
    return m

objects = {}
# `back` is the fine mesh turned inside out. Cloth is seen from both sides, and each side has its own light.
for mesh, called, turned in [(m, m['name'], False) for m in gltf['meshes']] + [(m, 'back', True) for m in gltf['meshes'] if m['name'] == 'fine']:
    P, Nn, U, U1, I, M, base = [], [], [], [], [], [], 0
    made = bpy.data.meshes.new(called)
    for k, primitive in enumerate(mesh['primitives']):
        a = primitive['attributes']; p = accessor(a['POSITION'])
        P.append(to_blender(p)); Nn.append(to_blender(accessor(a['NORMAL']))); U.append(accessor(a['TEXCOORD_0']))
        if 'TEXCOORD_1' in a: U1.append(accessor(a['TEXCOORD_1']))
        i = accessor(primitive['indices']).reshape(-1, 3) + base; I.append(i); M.append(np.full(len(i), k)); base += len(p)
        made.materials.append(material(gltf['materials'][primitive['material']]['name']))
    P, Nn, U, I, M = (np.concatenate(x) for x in (P, Nn, U, I, M))
    if turned: I, Nn = I[:, ::-1], -Nn
    made.vertices.add(len(P)); made.vertices.foreach_set('co', P.astype(np.float32).ravel())
    made.loops.add(I.size); made.loops.foreach_set('vertex_index', I.astype(np.int32).ravel())
    made.polygons.add(len(I)); made.polygons.foreach_set('loop_start', np.arange(0, I.size, 3, dtype=np.int32))
    made.polygons.foreach_set('material_index', M.astype(np.int32))
    for name, source in (('UVMap', U), ('Light', np.concatenate(U1) if U1 else None)):
        if source is None: continue
        # glTF counts v from the top of the image, Blender from the bottom.
        corner = source[I.ravel()].copy(); corner[:, 1] = 1 - corner[:, 1]
        made.uv_layers.new(name=name).data.foreach_set('uv', corner.astype(np.float32).ravel())
    made.update(calc_edges=True)
    made.normals_split_custom_set_from_vertices(Nn)
    assert len(made.vertices) == len(P) and len(made.polygons) == len(I)
    o = bpy.data.objects.new(called, made); scene.collection.objects.link(o); objects[called] = o
    o.hide_render = turned
    o['count'] = len(P)

# The street. The model stops at its front wall, but the afternoon sun lands on the paving there and bounces up onto
# the door and the doorway. Never measured itself: the walk lays its own paving at the same height.
street = bpy.data.meshes.new('street')
street.from_pydata([(19.5, -40, -0.87), (60, -40, -0.87), (60, 40, -0.87), (19.5, 40, -0.87)], [], [(0, 1, 2, 3)])
stone = bpy.data.materials.new('street'); stone.use_nodes = True
stone.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.35, 0.33, 0.3, 1)
stone.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 1
street.materials.append(stone)
scene.collection.objects.link(bpy.data.objects.new('street', street))

sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 1; sun.color = (1, 1, 1); sun.angle = math.radians(0.53)
sun_object = bpy.data.objects.new('sun', sun); scene.collection.objects.link(sun_object)
from mathutils import Vector
d = sky['towardsSun']; sun_object.rotation_euler = Vector((d[0], -d[2], d[1])).to_track_quat('Z', 'Y').to_euler()
lamp = bpy.data.lights.new('lamp', 'POINT'); lamp.energy = 4 * math.pi; lamp.shadow_soft_size = 0.04
lamps = []
for spec in info['lamps']:
    x, y, z = spec['position']
    lamps.append(bpy.data.objects.new(spec['name'], lamp)); lamps[-1].location = (x, -z, y); scene.collection.objects.link(lamps[-1])
    lamps[-1].hide_render = True
world = bpy.data.worlds.new('sky'); scene.world = world; world.use_nodes = True
w, h = sky['width'], sky['height']
pixels = np.fromfile(os.path.join(sky_dir, 'sky.bin'), np.float32).reshape(h, w, 4)
# By day the sky is bluer than the ground; upside down it lights the court from below.
assert np.ptp(pixels[:h // 2, :, 2]) < np.ptp(pixels[h // 2:, :, 2]), 'the sky is upside down'
image = bpy.data.images.new('sky', w, h, float_buffer=True, is_data=True); image.pixels.foreach_set(pixels.ravel())
t = world.node_tree; env = t.nodes.new('ShaderNodeTexEnvironment'); env.image = image
background = next(n for n in t.nodes if n.type == 'BACKGROUND'); t.links.new(env.outputs[0], background.inputs[0])

def bake(name, light, mode):
    lean(mode)
    # Blender measures every corner of every triangle, then averages the six or so that meet at a point.
    c.samples = samples if name == 'broad' else max(1, samples // 2)
    r = sky['sunIrradiance'] if light == 'sun' else (0, 0, 0)
    strength = max(r)
    sun.energy = strength; sun.color = [x / strength for x in r] if strength else (1, 1, 1)
    sun_object.hide_render = light != 'sun'
    background.inputs[1].default_value = 1 if light == 'sky' else 0
    for o in lamps: o.hide_render = light != 'lamps'
    o = objects[name]
    objects['back'].hide_render = name != 'back'; objects['fine'].hide_render = name == 'back'
    for other in objects.values(): other.select_set(other == o)
    bpy.context.view_layer.objects.active = o
    settings = dict(type='DIFFUSE', pass_filter={'INDIRECT'} if light == 'sun' else {'DIRECT', 'INDIRECT'}, use_clear=True)
    if name == 'broad':
        bpy.ops.object.bake(**settings, target='IMAGE_TEXTURES', uv_layer='Light', margin=4, margin_type='EXTEND')
        buffer = np.empty(size * size * 4, np.float32); lightmap.pixels.foreach_get(buffer)
        return buffer.reshape(size, size, 4)[::-1, :, :3] * math.pi
    attribute = o.data.color_attributes.get('light') or o.data.color_attributes.new('light', 'FLOAT_COLOR', 'POINT')
    o.data.color_attributes.active_color = attribute
    bpy.ops.object.bake(**settings, target='VERTEX_COLORS')
    buffer = np.empty(o['count'] * 4, np.float32); o.data.color_attributes['light'].data.foreach_get('color', buffer)
    return buffer.reshape(-1, 4)[:, :3] * math.pi

if views:
    r = sky['sunIrradiance']; sun.energy = max(r); sun.color = [x / max(r) for x in r]
    camera = bpy.data.objects.new('camera', bpy.data.cameras.new('camera')); scene.collection.objects.link(camera); scene.camera = camera
    camera.data.sensor_fit = 'VERTICAL'; camera.data.angle = math.radians(60); camera.data.clip_start = 0.05
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.render.resolution_percentage = opt('percent', 100)
    scene.view_settings.view_transform = 'AgX'; scene.view_settings.exposure = math.log2(opt('exposure', 3.5))
    c.use_denoising = '--noisy' not in argv; c.denoiser = 'OPENIMAGEDENOISE'
    for i, v in views.items():
        p, t = (Vector((x[0], -x[2], x[1])) for x in v)
        camera.location = p; camera.rotation_euler = (p - t).to_track_quat('Z', 'Y').to_euler()
        scene.render.filepath = os.path.join(out, f'{i}-truth.png')
        at = time.time(); bpy.ops.render.render(write_still=True); print('RENDERED', i, round(time.time() - at), 's', flush=True)
    sys.exit()

def normals(name):
    # Cycles' own normals, so that combine.py leans the same way as the bake did.
    lean(0)
    o = objects[name]
    for other in objects.values(): other.select_set(other == o)
    bpy.context.view_layer.objects.active = o
    c.samples = 1
    common = dict(type='NORMAL', normal_space='OBJECT', use_clear=True)
    if name == 'broad':
        bpy.ops.object.bake(**common, target='IMAGE_TEXTURES', uv_layer='Light', margin=4, margin_type='EXTEND')
        buffer = np.empty(size * size * 4, np.float32); lightmap.pixels.foreach_get(buffer); n = buffer.reshape(size, size, 4)[::-1, :, :3]
    else:
        attribute = o.data.color_attributes.get('light') or o.data.color_attributes.new('light', 'FLOAT_COLOR', 'POINT')
        o.data.color_attributes.active_color = attribute
        bpy.ops.object.bake(**common, target='VERTEX_COLORS')
        buffer = np.empty(o['count'] * 4, np.float32); o.data.color_attributes['light'].data.foreach_get('color', buffer); n = buffer.reshape(-1, 4)[:, :3]
    c.samples = samples
    (n * 2 - 1).astype(np.float16).tofile(os.path.join(out, f'{name}-normal.f16'))

lean(1)
assert fi[0].is_linked and fi[1].is_linked, 'the leaning normal is not wired up'
timing = {}
for name in opt('only', 'broad,fine,back').split(','):
    if name != 'back' and not os.path.exists(os.path.join(out, f'{name}-normal.f16')): normals(name)
    for light in opt('layers', 'sun,sky,lamps').split(','):
        # The backs get no direction: one pass along the normal.
        for mode in range(1 if name == 'back' or '--flat' in argv else 4):
            # A stopped bake carries on where it was. Delete a pass's file to bake it again.
            if os.path.exists(os.path.join(out, f'{name}-{light}-{mode}.f16')): continue
            at = time.time()
            result = bake(name, light, mode)
            timing[f'{name} {light} {mode}'] = round(time.time() - at, 1)
            result.astype(np.float16).tofile(os.path.join(out, f'{name}-{light}-{mode}.f16'))
            print('BAKED', name, light, mode, timing[f'{name} {light} {mode}'], 's, mean', result.mean(), 'max', result.max(), flush=True)
json.dump({'size': size, 'samples': samples, 'bounces': bounces, 'seconds': timing, 'sky': sky}, open(os.path.join(out, 'bake.json'), 'w'), indent=1)
