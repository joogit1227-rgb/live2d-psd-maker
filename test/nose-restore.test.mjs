import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readPsd } from 'ag-psd';
import { createAlignment } from '../src/expressionAlignment.mjs';
import { exportExpressionPsd } from '../src/expressionPsd.mjs';
import { restoreNose } from '../src/noseRestore.mjs';
import { writePngRgba } from '../src/psd.mjs';
import { STATE_ROOT, PROJECT_ROOT, readJson, sha256File, writeJson } from '../src/utils.mjs';
import { alignmentFixture } from './fixtures/expression-alignment.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-nose-restore-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const sourceDir = path.join(folder, 'PSD'), root = path.join(folder, 'sessions');
  alignmentFixture(sourceDir, { bodyLayers: 34, opaqueComposite: true });
  const config = createAlignment({ sourceDir, root });
  const exported = exportExpressionPsd(config.id, { root });
  assert.equal(exported.ok, true, exported.error);
  const referenceDir = path.join(folder, 'refs');
  fs.mkdirSync(referenceDir);
  const data = new Uint8ClampedArray(200 * 200 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([254, 223, 202, 255], i);
  for (let y = 109; y < 118; y++) for (let x = 99; x < 101; x++) data.set([190, 154, 139, 255], (y * 200 + x) * 4);
  writePngRgba(path.join(referenceDir, 'reference.png'), { width: 200, height: 200, data });
  const planFile = path.join(folder, 'plan.json');
  const plan = { references: ['reference.png'], source: 'reference.png', sourceNoseRect: [95, 105, 105, 121],
    sourceEyeAnchors: [[70, 80], [130, 80]], targetEyeAnchors: [[24, 20], [40, 20]],
    referenceFaceRects: { 'reference.png': [60, 50, 140, 160] } };
  writeJson(planFile, plan);
  return { root, config, exported, referenceDir, planFile, plan };
}

test('adds only a visible Nose layer; preserves all 38 layers, reference PNG and pixels outside the nose', { skip: !fs.existsSync(python) }, (t) => {
  const { root, config, exported, referenceDir, planFile } = fixture(t);
  const originalHash = sha256File(exported.psd), referenceHash = sha256File(path.join(referenceDir, 'reference.png'));
  const options = { root, exportId: exported.exportId, referenceDir, planFile };
  const result = restoreNose(config.id, options);
  assert.equal(result.ok, true, result.error);
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.equal(psd.children.length, 39);
  assert.equal(psd.children.find((layer) => layer.name === 'Nose').hidden, false);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth').hidden, false);
  for (const name of ['Mouth_Open', 'Mouth_Smile', 'Mouth_Angry', 'Smile_Jaw']) assert.equal(psd.children.find((layer) => layer.name === name).hidden, true);
  const report = readJson(result.report);
  assert.equal(report.originalLayersExact, true);
  assert.equal(report.verification.original38LayersExact, true);
  assert.equal(report.verification.changedVisiblePixelsOutsideNose, 0);
  assert.equal(report.verification.changedCachedPixelsOutsideNose, 0);
  assert.ok(report.verification.changedVisiblePixels > 0);
  assert.equal(report.verification.expectedCachedAppearance.exact, true);
  assert.equal(report.registration.colorConversion, false);
  assert.equal(report.inputsUnchanged, true);
  assert.equal(sha256File(exported.psd), originalHash);
  assert.equal(sha256File(path.join(referenceDir, 'reference.png')), referenceHash);
  const repeated = restoreNose(config.id, options);
  assert.equal(repeated.ok, true, repeated.error);
  assert.notEqual(repeated.psd, result.psd);
});

test('invalid nose crop stops without overwriting the source or producing a completed PSD', { skip: !fs.existsSync(python) }, (t) => {
  const { root, config, exported, referenceDir, planFile, plan } = fixture(t);
  writeJson(planFile, { ...plan, sourceNoseRect: [0, 0, 10, 10] });
  const hash = sha256File(exported.psd);
  const result = restoreNose(config.id, { root, exportId: exported.exportId, referenceDir, planFile });
  assert.equal(result.ok, false);
  assert.equal(result.psd, null);
  assert.match(result.error, /no isolated nose mark/);
  assert.equal(sha256File(exported.psd), hash);
  assert.equal(fs.readdirSync(result.folder).some((file) => file.endsWith('with-nose.psd')), false);
  assert.throws(() => restoreNose(config.id, { root, exportId: exported.exportId, referenceDir }), /--plan/);
});

test('nose extraction removes the skin rectangle without recoloring source pixels and validates anchors', { skip: !fs.existsSync(python) }, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test', 'nose-restore.test.py')],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
