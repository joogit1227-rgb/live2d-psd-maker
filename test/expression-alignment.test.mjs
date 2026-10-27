import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readPsd } from 'ag-psd';
import { readPngRgba } from '../src/psd.mjs';
import { createAlignment, saveAlignment, loadAlignment, listAlignments, resolveTransform, alignmentImage } from '../src/expressionAlignment.mjs';
import { PROJECT_ROOT, STATE_ROOT, sha256File } from '../src/utils.mjs';
import { alignmentFixture } from './fixtures/expression-alignment.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const available = fs.existsSync(python);

function patch(config, adjustments = {}, extra = {}) {
  return { expectedRevision: config.revision, adjustments,
    previewMouth: config.previewMouth, chinEnabled: config.chinEnabled, ...extra };
}

function setup(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-expression-alignment-'));
  // Cleanup is restricted to the exact directory returned by mkdtemp inside private state.
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const sourceDir = path.join(folder, 'PSD'), root = path.join(folder, 'sessions');
  alignmentFixture(sourceDir);
  const hashes = Object.fromEntries(fs.readdirSync(sourceDir).map((name) => [name, sha256File(path.join(sourceDir, name))]));
  const config = createAlignment({ sourceDir, root });
  return { folder, root, sourceDir, hashes, config };
}

test('alignment matrices map native document anchors with independent manual adjustments', () => {
  const part = { contentRect: [101, 207, 109, 211], initialTransform: { x: 32, y: 33, scale: 2, rotation: 0 },
    adjustment: { dx: 3, dy: -2, scale: 0.5, rotation: 90 } };
  const resolved = resolveTransform(part);
  const [a, b, c, d, e, f] = resolved.matrix;
  assert.ok(Math.abs(a * 105 + c * 209 + e - 35) < 1e-10);
  assert.ok(Math.abs(b * 105 + d * 209 + f - 31) < 1e-10);
  assert.equal(resolved.scale, 1);
  assert.ok(Math.abs(a * 109 + c * 209 + e - 35) < 1e-10);
  assert.ok(Math.abs(b * 109 + d * 209 + f - 35) < 1e-10);
});

test('alignment preserves PSDs and raw RGBA, persists independent transforms and keeps revision images', { skip: !available }, (t) => {
  const { root, sourceDir, hashes, config } = setup(t);
  const folder = path.join(root, config.id);
  assert.equal(config.chinEnabled, false);
  assert.equal(config.bodyValidation.ok, true);
  assert.equal(config.policies.chinPurpose, 'unconfirmed');
  assert.equal(config.policies.chinAutomaticIntegration, false);
  assert.equal(config.policies.colorConversion, false);
  for (const part of Object.values(config.parts)) {
    const psd = readPsd(fs.readFileSync(path.join(folder, part.original)), { useImageData: true, skipCompositeImageData: true });
    assert.deepEqual(readPngRgba(path.join(folder, part.asset)).data, psd.children[0].imageData.data);
  }
  const beforeSmile = structuredClone(config.parts.smile);
  const firstComparison = sha256File(path.join(folder, config.revisionDir, 'contact-sheet.jpg'));
  const saved = saveAlignment(config.id, patch(config, { open: { dx: 2, dy: -1, scale: 1.25, rotation: 15 },
    chin: { dx: -3, dy: 4, scale: 0.75, rotation: -10 } }, { chinEnabled: true }), { root });
  assert.equal(saved.revision, 1);
  assert.deepEqual(loadAlignment(config.id, { root }), saved);
  assert.deepEqual(saved.parts.smile, beforeSmile);
  assert.equal(saved.parts.chin.adjustment.dx, -3);
  assert.equal(saved.parts.open.adjustment.rotation, 15);
  assert.equal(sha256File(path.join(folder, config.revisionDir, 'contact-sheet.jpg')), firstComparison);
  for (const [name, hash] of Object.entries(hashes)) assert.equal(sha256File(path.join(sourceDir, name)), hash);
  for (const part of [saved.body, ...Object.values(saved.parts)]) assert.equal(sha256File(path.join(folder, part.original)), part.sourceSha256);
  for (const role of ['open', 'smile', 'angry', 'chin']) {
    const image = readPngRgba(path.join(folder, saved.revisionDir, 'aligned', `${role}.png`));
    assert.deepEqual([image.width, image.height], [64, 64]);
  }
  assert.deepEqual(listAlignments({ root }).map((item) => item.id), [config.id]);
  assert.throws(() => alignmentImage(config.id, '../../original.psd', { root }), /画像/);
  assert.throws(() => loadAlignment('../escape', { root }), /Invalid job id/);
});

test('stale saves, invalid input, source tampering and render failure retain the last valid save', { skip: !available }, (t) => {
  const { root, config } = setup(t);
  const folder = path.join(root, config.id);
  const currentFile = path.join(folder, 'alignment.json');
  const initialHash = sha256File(currentFile);
  assert.throws(() => saveAlignment(config.id, { ...patch(config), expectedRevision: 20 }, { root }), /他の画面/);
  for (const value of [0, NaN, Infinity, 21, '1']) {
    assert.throws(() => saveAlignment(config.id, patch(config, { open: { dx: 0, dy: 0, scale: value, rotation: 0 } }), { root }), /範囲外/);
  }
  const previousPython = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON;
  process.env.LIVE2D4PSD_ALIGNMENT_PYTHON = path.join(folder, 'missing-python');
  try { assert.throws(() => saveAlignment(config.id, patch(config), { root }), /直前の保存値/); }
  finally {
    if (previousPython === undefined) delete process.env.LIVE2D4PSD_ALIGNMENT_PYTHON;
    else process.env.LIVE2D4PSD_ALIGNMENT_PYTHON = previousPython;
  }
  assert.equal(sha256File(currentFile), initialHash);
  assert.ok(!fs.existsSync(path.join(folder, '.save-lock')));
  fs.appendFileSync(path.join(folder, config.parts.open.asset), 'tampered');
  assert.throws(() => saveAlignment(config.id, patch(config), { root }), /ハッシュ/);
  assert.equal(sha256File(currentFile), initialHash);
});

test('integer translation preserves low-alpha pixels and front-layer occlusion; clipping is reported', { skip: !available }, (t) => {
  const { root, config } = setup(t);
  const folder = path.join(root, config.id);
  const image = readPngRgba(path.join(folder, config.revisionDir, 'aligned/open.png'));
  const raw = readPngRgba(path.join(folder, config.parts.open.asset));
  for (let y = 0; y < raw.height; y++) for (let x = 0; x < raw.width; x++) {
    assert.deepEqual(image.data.slice(((31 + y) * 64 + 28 + x) * 4, ((31 + y) * 64 + 28 + x) * 4 + 4),
      raw.data.slice((y * raw.width + x) * 4, (y * raw.width + x) * 4 + 4));
  }
  const preview = readPngRgba(path.join(folder, config.revisionDir, 'preview/open.png'));
  assert.deepEqual(Array.from(preview.data.slice((32 * 64 + 28) * 4, (32 * 64 + 28) * 4 + 4)), [50, 80, 120, 255]);
  const saved = saveAlignment(config.id, patch(config, { open: { dx: -70, dy: 0, scale: 1, rotation: 30 } }), { root });
  const report = JSON.parse(fs.readFileSync(path.join(folder, saved.revisionDir, 'manifest.json'), 'utf8'));
  assert.equal(report.parts.open.clipped, true);
  assert.equal(report.parts.open.empty, true);
});

test('expression renderer tests preserve alpha and handle affine direction', { skip: !available }, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test/expression-alignment.test.py')],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
