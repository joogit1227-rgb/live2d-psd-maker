import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePngRgba } from '../src/psd.mjs';
import { decodePngRgba } from '../character-rig/phase2b/png.mjs';
import { editProject, makePart, newProject, parseProject, readImage, redo, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { placementKey } from '../character-rig/phase-r2/state.mjs';
import { deformationEvidence, partInputSignature, sourceAlphaBounds, sourcePoints } from '../character-rig/phase-r3/evidence.mjs';
import { acceptDeformation, planDeformation } from '../character-rig/phase-r3/deformation.mjs';
import { humanTemplate, restGeometry } from '../character-rig/phase4/rig.mjs';
import { ikChains } from '../character-rig/phase5/ik.mjs';
import { meshGrid } from '../character-rig/phase6/mesh.mjs';
import { applyRigRepair, diagnoseRig, planRigRepair } from '../character-rig/phase-r4/rigRepair.mjs';
import { improvement, meshMapping } from '../character-rig/phase-r4/motion.mjs';
import { adoptCompletedPart, completionMask } from '../character-rig/phase-r4/completion.mjs';

const decode = async bytes => decodePngRgba(Buffer.from(bytes));

async function armFixture() {
  const initial = newProject();
  const canvas = { width: 200, height: 200 };
  const bones = humanTemplate(canvas), rig = restGeometry({ canvas, bones });
  const [chain] = ikChains(rig).filter(item => item.key === 'leftArm');
  const [start, joint] = sourcePoints(rig, chain.a), [, end] = sourcePoints(rig, chain.b);
  const left = Math.floor(Math.min(start[0], joint[0], end[0])) - 8;
  const top = Math.floor(start[1]) - 8;
  const width = Math.ceil(Math.max(start[0], joint[0], end[0])) + 8 - left;
  const height = Math.ceil(end[1]) + 8 - top;
  const data = new Uint8ClampedArray(width * height * 4);
  function distance(x, y, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (Math.min(distance(x + left, y + top, start, joint), distance(x + left, y + top, joint, end)) <= 6) {
      data.set([70, 140, 200, 255], (y * width + x) * 4);
    }
  }
  const asset = await readImage(new File([encodePngRgba({ width, height, data })], '左腕.png'), decode);
  const part = makePart(asset, canvas);
  Object.assign(part, { x: left, y: top, pivotX: 0, pivotY: 0 });
  const project = editProject(initial, state => {
    Object.assign(state, { canvas, bones, trialPose: [] });
    state.parts.push(part);
    state.assembly = { parts: { [part.id]: { manualPlacement: true, placement: placementKey(part) } } };
  }, [asset]);
  const raster = { width, height, imageWidth: width, imageHeight: height, data };
  return { project, rig, part, chain, raster, joint, left, top };
}

test('deformation evidence rechecks current placement, side, the shared joint and mask', async () => {
  const { project, rig, part, raster, joint, chain, left, top } = await armFixture();
  const chains = ikChains(rig);
  const inspect = (input, image = raster, mask) => deformationEvidence(project, input, rig, chains, image, null, mask);
  assert.equal(inspect(part).chain.key, chain.key);
  assert.equal(inspect({ ...part, x: part.x + 25 }).mode, 'held');
  assert.equal(inspect({ ...part, name: '右腕' }).mode, 'held');
  const mask = new Uint8Array(raster.width * raster.height).fill(255);
  mask[Math.floor(joint[1] - top) * raster.width + Math.floor(joint[0] - left)] = 0;
  assert.equal(inspect(part, raster, mask).mode, 'held');
  assert.equal(inspect({ ...part, locked: true }).mode, 'preserved');
  assert.equal(inspect({ ...part, guideStatic: true }).mode, 'fixed');
  assert.notEqual(await partInputSignature(project, part, { chain }, rig),
    await partInputSignature(project, { ...part, x: part.x + 25 }, { chain }, rig));
});

test('a focused grid covers all source pixels and keeps the original UV corners', () => {
  const width = 100, height = 140, rgba = new Uint8Array(width * height * 4);
  rgba[3] = 1;
  rgba[((135 * width) + 24) * 4 + 3] = 200;
  rgba[((12 * width) + 35) * 4 + 3] = 255;
  const focus = sourceAlphaBounds(width, height, (top, rows) => rgba.subarray(top * width * 4, (top + rows) * width * 4));
  assert.deepEqual(focus, { x: 23, y: 11, width: 14, height: 126 });
  const { vertices, triangles } = meshGrid(width, height, 4, 6, focus);
  assert.equal(vertices.length, 35);
  assert.equal(triangles.length, 48);
  assert.deepEqual(vertices[0], { x: 0, y: 0, u: 0, v: 0 });
  assert.deepEqual(vertices.at(-1), { x: width, y: height, u: 1, v: 1 });
  assert.ok(vertices.every(v => v.u === v.x / width && v.v === v.y / height));
  assert.throws(() => meshGrid(width, height, 4, 6, { ...focus, width }), /はみ出して/);
});

test('partial planning preserves existing limits and reports the achieved angle', async () => {
  const { project, part, raster, chain } = await armFixture();
  const previousLimit = { enabled: true, minDeg: -45, maxDeg: 45 };
  const limited = editProject(project, state => { state.poseLimits = { [chain.b.id]: previousLimit }; });
  const options = { rasters: new Map([[part.assetId, raster]]) };
  const plan = await planDeformation(limited, options);
  const attempts = plan.rows[0].diagnostics.filter(row => row.requested);
  assert.deepEqual(attempts.map(row => row.requested), [30, 60, 90]);
  assert.ok(attempts.some(row => row.limited && row.actual < row.requested));
  assert.deepEqual(plan.result.present.poseLimits[chain.b.id], previousLimit);
  assert.equal((await planDeformation(limited, { ...options, targetIds: [] })).result, limited);
});

test('automatic meshes preserve rest geometry and commit edited data in one history state', async () => {
  const { project, part, raster } = await armFixture();
  const options = { targetIds: [part.id], rasters: new Map([[part.assetId, raster]]) };
  const plan = await planDeformation(project, options);
  assert.equal(plan.rows[0].mode, 'mesh', JSON.stringify(plan.rows[0]));
  const accepted = acceptDeformation(project, plan);
  const meshId = accepted.present.parts[0].meshId;
  assert.ok(meshId);
  assert.ok(plan.rows[0].vertices <= 81);
  for (const vertex of accepted.meshRecords[meshId].vertices) {
    assert.ok(vertex.weights.length <= 4);
    assert.ok(Math.abs(vertex.weights.reduce((total, weight) => total + weight.value, 0) - 1) <= 1e-9);
  }
  assert.equal(accepted.past.length, project.past.length + 1);
  assert.deepEqual(undo(accepted).present, project.present);
  assert.deepEqual(redo(undo(accepted)).present, accepted.present);
  const restored = await parseProject(serializeProject(accepted), decode);
  assert.deepEqual(restored.present, accepted.present);
  assert.equal((await planDeformation(restored, options)).result, restored);
  const moved = editProject(project, state => { state.parts[0].x += 24; });
  assert.throws(() => acceptDeformation(moved, plan), /変わりました/);
  assert.equal((await planDeformation(moved, options)).rows[0].mode, 'held');
  const controller = new AbortController();
  await assert.rejects(planDeformation(project, { ...options, signal: controller.signal,
    onPart: () => controller.abort() }), { name: 'AbortError' });
  const manual = editProject(accepted, state => { delete state.parts[0].meshId; });
  assert.equal((await planDeformation(manual, options)).result, manual);
});

test('diagnosis protects confirmed work and rejects superseded correction results', async () => {
  const { project, part, raster } = await armFixture();
  const rasters = new Map([[part.assetId, raster]]);
  const prepared = (await planDeformation(project, { rasters })).result;
  const locked = editProject(prepared, state => { state.parts[0].locked = true; });
  const report = await diagnoseRig(locked, { rasters });
  assert.equal(report.rows[0].ownedMesh, false);
  assert.ok(report.rows[0].diagnostics.length);
  const proposal = await planRigRepair(locked, report);
  assert.equal(await applyRigRepair(locked, proposal), locked);
  assert.equal(proposal.trials, 0);
  const current = editProject(locked, state => { state.parts[0].name = '編集後'; });
  await assert.rejects(applyRigRepair(current, proposal), /変わりました/);
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(diagnoseRig(locked, { rasters, signal: ctrl.signal }), { name: 'AbortError' });
});

test('correction needs a genuine compression improvement and unambiguous reverse projection', () => {
  const before = [{ requested: 30, actual: 30, compression: 0.9, extension: 1.1 },
    { requested: 60, actual: 60, compression: 0.45, extension: 1.25 }];
  assert.ok(improvement(before, [before[0], { ...before[1], compression: 0.55 }]) > 0.09);
  assert.equal(improvement(before, [{ ...before[0], compression: 0.7 }, { ...before[1], compression: 0.6 }]), 0);
  assert.equal(improvement(before, [before[0], { ...before[1], compression: 0.6, unsafe: true }]), 0);
  const grid = meshGrid(80, 40, 2, 2);
  const coordinates = Float64Array.from(grid.vertices.flatMap(v => [100 - v.y, 20 + v.x]));
  const map = meshMapping(grid, coordinates);
  assert.deepEqual(map.forward([20, 10]), [90, 40]);
  assert.deepEqual(map.inverse([90, 40]), [20, 10]);
  assert.equal(map.inverse([200, 200]), null);
  const folded = Float64Array.from(grid.vertices.flatMap(v => [Math.abs(v.x - 40), v.y]));
  assert.equal(meshMapping(grid, folded).inverse([20, 10]), null);
});

test('a whole arm labelled as a hand is diagnosed and the native completion mask protects painted pixels', async () => {
  const { project, part, raster } = await armFixture();
  const named = editProject(project, state => { state.parts[0].name = '左手'; });
  const report = await diagnoseRig(named, { rasters: new Map([[part.assetId, raster]]) });
  const [row] = report.rows;
  assert.ok(row.issues.some(problem => problem.code === 'part-range'));
  assert.equal((await planRigRepair(named, report)).result, named);
  const mask = completionMask({ asset: { width: 12, height: 10 }, part,
    visible: point => point[0] < part.x + 6 }, { x: 6, y: 1, radius: 3 });
  assert.ok(mask.area > 0);
  for (let i = 0; i < mask.values.length; i++) if (mask.values[i]) assert.ok(i % mask.width >= 6);
});

test('an adopted completion retains the original image, mesh layout, and reversible history', async () => {
  const { project, part, raster } = await armFixture();
  const prepared = (await planDeformation(project, { rasters: new Map([[part.assetId, raster]]) })).result;
  const base = editProject(prepared, state => { state.original = { assetId: part.assetId, visible: false, opacity: 1, layer: 'back' }; });
  const original = base.assets[part.assetId];
  const data = new Uint8ClampedArray(raster.data);
  data.set([50, 90, 120, 255]);
  const repaired = await readImage(new File([encodePngRgba({ ...raster, data })], '補完.png'), decode);
  const source = { kind: 'gemini', part: 'limb-1', parentPartId: part.id, sha256: repaired.sha256, inputSha256: original.sha256 };
  const result = adoptCompletedPart(base, { base, id: part.id, asset: original }, repaired, source);
  const [archive, active] = result.present.parts;
  assert.equal(archive.visible, false);
  assert.equal(archive.assetId, original.id);
  assert.equal(result.assets[original.id].data, original.data);
  assert.equal(active.id, part.id);
  assert.deepEqual(result.meshRecords[active.meshId].vertices, base.meshRecords[base.present.parts[0].meshId].vertices);
  assert.deepEqual(undo(result).present, base.present);
  assert.deepEqual((await parseProject(serializeProject(result), decode)).present, result.present);
  assert.throws(() => adoptCompletedPart(result, { base, id: part.id, asset: original }, repaired, source), /変わりました/);
});
