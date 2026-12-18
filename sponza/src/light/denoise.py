# Step 3b of the lit building: cleans the raw lightmap passes, so that the bake can do with few samples.
#
#   blender -b --factory-startup -P src/light/denoise.py -- <raw folder> [layers, such as sun,sky,lamps]
#
# Overwrites broad-<light>-<n>.f16 with Open Image Denoise's version, guided by the baked normals. Light kept per
# vertex is left alone: its points have no neighbours in an image.
import bpy, os, sys, time
import numpy as np
argv = sys.argv[sys.argv.index('--') + 1:]
raw = os.path.abspath(argv[0])
size = round((os.path.getsize(f'{raw}/broad-normal.f16') / 6) ** 0.5)
scene = bpy.context.scene
scene.render.resolution_x = scene.render.resolution_y = size; scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'OPEN_EXR'; scene.render.image_settings.color_depth = '32'
scene.render.image_settings.color_management = 'OVERRIDE'
scene.view_settings.view_transform = 'Raw'
tree = bpy.data.node_groups.new('Denoise', 'CompositorNodeTree'); scene.compositing_node_group = tree
tree.interface.new_socket('Image', in_out='OUTPUT', socket_type='NodeSocketColor')
def picture(name):
    return bpy.data.images.new(name, size, size, alpha=True, float_buffer=True, is_data=True)
def load(image, file):
    v = np.fromfile(f'{raw}/{file}', np.float16).reshape(size, size, 3).astype(np.float32)[::-1]
    image.pixels.foreach_set(np.concatenate([v, np.ones((size, size, 1), np.float32)], -1).ravel()); image.update()
light, normal = picture('light'), picture('normal')
load(normal, 'broad-normal.f16')
a = tree.nodes.new('CompositorNodeImage'); a.image = light
b = tree.nodes.new('CompositorNodeImage'); b.image = normal
d = tree.nodes.new('CompositorNodeDenoise'); o = tree.nodes.new('NodeGroupOutput')
tree.links.new(a.outputs['Image'], d.inputs['Image']); tree.links.new(b.outputs['Image'], d.inputs['Normal']); tree.links.new(d.outputs[0], o.inputs[0])
temporary = f'{raw}/denoised.exr'; scene.render.filepath = temporary
for kind in (argv[1] if len(argv) > 1 else 'sun,sky,lamps').split(','):
    for mode in range(4):
        at = time.time(); file = f'broad-{kind}-{mode}.f16'
        if not os.path.exists(f'{raw}/{file}'): continue  # a flat bake has only the first
        load(light, file)
        bpy.ops.render.render(write_still=True)
        result = bpy.data.images.load(temporary); result.colorspace_settings.name = 'Non-Color'
        v = np.empty(size * size * 4, np.float32); result.pixels.foreach_get(v); bpy.data.images.remove(result)
        v = np.maximum(v.reshape(size, size, 4)[::-1, :, :3], 0)
        before = np.fromfile(f'{raw}/{file}', np.float16).astype(np.float32).mean()
        v.astype(np.float16).tofile(f'{raw}/{file}')
        print(f'DENOISED {file} mean {before:.4f} -> {v.mean():.4f}, {time.time() - at:.0f} s', flush=True)
os.remove(temporary)
