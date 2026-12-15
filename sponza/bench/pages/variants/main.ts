/**
 * Interactive viewer for the size variants (served by `node bench/viewer.ts`).
 *
 * Every variant is loaded once with the bench loader (AVIF textures, meshopt) and kept as a hidden root in ONE scene, so
 * flipping between variants is only a visibility switch: same camera, same lights, same renderer. This is a viewing page for
 * people. It is not a timed bench and it takes no GPU lock.
 *
 * Query: variants=a,b,c (any registered source id; the first is the default reference unless ref= is given), ref=<id>,
 *        keep=<n> (variants kept in GPU memory besides the reference, default 2).
 * Hash:  #cam=x,y,z,qx,qy,qz,qw,yfov&v=<id>&light=grazing&diff=1 (written as you move; reload or share it).
 */
import { HalfFloatType, MeshBasicNodeMaterial, PerspectiveCamera, QuadMesh, RenderTarget, Scene, type Group, type Object3D } from 'three/webgpu';
import { abs, texture, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { camerasFromGltf, type ViewCamera } from '../common/cameras.ts';
import { applyLighting, type LightingMode } from '../common/lighting.ts';
import { createRenderer, gpuIdle, loadScene } from '../common/scene.ts';

const query = new URLSearchParams(location.search);
/** The four numbers that matter for "is it too much GPU memory": a Sponza with its textures is several hundred MB. */
const KEEP_BESIDES_REFERENCE = Number(query.get('keep') ?? 2);
const DIFF_GAIN = 8;
const ORBIT_DISTANCE = 2; // metres in front of the camera that dragging turns around

// Plain-language one-liners for the known sources. Anything else gets a generic line.
const DESCRIPTIONS: Record<string, string> = {
  'budget-std': 'The reference: Standard as built. 12-bit normals and tangents, second UV set kept.',
  'budget-std-q8': '8-bit normals and tangents, second UV set kept.',
  'budget-std-q8-nouv2': '8-bit normals and tangents, no second UV set.',
  'budget-std-q8-nouv2-notan': '8-bit normals, no second UV set, no tangents (the shader works them out).',
  'budget-snap-q8-nouv2': 'Near-identical repeated parts replaced by copies of one master; 8-bit normals and tangents, no second UV set.',
  'budget-snap-q8-nouv2-notan': 'Repeated parts snapped to one master; 8-bit normals, no second UV set, no tangents.',
  'budget-snap-q8-nouv2-notan-simplify-0.5mm-lock': 'The row above, plus mesh simplification at 0.5 mm (borders kept).',
  'budget-quick-etc1s': 'Quick version: snapped geometry as in row 5, with every texture in ETC1S (smallest set, roughest normal maps).',
  'budget-lite-nobake-test': 'Ultra-light test control: row 5 with the second-floor column capitals simplified to about 3% of their triangles (1 cm), still with Intel\'s normal maps.',
  'budget-lite-bake-test': 'Ultra-light test: the same simplified column capitals, each with its own normal map baked from the full-detail capital (flip with the row above to see what the bake brings back).',
  'budget-lite-bake-test-4mm': 'Ultra-light test, milder: column capitals simplified at 4 mm, with baked normal maps.',
  'budget-lite-authored': 'Hand-made low-poly masters (sponza/authored/, imported with src/bake/import.ts): each authored part and all its copies drawn from the low mesh with its own baked normal map. Shown only after an import.',
  'budget-lite-nobake-test-4mm': 'Ultra-light test control, milder: column capitals simplified at 4 mm, Intel\'s normal maps.',
  'standard-base-meshopt':'Standard before any size lever (the plain Standard build, compressed).',
};
function describe(id: string): string {
  if (DESCRIPTIONS[id]) return DESCRIPTIONS[id];
  if (id.startsWith('textures-')) return `Texture format study: ${id.slice('textures-'.length)}.`;
  if (id.startsWith('optimize-')) return `Mesh optimisation study: ${id.slice('optimize-'.length)}.`;
  return 'Custom source.';
}

interface VariantInfo {
  id: string;
  url?: string;
  geometryBytes?: number;
  textureBytes?: number;
  error?: string;
  state: 'idle' | 'loading' | 'loaded' | 'evicted';
  /** Download + decode, and the first GPU upload, in ms. */
  loadMs?: number;
  lastUsed: number;
}
interface Loaded {
  root: Group;
  json: unknown;
}
interface CameraConfig {
  intel: ViewCamera[];
  close: Array<{ group: string; cameras: ViewCamera[] }>;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const mb = (bytes: number): string => (bytes / 1e6).toFixed(1);

async function main(): Promise<void> {
  // ---- what to show -----------------------------------------------------------------------------------------------
  const config = (await (await fetch(`/__viewer/config${query.get('variants') ? `?variants=${query.get('variants')}` : ''}`)).json()) as {
    variants: Array<{ id: string; url?: string; geometryBytes?: number; textureBytes?: number; error?: string }>;
    cameras: CameraConfig;
  };
  const variants: VariantInfo[] = config.variants.map((v) => ({ ...v, state: 'idle', lastUsed: 0 }));
  const referenceId = query.get('ref') ?? variants.find((v) => !v.error)?.id ?? variants[0].id;
  const byId = new Map(variants.map((v) => [v.id, v]));
  if (!byId.get(referenceId)?.url) throw new Error(`The reference "${referenceId}" is not available: ${byId.get(referenceId)?.error ?? 'not in the list'}`);

  // ---- state kept in the address bar ------------------------------------------------------------------------------
  const hash = new URLSearchParams(location.hash.slice(1));
  let selectedId = hash.get('v') && byId.get(hash.get('v')!)?.url ? hash.get('v')! : referenceId;
  let lighting: LightingMode = hash.get('light') === 'grazing' ? 'grazing' : 'default';
  let diffMode = hash.get('diff') === '1';
  let flipped = false; // Space: showing the reference instead of the selected variant

  // ---- renderer, scene, camera ------------------------------------------------------------------------------------
  const { renderer, info } = await createRenderer(innerWidth, innerHeight, false, true);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  document.body.prepend(renderer.domElement);
  const scene = new Scene();
  let lightObjects: Object3D[] = [];
  const setLighting = (mode: LightingMode): void => {
    for (const object of lightObjects) object.removeFromParent();
    const before = new Set(scene.children);
    applyLighting(scene, mode);
    lightObjects = scene.children.filter((child) => !before.has(child));
    lighting = mode;
  };
  setLighting(lighting);

  const camera = new PerspectiveCamera(50, innerWidth / innerHeight, 0.02, 500);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false; // damping would keep asking for frames after you let go
  controls.minDistance = 0.001;
  controls.maxDistance = 1e4;
  let dirty = true;
  const aimAhead = (): void => {
    // Orbit around a point a little in front of the camera, so dragging turns your head rather than swinging round the building.
    const forward = camera.getWorldDirection(camera.position.clone());
    controls.target.copy(camera.position).addScaledVector(forward, ORBIT_DISTANCE);
  };
  const setCamera = (view: ViewCamera): void => {
    camera.position.set(...view.position);
    camera.quaternion.set(...view.quaternion);
    camera.fov = (view.yfov * 180) / Math.PI;
    camera.near = Math.max(view.znear, 0.02);
    camera.far = Math.max(view.zfar, 100);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    aimAhead();
    controls.update();
    dirty = true;
    writeHash();
  };
  const camHash = hash.get('cam')?.split(',').map(Number);
  if (camHash && camHash.length === 8 && camHash.every(Number.isFinite)) {
    setCamera({ name: 'shared', position: camHash.slice(0, 3) as [number, number, number], quaternion: camHash.slice(3, 7) as [number, number, number, number], yfov: camHash[7], znear: 0.02, zfar: 500 });
  } else if (config.cameras.intel[0]) {
    setCamera(config.cameras.intel[0]);
  }
  controls.addEventListener('change', () => (dirty = true));
  controls.addEventListener('end', () => { aimAhead(); writeHash(); });

  // ---- targets for the difference view ----------------------------------------------------------------------------
  const makeTarget = (): RenderTarget => new RenderTarget(Math.floor(innerWidth * renderer.getPixelRatio()), Math.floor(innerHeight * renderer.getPixelRatio()), { type: HalfFloatType, samples: 4, depthBuffer: true });
  let targetA = makeTarget();
  let targetB = makeTarget();
  const diffMaterial = new MeshBasicNodeMaterial();
  const diffQuad = new QuadMesh(diffMaterial);
  const rebuildDiffMaterial = (): void => {
    diffMaterial.colorNode = vec4(abs(texture(targetA.texture).sub(texture(targetB.texture))).rgb.mul(DIFF_GAIN), 1);
    diffMaterial.needsUpdate = true;
    diffQuad.material = diffMaterial;
  };
  rebuildDiffMaterial();

  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    targetA.dispose();
    targetB.dispose();
    targetA = makeTarget();
    targetB = makeTarget();
    rebuildDiffMaterial();
    dirty = true;
  });

  // ---- loading ----------------------------------------------------------------------------------------------------
  const loaded = new Map<string, Loaded>();
  const hideAll = (): void => loaded.forEach((l) => (l.root.visible = false));
  let warming = false; // the frame loop leaves the canvas alone while a variant is being uploaded off screen
  let queue: Promise<unknown> = Promise.resolve();
  const pending = new Map<string, Promise<Loaded>>();

  function ensureLoaded(id: string): Promise<Loaded> {
    const existing = loaded.get(id);
    if (existing) return Promise.resolve(existing);
    const inFlight = pending.get(id);
    if (inFlight) return inFlight;
    const variant = byId.get(id)!;
    if (!variant.url) return Promise.reject(new Error(variant.error ?? 'not available'));
    // One at a time: two decodes at once only slow each other down and double the peak memory.
    const job = queue.then(async () => {
      variant.state = 'loading';
      renderPanel();
      const started = performance.now();
      const scene3d = await loadScene(renderer, variant.url!);
      scene3d.root.visible = false;
      scene.add(scene3d.root);
      // Compile its materials and upload its textures now, into an off-screen target, so the first flip to it is instant.
      warming = true;
      hideAll();
      scene3d.root.visible = true;
      renderer.setRenderTarget(targetA);
      await renderer.compileAsync(scene, camera);
      renderer.render(scene, camera);
      await gpuIdle(renderer);
      renderer.setRenderTarget(null);
      scene3d.root.visible = false;
      warming = false;
      const entry = { root: scene3d.root, json: scene3d.json };
      loaded.set(id, entry);
      variant.state = 'loaded';
      variant.loadMs = performance.now() - started;
      variant.lastUsed = performance.now();
      evict();
      renderPanel();
      dirty = true;
      return entry;
    });
    queue = job.catch(() => undefined);
    const tracked = job.catch((error: unknown) => {
      warming = false;
      variant.state = 'idle';
      variant.error = error instanceof Error ? error.message : String(error);
      renderPanel();
      throw error;
    }).finally(() => pending.delete(id));
    pending.set(id, tracked);
    return tracked;
  }

  /** Keeps the reference, the shown variant and the most recently used others; frees the rest from GPU memory. */
  function evict(): void {
    const others = [...loaded.keys()].filter((id) => id !== referenceId && id !== selectedId).sort((a, b) => byId.get(a)!.lastUsed - byId.get(b)!.lastUsed);
    const allowed = Math.max(0, KEEP_BESIDES_REFERENCE - (selectedId === referenceId ? 0 : 1));
    while (others.length > allowed) {
      const id = others.shift()!;
      const entry = loaded.get(id)!;
      entry.root.removeFromParent();
      entry.root.traverse((object) => {
        const mesh = object as { geometry?: { dispose(): void }; material?: unknown };
        mesh.geometry?.dispose();
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (!material) continue;
          for (const value of Object.values(material as object)) (value as { isTexture?: boolean; dispose?(): void })?.isTexture && (value as { dispose(): void }).dispose();
          (material as { dispose(): void }).dispose();
        }
      });
      loaded.delete(id);
      byId.get(id)!.state = 'evicted';
    }
  }

  // ---- drawing ----------------------------------------------------------------------------------------------------
  /** The variant on screen right now (not used in difference mode). */
  const displayedId = (): string => (flipped ? referenceId : selectedId);

  function drawFrame(): void {
    const reference = loaded.get(referenceId);
    const selected = loaded.get(selectedId);
    if (diffMode && reference && selected && selectedId !== referenceId) {
      // |selected - reference| x 8, from two renders of the same camera and light.
      hideAll();
      selected.root.visible = true;
      renderer.setRenderTarget(targetA);
      renderer.render(scene, camera);
      selected.root.visible = false;
      reference.root.visible = true;
      renderer.setRenderTarget(targetB);
      renderer.render(scene, camera);
      reference.root.visible = false;
      renderer.setRenderTarget(null);
      diffQuad.render(renderer);
      return;
    }
    const shown = loaded.get(displayedId()) ?? reference;
    hideAll();
    if (shown) shown.root.visible = true;
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }

  // ---- movement: WASD walks, Q/E down and up ----------------------------------------------------------------------
  const down = new Set<string>();
  let last = performance.now();
  let hashTimer = 0;
  function loop(now: number): void {
    requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (down.size) {
      const speed = (down.has('shift') ? 12 : 3) * dt;
      const forward = camera.getWorldDirection(camera.position.clone()).setY(0);
      if (forward.lengthSq() > 1e-6) forward.normalize();
      const right = forward.clone().cross(camera.up);
      const step = camera.position.clone().multiplyScalar(0);
      if (down.has('w')) step.addScaledVector(forward, speed);
      if (down.has('s')) step.addScaledVector(forward, -speed);
      if (down.has('d')) step.addScaledVector(right, speed);
      if (down.has('a')) step.addScaledVector(right, -speed);
      if (down.has('e')) step.y += speed;
      if (down.has('q')) step.y -= speed;
      if (step.lengthSq() > 0) {
        camera.position.add(step);
        controls.target.add(step);
        dirty = true;
        clearTimeout(hashTimer);
        hashTimer = window.setTimeout(writeHash, 250);
      }
    }
    if (warming || !dirty) return;
    dirty = false;
    controls.update();
    drawFrame();
    updateBanner();
  }

  // ---- UI ---------------------------------------------------------------------------------------------------------
  function writeHash(): void {
    const q = camera.quaternion;
    const p = camera.position;
    const state = new URLSearchParams({
      cam: [...p.toArray(), q.x, q.y, q.z, q.w, (camera.fov * Math.PI) / 180].map((n) => Number(n.toFixed(5))).join(','),
      v: selectedId,
    });
    if (lighting === 'grazing') state.set('light', 'grazing');
    if (diffMode) state.set('diff', '1');
    history.replaceState(null, '', `${location.pathname}${location.search}#${state}`);
  }

  function renderPanel(): void {
    const rows = $('rows');
    rows.textContent = '';
    variants.forEach((v, index) => {
      const row = document.createElement('div');
      row.className = `row${v.id === selectedId ? ' selected' : ''}${v.url ? '' : ' unavailable'}`;
      const status = v.error ? `Not available: ${v.error.split('\n')[0].slice(0, 120)}`
        : v.state === 'loading' ? 'Loading...'
        : v.state === 'loaded' ? `Ready, loaded in ${((v.loadMs ?? 0) / 1000).toFixed(1)} s`
        : v.state === 'evicted' ? 'Freed from GPU memory (loads again when picked)'
        : 'Not loaded yet';
      const total = (v.geometryBytes ?? 0) + (v.textureBytes ?? 0);
      row.innerHTML = `<div class="key">${index < 9 ? index + 1 : ''}</div>
        <div class="name">${v.id}${v.id === referenceId ? ' (reference)' : ''}</div>
        <div class="desc">${describe(v.id)}</div>
        <div class="meta">${v.url ? `Geometry <b>${mb(v.geometryBytes!)} MB</b> + textures <b>${mb(v.textureBytes!)} MB</b> = <b>${mb(total)} MB</b> download` : ''} <span class="state">${status}</span></div>`;
      if (v.url) row.addEventListener('click', () => select(v.id));
      rows.appendChild(row);
    });
    $('memory').textContent = `To keep GPU memory in check, only the reference plus the ${KEEP_BESIDES_REFERENCE} most recently used variants stay loaded (open with ?keep=N to change). Others reload when you pick them.`;
    $('light-default').classList.toggle('on', lighting === 'default');
    $('light-grazing').classList.toggle('on', lighting === 'grazing');
    $('diff').classList.toggle('on', diffMode);
  }

  function updateBanner(): void {
    const banner = $('banner');
    const loading = [...pending.keys()];
    const wait = loading.length ? `<small>Loading ${loading.join(', ')}...</small>` : '';
    if (diffMode && selectedId !== referenceId) {
      banner.className = 'diff';
      banner.innerHTML = `Difference x${DIFF_GAIN}: ${selectedId} against ${referenceId}<small>Black means identical. Brighter means a bigger change.</small>${wait}`;
      return;
    }
    const id = displayedId();
    const waitingForShown = !loaded.has(id);
    banner.className = id === referenceId ? 'reference' : '';
    banner.innerHTML = `${waitingForShown ? 'Loading ' : ''}${id}${id === referenceId ? ' (reference)' : ''}<small>${lighting === 'grazing' ? 'Grazing light' : 'Flat light'}${flipped ? ' - Space flips back' : ''}</small>${wait}`;
  }

  async function select(id: string): Promise<void> {
    const variant = byId.get(id);
    if (!variant?.url) return;
    selectedId = id;
    flipped = false;
    variant.lastUsed = performance.now();
    writeHash();
    renderPanel();
    dirty = true;
    $('status').textContent = loaded.has(id) ? '' : `Loading ${id}...`;
    try {
      await ensureLoaded(id);
      variant.lastUsed = performance.now();
    } catch (error) {
      $('status').textContent = `Could not load ${id}: ${error instanceof Error ? error.message.split('\n')[0] : error}`;
      return;
    }
    if (selectedId === id) $('status').textContent = '';
    dirty = true;
    updateBanner();
  }

  function setLightingMode(mode: LightingMode): void {
    setLighting(mode);
    renderPanel();
    writeHash();
    dirty = true;
  }
  $('light-default').addEventListener('click', () => setLightingMode('default'));
  $('light-grazing').addEventListener('click', () => setLightingMode('grazing'));
  const toggleDiff = (): void => {
    diffMode = !diffMode;
    if (diffMode) void ensureLoaded(referenceId).then(() => (dirty = true));
    renderPanel();
    writeHash();
    dirty = true;
  };
  $('diff').addEventListener('click', toggleDiff);

  // Camera buttons: Intel's six, then every close-view list the benches wrote.
  config.cameras.intel.forEach((view, index) => {
    const button = document.createElement('button');
    button.textContent = `Intel ${index + 1}`;
    button.title = view.name;
    button.addEventListener('click', () => setCamera(view));
    $('intel').appendChild(button);
  });
  const closeSelect = $<HTMLSelectElement>('close');
  const closeViews: ViewCamera[] = [];
  for (const group of config.cameras.close) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.group;
    for (const view of group.cameras) {
      const option = document.createElement('option');
      option.value = String(closeViews.length);
      option.textContent = view.name;
      closeViews.push(view);
      optgroup.appendChild(option);
    }
    closeSelect.appendChild(optgroup);
  }
  closeSelect.addEventListener('change', () => {
    if (closeSelect.value !== '') setCamera(closeViews[Number(closeSelect.value)]);
    closeSelect.blur(); // so the number keys keep picking variants
  });

  // Keys. Space: a quick tap latches the reference, holding it shows the reference only while held.
  let spaceDownAt = 0;
  addEventListener('keydown', (event) => {
    if ((event.target as HTMLElement)?.tagName === 'SELECT') return;
    const key = event.key.toLowerCase();
    if (event.key === ' ') {
      event.preventDefault();
      if (event.repeat || diffMode) return;
      spaceDownAt = performance.now();
      flipped = !flipped;
      dirty = true;
    } else if (/^[1-9]$/.test(event.key)) {
      const variant = variants[Number(event.key) - 1];
      if (variant) void select(variant.id);
    } else if (key === 'l') setLightingMode(lighting === 'default' ? 'grazing' : 'default');
    else if (key === 'd') toggleDiff();
    else if (key === 'h') $('panel').style.display = $('panel').style.display === 'none' ? '' : 'none';
    else if (['w', 'a', 's', 'd', 'q', 'e'].includes(key) && !event.metaKey && !event.ctrlKey) down.add(key);
    if (event.shiftKey) down.add('shift');
  });
  addEventListener('keyup', (event) => {
    const key = event.key.toLowerCase();
    if (event.key === ' ' && performance.now() - spaceDownAt > 350) {
      flipped = !flipped; // it was a hold, so go back on release
      dirty = true;
    }
    down.delete(key);
    if (!event.shiftKey) down.delete('shift');
  });
  addEventListener('blur', () => down.clear());

  // ---- go ---------------------------------------------------------------------------------------------------------
  renderPanel();
  updateBanner();
  requestAnimationFrame(loop);
  $('status').textContent = `Loading the reference (${referenceId})...`;
  const reference = await ensureLoaded(referenceId);
  if (!camHash && !config.cameras.intel[0]) {
    const own = camerasFromGltf(reference.json as never);
    if (own[0]) setCamera(own[0]);
  }
  await select(selectedId);
  $('status').textContent = '';
  // Hand the test harness what it needs; nothing here is used by the page itself.
  Object.assign(globalThis, { __viewer: { info, select, toggleDiff, setLightingMode, loadedIds: () => [...loaded.keys()], displayedId, setFlipped: (f: boolean) => { flipped = f; dirty = true; } } });
}

main().catch((error: unknown) => {
  const fatal = $('fatal');
  fatal.style.display = 'flex';
  fatal.textContent = `The viewer could not start.\n\n${error instanceof Error ? error.message : String(error)}`;
  console.error(error);
});
