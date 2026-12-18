import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePngRgba } from '../src/psd.mjs';
import { decodePngRgba } from '../character-rig/phase2b/png.mjs';
import { editProject, makePart, newProject, parseProject, readImage, redo, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { classifyPart, proposeLayerOrder, resolveLayerEdges } from '../character-rig/phase-r2/parts.mjs';
import { checkSourcePlacement, matchImagePlacement } from '../character-rig/phase-r2/placement.mjs';
import { proposeSkeleton } from '../character-rig/phase-r2/skeleton.mjs';
import { acceptAssembly, planAssembly } from '../character-rig/phase-r2/assembly.mjs';
import { assemblyGeometry, proposeAssignment } from '../character-rig/phase-r2/assignment.mjs';
import { humanTemplate } from '../character-rig/phase4/rig.mjs';
import { imagePoint, imageTransform } from '../character-rig/phase1/desktop/scene.mjs';
import { registerImportedParts } from '../character-rig/phase-r2/state.mjs';

const decode = async bytes => decodePngRgba(Buffer.from(bytes));

async function asset(name, width = 16, height = 16, color = [100, 150, 190, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set(color, offset);
  return readImage(new File([encodePngRgba({ width, height, data })], name + '.png'), decode);
}

test('assembly metadata promotes only edited projects and follows save, undo and deletion', async () => {
  const old = newProject(), image = await asset('左手');
  assert.equal((await parseProject(serializeProject(old), decode)).version, 1);
  const part = makePart(image, old.present.canvas);
  const project = editProject(old, state => {
    state.parts.push(part);
    registerImportedParts(state, [part], [], true);
  }, [image]);
  assert.equal(project.version, 3);
  const restored = await parseProject(serializeProject(project), decode);
  assert.deepEqual(restored.present.assembly, project.present.assembly);
  assert.equal(undo(restored).present.assembly, undefined);
  assert.deepEqual(redo(undo(restored)).present.assembly, restored.present.assembly);
  const deleted = editProject(restored, state => { state.parts = []; });
  assert.deepEqual(deleted.present.assembly, { parts: {}, order: [] });
  assert.deepEqual((await parseProject(serializeProject(deleted), decode)).present, deleted.present);
});

test('local image matching places a unique transparent pattern and rejects a repeated pattern', async () => {
  const source = { width: 20, height: 16, imageWidth: 20, imageHeight: 16, data: new Uint8ClampedArray(20 * 16 * 4) };
  for (let y = 0; y < 16; y++) for (let x = 0; x < 20; x++) {
    source.data.set([x * 11 % 255, y * 17 % 255, (x * 19 + y * 13) % 255, 255], (y * 20 + x) * 4);
  }
  const artwork = { width: 80, height: 72, imageWidth: 80, imageHeight: 72, data: new Uint8ClampedArray(80 * 72 * 4) };
  const paint = (left, top) => {
    for (let y = 0; y < 16; y++) artwork.data.set(source.data.subarray(y * 80, (y + 1) * 80), ((y + top) * 80 + left) * 4);
  };
  const part = makePart(await asset('左手', 20, 16), { width: 80, height: 72 });
  paint(7, 12);
  const placed = matchImagePlacement(artwork, source, part);
  assert.ok(placed);
  assert.ok(Math.abs(placed.x - 17) < 1.1 && Math.abs(placed.y - 20) < 1.1);
  assert.equal(checkSourcePlacement(artwork, source, { ...part, ...placed }).supported, true);
  assert.equal(checkSourcePlacement(artwork, source, part).supported, false);
  paint(48, 42);
  assert.equal(matchImagePlacement(artwork, source, part), null);
});

test('classification distinguishes trustworthy origin, body sides, and contradictory order', () => {
  const part = { name: 'UpperArmL' };
  assert.equal(classifyPart(part, {}, null).side, 'left');
  const source = { kind: 'gemini', part: 'limb-2', inputSha256: '1'.repeat(64) };
  assert.equal(classifyPart(part, { source }, { sha256: source.inputSha256 }).kind, 'deform');
  assert.equal(classifyPart(part, { source }, { sha256: '2'.repeat(64) }).stale, true);
  assert.deepEqual(resolveLayerEdges(['a', 'b'], [['a', 'b'], ['b', 'a']]), { order: ['a', 'b'], conflict: true });
  const layers = [{ id: 'front', visible: true }, { id: 'back', visible: true }];
  const bounds = { left: 0, top: 0, right: 4, bottom: 4 };
  const rows = new Map([['front', { tag: classifyPart({ name: '前髪' }, {}, null), bounds }],
    ['back', { tag: classifyPart({ name: '後ろ髪' }, {}, null), bounds }]]);
  assert.deepEqual(proposeLayerOrder(layers, rows, new Set(['front', 'back'])).order, ['back', 'front']);
  assert.deepEqual(proposeLayerOrder(layers, rows, new Set(['front'])).order, ['front', 'back']);
});

test('skeleton generation respects existing rigs and reports cropped and cancelled detection', async () => {
  const state = { canvas: { width: 100, height: 100 }, parts: [] };
  const original = { width: 100, height: 100 };
  const out = { width: 100, height: 100, bottomClipped: true, joints: {} };
  for (const [side, x] of [['r', 32], ['l', 68]]) {
    for (const [joint, dx, y] of [['eye', 0, 12], ['shoulder', 0, 29], ['hip', 0, 58], ['elbow', 0, 46], ['wrist', 0, 64]]) {
      out.joints[side + '_' + joint] = { x: x + dx, y, confidence: 0.95 };
    }
  }
  const result = await proposeSkeleton(state, original, async () => out);
  assert.ok(result.skeleton.bones.length < 20);
  assert.ok(result.skeleton.bones.length >= 10);
  assert.ok(Object.values(result.joints).includes('estimated'));
  assert.ok(Object.values(result.joints).includes('detected'));
  const existing = { ...state, ...result.skeleton };
  assert.deepEqual(await proposeSkeleton(existing, original, () => assert.fail('duplicate detection')), { existing: true, warning: null });
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(proposeSkeleton(state, original, async () => out, ctl.signal), { name: 'AbortError' });
});

test('a rigid part binds without changing its rest placement, and an arm keeps two candidate bones', async () => {
  const canvas = { width: 100, height: 100 }, bones = humanTemplate(canvas);
  const rig = assemblyGeometry({ canvas, bones });
  const part = makePart(await asset('左手'), canvas);
  part.x = 69; part.y = 48;
  part.transform = { rotationDeg: 35, scaleX: 1.3, scaleY: 0.9, flipX: true };
  const tag = classifyPart(part, {}, null);
  const row = { tag, placed: true, bounds: { left: 63, top: 45, right: 77, bottom: 53 } };
  const assigned = proposeAssignment(part, row, rig);
  assert.equal(assigned.status, 'assigned');
  assert.equal(bones.find(bone => bone.id === assigned.boneId).roleId, 'hand.left');
  const point = p => imagePoint(imageTransform(p), 0, 0);
  assert.deepEqual(point({ ...part, boneId: assigned.boneId }), point(part));
  assert.equal(proposeAssignment(part, { ...row, bounds: { left: 24, top: 44, right: 36, bottom: 54 } }, rig).status, 'unresolved');
  const arm = proposeAssignment(part, { placed: true, tag: classifyPart({ name: '左腕' }, {}, null),
    bounds: { left: 58, top: 21, right: 77, bottom: 46 } }, rig);
  assert.equal(arm.status, 'candidate');
  assert.deepEqual(arm.influences.map(id => bones.find(bone => bone.id === id).roleId), ['upperArm.left', 'forearm.left']);
  const skirt = proposeAssignment(part, { placed: true, tag: classifyPart({ name: 'スカート' }, {}, null),
    bounds: { left: 38, top: 46, right: 62, bottom: 65 } }, rig);
  assert.equal(skirt.status, 'candidate');
  assert.equal(skirt.boneId, undefined);
  assert.equal(bones.find(bone => bone.id === skirt.swing.parentId).roleId, 'pelvis');
  assert.equal(classifyPart({ name: 'upper_arm_left' }, {}, null).side, 'left');
  assert.equal(proposeAssignment({ ...part, locked: true }, row, rig).status, 'preserved');
});

test('assembly is transactional, retains manual offsets, rejects stale results and exports no edit metadata', async () => {
  const old = newProject(), origin = await asset('原画', 100, 100);
  const hand = await asset('左手');
  hand.source = { kind: 'gemini', part: 'body-3', sha256: hand.sha256, inputSha256: origin.sha256 };
  const lockedImage = await asset('右手');
  const canvas = { width: 100, height: 100 };
  const part = { ...makePart(hand, canvas), x: 69, y: 48 };
  const locked = { ...makePart(lockedImage, canvas), x: 31, y: 48, locked: true };
  const project = editProject(old, state => {
    Object.assign(state, { canvas, bones: humanTemplate(canvas), trialPose: [],
      original: { assetId: origin.id, visible: true, opacity: 0.5, layer: 'back' } });
    state.parts.push(part, locked);
    registerImportedParts(state, [part, locked], [], true);
  }, [origin, hand, lockedImage]);
  const swatch = { width: 16, height: 16, imageWidth: 16, imageHeight: 16, data: new Uint8ClampedArray(16 * 16 * 4) };
  const art = { width: 100, height: 100, imageWidth: 100, imageHeight: 100, data: new Uint8ClampedArray(100 * 100 * 4) };
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const color = [15 * x, 15 * y, (x + y) * 7 % 255, 255];
    swatch.data.set(color, (16 * y + x) * 4);
    art.data.set(color, (100 * (40 + y) + 61 + x) * 4);
  }
  const rasters = new Map([[origin.id, art], [hand.id, swatch]]);
  const plan = await planAssembly(project, { rasters });
  assert.equal(project.present.parts[0].boneId, undefined);
  const applied = acceptAssembly(project, plan);
  assert.equal(applied.present.bones.find(bone => bone.id === applied.present.parts[0].boneId).roleId, 'hand.left');
  assert.deepEqual(applied.present.parts[1], project.present.parts[1]);
  assert.deepEqual(undo(applied).present, project.present);
  assert.deepEqual(redo(undo(applied)).present, applied.present);
  assert.equal((await planAssembly(applied)).result, applied);
  const changed = editProject(applied, state => { state.parts[0].x += 6; state.parts[0].boneId = null; });
  assert.throws(() => acceptAssembly(changed, plan), /やり直/);
  const retry = await planAssembly(changed, { targetIds: [part.id] });
  assert.equal(retry.result.present.parts[0].x, 75);
  assert.equal(retry.result.present.parts[0].boneId, null);
  assert.deepEqual(retry.result.present.parts[1], locked);
  assert.deepEqual((await parseProject(serializeProject(retry.result), decode)).present, retry.result.present);
  const ctrl = new AbortController();
  await assert.rejects(planAssembly(project, { signal: ctrl.signal, onPart() { ctrl.abort(); } }), { name: 'AbortError' });
  const { exportRuntime } = await import('../character-rig/phase2a/project.mjs');
  const runtime = JSON.parse(await (await exportRuntime(applied)).text());
  assert.equal(runtime.character.assembly, undefined);
  assert.equal(runtime.character.parts[0].boneId, applied.present.parts[0].boneId);
});
