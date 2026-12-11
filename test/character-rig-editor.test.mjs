import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import test from 'node:test';
import { createScene, imagePoint, imageTransform } from '../character-rig/phase1/desktop/scene.mjs';
import { validateCharacter } from '../character-rig/contract/validateCharacter.mjs';
import {
  changePivot, editProject, exportRuntime, makePart, newProject, parseProject, readImage, redo,
  serializeProject, undo, writeProject,
} from '../character-rig/phase2a/project.mjs';
import { readRuntime } from '../character-rig/phase2a/stage-runtime.mjs';

const fixture = new URL('../character-rig/fixtures/phase1/', import.meta.url);
const bytes = await readFile(new URL('assets/torso.png', fixture));
const decode = async () => ({ width: 8, height: 8 });
const asset = await readImage(new File([bytes], 'パーツ.png'), decode);
const initial = newProject();
const part = makePart(asset, initial.present.canvas);
const populated = editProject(initial, state => {
  state.original = { assetId: asset.id, layer: 'back', visible: true, opacity: 0.5 };
  state.parts.push(part);
}, [asset]);

test('editor preserves original bytes and deleted asset through save, Undo, and Redo', async () => {
  const other = await readImage(new File([bytes], '別のパーツ.png'), decode);
  const added = editProject(populated, state => state.parts.push(makePart(other, state.canvas)), [other]);
  const moved = editProject(added, state => { state.parts[1].x = -12; });
  const removed = editProject(moved, state => { state.parts.pop(); });
  const restored = await parseProject(serializeProject(removed), decode);
  assert.deepEqual(restored, removed);
  assert.equal(restored.assets[asset.id].sha256, asset.sha256);
  assert.deepEqual(undo(restored).present, moved.present);
  assert.deepEqual(redo(undo(restored)).present, removed.present);
  assert.equal(Object.keys(restored.assets).length, 2);
  const serialized = await serializeProject(removed).text();
  assert.equal(serialized.split(asset.data).length - 1, 2);
  assert.ok(!editProject(undo(added), state => { state.original.opacity = 0.3; }).assets[other.id]);
});

test('editor rejects invalid image, changed bytes, missing and duplicate IDs', async () => {
  await assert.rejects(readImage(new File(['garbage'], 'bad.png'), decode), /PNG/);
  for (const mutate of [
    value => { delete value.assets[asset.id]; },
    value => { value.present.parts.push(value.present.parts[0]); },
    value => { value.assets[asset.id].sha256 = '0'.repeat(64); },
    value => { value.present.parts[0].transform.scaleX = 0; },
  ]) {
    const corrupt = structuredClone(populated);
    mutate(corrupt);
    await assert.rejects(parseProject(new Blob([JSON.stringify(corrupt)]), decode));
  }
});

test('a failed or interrupted writer never replaces the previous project', async () => {
  for (const failure of ['write', 'close', null]) {
    let current = 'previous', pending, aborted = false;
    const handle = { async createWritable() {
      return {
        async write(value) { pending = await value.text(); if (failure === 'write') throw new Error('write failed'); },
        async close() { if (failure === 'close') throw new Error('close failed'); current = pending; },
        async abort() { pending = null; aborted = true; },
      };
    } };
    const operation = writeProject(handle, new Blob(['next']));
    if (failure) await assert.rejects(operation);
    else await operation;
    assert.equal(current, failure ? 'previous' : 'next');
    assert.equal(aborted, Boolean(failure));
  }
});

test('combined image transforms match an independent expected point and preserve pivot edits', () => {
  const transformed = { ...part, x: 40, y: 28, pivotX: 1, pivotY: 2,
    transform: { rotationDeg: 90, scaleX: 2, scaleY: 3, flipX: true } };
  // (4,6) - (1,2) = (3,4); scaled/flipped (-6,12); rotated (-12,-6).
  const before = imagePoint(imageTransform(transformed), 4, 6);
  before.forEach((value, axis) => assert.ok(Math.abs(value - [28, 22][axis]) < 1e-9));
  const after = imageTransform(changePivot(transformed, 7, -9));
  for (const point of [[0, 0], [4, 6], [8, 8]]) {
    const expected = imagePoint(imageTransform(transformed), ...point);
    imagePoint(after, ...point).forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-9));
  }
});

test('runtime export validates capability and only includes referenced PNGs', async () => {
  const blob = await exportRuntime(populated);
  const data = JSON.parse(await blob.text());
  assert.deepEqual(validateCharacter(data.character), []);
  assert.equal(Object.keys(data.images).length, 1);
  assert.deepEqual(data.character.requiredFeatures, ['parts', 'partTransforms']);
  assert.ok(!('past' in data));
  const legacy = JSON.parse(await readFile(new URL('character.json', fixture), 'utf8'));
  assert.deepEqual(validateCharacter(legacy), []);
  assert.equal(createScene(legacy).evaluate().draws[0].scaleX, 1);
  for (const unsupported of ['futureTransform', 'partTransforms']) {
    const corrupted = structuredClone(legacy);
    corrupted.requiredFeatures.push(unsupported);
    assert.ok(validateCharacter(corrupted).length);
    if (unsupported === 'futureTransform') assert.throws(() => createScene(corrupted), /Unsupported/);
  }
  const path = new URL('../.still2rig-psd/phase2a-test/', import.meta.url);
  await mkdir(path, { recursive: true });
  const file = new URL('unit.rigpreview', path);
  await writeFile(file, await blob.text());
  const runtime = await readRuntime(file);
  assert.equal(runtime.images.size, 1);
  data.images = {};
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(readRuntime(file), /Missing/);
});
