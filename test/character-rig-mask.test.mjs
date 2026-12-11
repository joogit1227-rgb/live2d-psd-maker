import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  editProject, makePart, maskFor, maxFileBytes, newMask, newProject, parseProject, readImage,
  recordMask, redo, serializeProject, undo,
} from '../character-rig/phase2a/project.mjs';
import {
  adjustMask, croppedPlacement, decodeTile, encodeTile, imageLocalPoint, maskBounds,
  maskedAlpha, rasterPolygon, renderMask, strokeSegment, tileChanges, verifyPolygon,
} from '../character-rig/phase3a/mask.mjs';
import { imagePoint, imageTransform } from '../character-rig/phase1/desktop/scene.mjs';

const rect = (left, top, right, bottom) => [[left, top], [right, top], [right, bottom], [left, bottom]];

test('concave polygon is evaluated in pixel centers and rejects unsafe contours', () => {
  const size = { width: 4, height: 4 };
  const polygon = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];
  verifyPolygon(polygon, size);
  assert.deepEqual([...rasterPolygon(polygon, size)], [
    255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0,
  ]);
  for (const points of [[[0, 0], [4, 4], [0, 4], [4, 0]], rect(-1, 0, 4, 4),
    [[0, 0], [1, 1]], [[0, 0], [2, 2], [3, 3]], [[0, 0], [2, 0], [1, 0], [0, 2]]]) {
    assert.throws(() => verifyPolygon(points, size));
  }
  assert.deepEqual(maskBounds(rasterPolygon(rect(2, 1, 4, 3), size), size), { x: 2, y: 1, width: 2, height: 2 });
});

test('brush, erase and reset preserve intentional corrections and never create source alpha', () => {
  const size = { width: 8, height: 6 };
  const mask = newMask('asset-one', rect(2, 0, 6, 6));
  const alpha = renderMask(mask, {}, size);
  const edits = new Uint16Array(alpha.length).fill(256);
  strokeSegment(alpha, size, [3.5, 0.5], [3.5, 3.5], { radius: 1, strength: 1, hardness: 1, erase: true }, edits);
  strokeSegment(alpha, size, [0.5, 1.5], [0.5, 1.5], { radius: 0.5, strength: 0.5, hardness: 1, erase: false }, edits);
  const result = tileChanges(edits, size);
  const updated = { ...mask, polygon: rect(1, 0, 7, 6), overrides: result.map };
  const values = renderMask(updated, result.additions, size);
  assert.equal(values[3], 0);
  assert.equal(values[8], 128);
  assert.equal(values[1], 255);
  const reset = renderMask({ ...updated, overrides: {} }, {}, size);
  assert.equal(reset[3], 255);
  assert.equal(reset[8], 0);
  assert.equal(maskedAlpha(0, 255), 0);
  assert.equal(maskedAlpha(128, 128), 64);
});

test('mask expansion, contraction, feathering and inversion use local pixels', () => {
  const size = { width: 5, height: 5 };
  const values = rasterPolygon(rect(1, 1, 4, 4), size);
  assert.ok(adjustMask(values, size, 'grow', 1).every(value => value === 255));
  assert.equal(adjustMask(values, size, 'shrink', 1).filter(Boolean).length, 1);
  assert.equal(adjustMask(values, size, 'blur', 1)[0], 28);
  assert.equal(adjustMask(values, size, 'invert')[12], 0);
});

test('partition retains exactly one copy of each source alpha before and after transformed sampling', () => {
  const size = { width: 8, height: 6 };
  const parent = Uint8Array.from({ length: 48 }, (_, i) => i % 5 === 0 ? 0 : (i * 33) % 256);
  const sourceAlpha = Uint8Array.from({ length: 48 }, (_, i) => i % 4 === 0 ? 0 : (i * 13) % 256);
  const seed = tileChanges(parent, size, { seed: true });
  const mask = { ...newMask('asset-one', [[0, 0], [7, 0], [1, 6]]), seed: seed.map };
  const inside = renderMask(mask, seed.additions, size);
  const outside = renderMask({ ...mask, outside: true }, seed.additions, size);
  const part = { x: 20, y: 25, pivotX: 3, pivotY: 4,
    transform: { rotationDeg: 73, scaleX: 1.4, scaleY: 0.7, flipX: true } };
  for (const i of parent.keys()) {
    const local = [i % size.width + 0.5, Math.floor(i / size.width) + 0.5];
    const sampled = imageLocalPoint(part, ...imagePoint(imageTransform(part), ...local));
    const index = Math.floor(sampled[1]) * size.width + Math.floor(sampled[0]);
    assert.equal(index, i);
    const a = maskedAlpha(sourceAlpha[i], inside[i]), b = maskedAlpha(sourceAlpha[i], outside[i]);
    assert.equal(a * b, 0);
    assert.equal(a + b, maskedAlpha(sourceAlpha[i], parent[i]));
  }
  const trimmed = croppedPlacement(part, { x: 1, y: 2 });
  const expected = imagePoint(imageTransform(part), 4, 5);
  imagePoint(imageTransform(trimmed), 3, 3).forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-9));
});

test('64 px mask tiles deduplicate identical data and retain untouched tile IDs', () => {
  const size = { width: 128, height: 64 };
  const all = new Uint16Array(size.width * size.height).fill(80);
  const first = tileChanges(all, size);
  assert.equal(first.map['0,0'], first.map['1,0']);
  assert.equal(Object.keys(first.additions).length, 1);
  const edits = new Uint16Array(all.length).fill(256);
  edits[1] = 0;
  const second = tileChanges(edits, size, { previous: first.map, tiles: first.additions,
    region: { x: 1, y: 0, width: 1, height: 1 } });
  assert.equal(first.map['1,0'], second.map['1,0']);
  assert.notEqual(first.map['0,0'], second.map['0,0']);
  assert.equal(decodeTile(encodeTile(all.subarray(0, 4096)))[4095], 80);
  assert.throws(() => decodeTile(btoa('\u0000\u0000\u0001\u0001')));
});

const decode = async () => ({ width: 8, height: 8 });
const bytes = await readFile(new URL('../character-rig/fixtures/phase1/assets/torso.png', import.meta.url));
const asset = await readImage(new File([bytes], 'original.png'), decode);

function populated() {
  const project = newProject();
  return editProject(project, state => {
    state.original = { assetId: asset.id, layer: 'back', visible: true, opacity: 1 };
    state.groups.push({ id: 'group-test', name: '手足' });
    state.parts.push({ ...makePart(asset, state.canvas), groupId: 'group-test' });
  }, [asset]);
}

function makeMasked(project, coverage) {
  const part = project.present.parts[0];
  const changes = tileChanges(new Uint16Array(64).fill(coverage), asset, { tiles: project.tiles });
  const mask = recordMask({ ...newMask(asset.id, rect(0, 0, 8, 8)), overrides: changes.map }, part, changes.additions);
  return editProject(project, state => { state.parts[0] = mask.part; }, [], mask);
}

test('v1 reads as before, v2 round trips provenance and frees expired and discarded branches', async () => {
  const base = populated();
  assert.deepEqual(await parseProject(serializeProject(base), decode), base);
  const first = makeMasked(base, 21);
  const second = makeMasked(first, 54);
  const last = await parseProject(serializeProject(second), decode);
  assert.equal(last.version, 2);
  assert.equal(last.assets[asset.id].sha256, asset.sha256);
  assert.deepEqual(last, second);
  assert.deepEqual(undo(last).present, first.present);
  assert.deepEqual(redo(undo(last)).present, second.present);
  const branch = makeMasked(undo(last), 86);
  assert.ok(!branch.masks[last.present.parts[0].cutout.maskId]);
  const expired = Object.values(maskFor(last, last.present.parts[0]).overrides)[0];
  assert.ok(!branch.tiles[expired]);
  let edits = first;
  for (let i = 0; i < 105; i++) edits = makeMasked(edits, i);
  assert.equal(edits.past.length, 100);
  assert.ok(!edits.masks[first.present.parts[0].cutout.maskId]);
  await assert.rejects(parseProject({
    size: maxFileBytes + 1,
    text() { assert.fail('Oversized projects must be rejected before reading'); },
  }, decode), /256 MiB/);
  for (const damage of [
    value => { delete value.assets[asset.id]; },
    value => { value.masks[value.present.parts[0].cutout.maskId].overrides['99,0'] = Object.keys(value.tiles)[0]; },
    value => { value.tiles[Object.keys(value.tiles)[0]] = 'AA=='; },
    value => { value.masks[value.present.parts[0].cutout.maskId].width += 1; },
    value => { value.present.parts[0].cutout.parentPartId = value.present.parts[0].id; },
  ]) {
    const bad = structuredClone(last);
    damage(bad);
    await assert.rejects(parseProject(new Blob([JSON.stringify(bad)]), decode));
  }
});
