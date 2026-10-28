import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from '../src/psd.mjs';
import { prepareRigInput } from '../src/rigPreparation.mjs';
import { STATE_ROOT, readJson, sha256File } from '../src/utils.mjs';

function fixture(t) {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
  const root = fs.mkdtempSync(path.join(STATE_ROOT, 'rig-preparation-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const imageData = { width: 2, height: 2, data: new Uint8ClampedArray([
    220, 160, 120, 255, 221, 161, 121, 128, 222, 162, 122, 1, 223, 163, 123, 0,
  ]) };
  const source = path.join(root, 'source.psd');
  fs.writeFileSync(source, writePsdBuffer({ width: 10, height: 12,
    children: ['EyeL', 'EyeR', 'Eye_Sleep_L', 'Mouth_Normal', 'Mouth_Punsuka', 'Smile_Jaw'].map((name, index) => ({
      name, left: 3, top: 4, imageData, hidden: index > 1, opacity: 0.75,
    })) }, { generateThumbnail: false, trimImageData: false, noBackground: true }));
  return { root, source };
}

test('preparation keeps source bytes, all hidden variants, coordinates and every RGBA byte', (t) => {
  const { root, source } = fixture(t), hash = sha256File(source);
  const result = prepareRigInput(source, { root, expectedSourceSha256: hash });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'prepared-needs-review');
  assert.equal(result.rigGenerated, false);
  assert.equal(result.adopted, false);
  assert.equal(result.cubism53Verified, false);
  assert.equal(result.colorConversion, false);
  assert.equal(sha256File(source), hash);
  assert.equal(sha256File(path.join(result.folder, result.input.file)), hash);
  const psd = readPsd(fs.readFileSync(source), { useImageData: true, useRawThumbnail: true });
  const plan = readJson(result.plan);
  assert.equal(plan.settings.runtimeTarget, 'Cubism53');
  assert.equal(plan.applyAutomatically, false);
  assert.equal(plan.layers.length, 6);
  for (const [index, layer] of plan.layers.entries()) {
    assert.equal(layer.name, psd.children[index].name);
    assert.deepEqual(layer.rect, [psd.children[index].left, psd.children[index].top,
      psd.children[index].right, psd.children[index].bottom]);
    assert.equal(layer.visible, !psd.children[index].hidden);
    assert.equal(layer.opacity, psd.children[index].opacity);
    const png = readPngRgba(path.join(path.dirname(result.plan), layer.file));
    assert.deepEqual(png.data, psd.children[index].imageData.data);
  }
  assert.equal(plan.layers[0].suggestion.role, 'irides');
  assert.equal(plan.layers[0].suggestion.side, 'left');
  assert.equal(plan.layers[2].suggestion.role, 'eye_close');
  assert.equal(plan.layers[2].suggestion.requiresReview, true);
  assert.equal(plan.layers[5].suggestion.role, null);
  assert.equal(plan.layers[5].suggestion.initialScope, 'deferred');
  assert.ok(plan.duplicateRgbaPairs.some(([a, b]) => a === 0 && b === 1));
  const manifest = readJson(result.report);
  assert.ok(Object.values(manifest.checks).every(Boolean));
  assert.ok(!JSON.stringify(manifest).includes(root));
});

test('hash mismatch refuses work before creating output', (t) => {
  const { root, source } = fixture(t);
  const before = fs.readdirSync(root);
  assert.throws(() => prepareRigInput(source, { root, expectedSourceSha256: '0'.repeat(64) }), /ハッシュ/);
  assert.deepEqual(fs.readdirSync(root), before);
});

test('new preparations get separate directories and never overwrite an earlier copy', (t) => {
  const { root, source } = fixture(t);
  const first = prepareRigInput(source, { root }), second = prepareRigInput(source, { root });
  assert.notEqual(first.folder, second.folder);
  assert.equal(sha256File(path.join(first.folder, first.input.file)), sha256File(source));
});

test('unsupported formats and grouped sources are rejected without modifying the source', (t) => {
  const { root, source } = fixture(t);
  const bytes = fs.readFileSync(source);
  bytes.writeUInt16BE(16, 22);
  const invalid = path.join(root, 'invalid.psd');
  fs.writeFileSync(invalid, bytes);
  assert.throws(() => prepareRigInput(invalid, { root }), /8bit RGB/);
  const group = path.join(root, 'group.psd');
  const psd = readPsd(fs.readFileSync(source), { useImageData: true, useRawThumbnail: true });
  fs.writeFileSync(group, writePsdBuffer({ width: 10, height: 12,
    children: [{ name: 'group', children: psd.children }] }, { generateThumbnail: false }));
  const hash = sha256File(group);
  assert.throws(() => prepareRigInput(group, { root }), /平坦な画素/);
  assert.equal(sha256File(group), hash);
});
