import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { writePngRgba } from '../src/psd.mjs';
import { buildExpressionVariants, EYE_VARIANTS } from '../src/expressionVariants.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, sha256File, writeJson } from '../src/utils.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(color, index);
  return { width, height, data };
}

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-expression-variants-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const root = path.join(folder, 'sessions'), sessionId = 'session-fixture', noseRunId = 'nose-fixture';
  const sourceFolder = path.join(root, sessionId, 'nose-restoration', noseRunId);
  fs.mkdirSync(sourceFolder, { recursive: true });
  const layers = [
    { name: 'Face', left: 18, top: 8, imageData: pixels(28, 40, [254, 223, 202, 255]) },
    { name: 'Nose', left: 32, top: 27, imageData: pixels(1, 3, [190, 154, 139, 255]) },
  ];
  for (const name of ['EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR']) {
    const image = pixels(64, 64, [0, 0, 0, 0]);
    for (const x of [24, 40]) for (let y = 19; y < 23; y++) image.data.set([20, 110, 60, 255], (y * 64 + x) * 4);
    layers.push({ name, left: 0, top: 0, imageData: image });
  }
  for (const name of ['Mouth', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Angry', 'Smile_Jaw']) {
    layers.push({ name, hidden: name !== 'Mouth', left: 28, top: 35, imageData: pixels(8, 3, [150, 60, 70, 255]) });
  }
  while (layers.length < 39) layers.unshift({ name: `Original_${layers.length}`, left: 0, top: 0, imageData: pixels(2, 2, [40, 70, 90, 1]) });
  const source = path.join(sourceFolder, 'source.psd');
  fs.writeFileSync(source, writePsdBuffer({ width: 64, height: 64, children: layers,
    imageData: pixels(64, 64, [254, 223, 202, 255]) }, { generateThumbnail: false, trimImageData: false }));
  writeJson(path.join(sourceFolder, 'manifest.json'), { ok: true, sessionId, psd: 'source.psd', psdSha256: sha256File(source) });
  const referenceDir = path.join(folder, 'refs');
  fs.mkdirSync(referenceDir);
  for (const [name, row] of [['sleep.png', 20], ['smile.png', 17]]) {
    const image = pixels(100, 40, [254, 223, 202, 255]);
    for (const start of [12, 62]) for (let x = start; x < start + 16; x++) for (let y = row; y < row + 3; y++) {
      image.data.set([30, 25, 22, 255], (y * 100 + x) * 4);
    }
    writePngRgba(path.join(referenceDir, name), image);
  }
  const plan = { parts: EYE_VARIANTS.map((name) => ({ name, source: name.includes('Sleep') ? 'sleep.png' : 'smile.png',
    rect: name.endsWith('_R') ? [10, 10, 30, 25] : [60, 10, 80, 25], matrix: [0.32, 0, 0, 0.32, 17.6, 14.6] })) };
  const planFile = path.join(folder, 'plan.json');
  writeJson(planFile, plan);
  return { root, source, sessionId, noseRunId, referenceDir, plan, planFile };
}

test('eye and mouth layers produce 12 independent combinations while preserving the nose and all 39 original layers', { skip: !fs.existsSync(python) }, (t) => {
  const fixtureData = fixture(t);
  const { sessionId, source, referenceDir } = fixtureData;
  const originalHash = sha256File(source), referenceHash = sha256File(path.join(referenceDir, 'sleep.png'));
  const result = buildExpressionVariants(sessionId, fixtureData);
  assert.equal(result.ok, true, result.error);
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.equal(psd.children.length, 43);
  assert.equal(psd.children.find((layer) => layer.name === 'Nose').hidden, false);
  for (const name of EYE_VARIANTS) assert.equal(psd.children.find((layer) => layer.name === name).hidden, true);
  const report = readJson(result.report);
  assert.equal(report.originalLayersExact, true);
  assert.equal(report.verification.defaultAppearance.changedPixels, 0);
  assert.equal(report.verification.cachedAppearance.changedPixels, 0);
  assert.equal(report.verification.presets.length, 12);
  assert.ok(report.verification.presets.every((preset) => preset.ok && preset.noseUnchanged && preset.changedPixelsOutsideFace === 0));
  assert.ok(report.verification.presets.every((preset) => preset.visibleMouthLayers.length === 1));
  assert.ok(fs.existsSync(result.preview));
  assert.ok(fs.existsSync(path.join(result.folder, 'previews', 'face-smile-smile.png')));
  assert.equal(sha256File(source), originalHash);
  assert.equal(sha256File(path.join(referenceDir, 'sleep.png')), referenceHash);
  const second = buildExpressionVariants(sessionId, fixtureData);
  assert.equal(second.ok, true, second.error);
  assert.notEqual(second.psd, result.psd);
  fs.appendFileSync(source, 'changed');
  assert.throws(() => buildExpressionVariants(sessionId, fixtureData), /ハッシュ/);
});

test('nonuniform eye transforms fail without producing a finished PSD or changing the baseline', { skip: !fs.existsSync(python) }, (t) => {
  const fixtureData = fixture(t);
  const hash = sha256File(fixtureData.source);
  fixtureData.plan.parts[0].matrix = [0.32, 0, 0, 0.6, 17.6, 14.6];
  writeJson(fixtureData.planFile, fixtureData.plan);
  const result = buildExpressionVariants(fixtureData.sessionId, fixtureData);
  assert.equal(result.ok, false);
  assert.equal(result.psd, null);
  assert.match(result.error, /preserve aspect ratio/);
  assert.equal(sha256File(fixtureData.source), hash);
  assert.equal(fs.readdirSync(result.folder).some((name) => name.endsWith('43layers.psd')), false);
});

test('source-backed eye extraction, aspect ratio and exclusive expression selection are verified', { skip: !fs.existsSync(python) }, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test', 'expression-variants.test.py')],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
