import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { writePngRgba } from '../src/psd.mjs';
import { repairMouthLines } from '../src/mouthLineRepair.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, sha256File, writeJson } from '../src/utils.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(color, index);
  return { width, height, data };
}

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-mouth-line-repair-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const root = path.join(folder, 'sessions'), sessionId = 'session-fixture', revisionId = 'revision-fixture';
  const sourceFolder = path.join(root, sessionId, 'mouth-adjustments', revisionId);
  fs.mkdirSync(sourceFolder, { recursive: true });
  const layers = [{ name: 'Face', left: 18, top: 8, imageData: pixels(28, 40, [254, 223, 202, 255]) },
    { name: 'Nose', left: 32, top: 27, imageData: pixels(1, 3, [190, 154, 139, 255]) }];
  for (const name of ['EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR', 'Eye_Sleep_L', 'Eye_Sleep_R', 'Eye_Smile_L', 'Eye_Smile_R']) {
    layers.push({ name, hidden: name.includes('_'), left: 22, top: 19, imageData: pixels(4, 3, [20, 80, 40, 255]) });
  }
  for (const name of ['Mouth', 'Mouth_Open', 'Mouth_Angry', 'Mouth_Punsuka', 'Smile_Jaw']) {
    layers.push({ name, hidden: true, left: 28, top: 35, imageData: pixels(8, 3, [150, 60, 70, 255]) });
  }
  for (const name of ['Mouth_Normal', 'Mouth_Smile']) {
    const image = pixels(64, 64, [0, 0, 0, 0]);
    for (let x = 0; x < 15; x++) {
      const y = 35 + Math.round(3 * (1 - ((x - 7) / 7) ** 2));
      const color = x >= 5 && x <= 9 ? [250, 222, 201, 255] : [120, 95, 80, 255];
      image.data.set(color, (y * 64 + x + 24) * 4);
      image.data.set(color, ((y + 1) * 64 + x + 24) * 4);
    }
    layers.push({ name, hidden: name !== 'Mouth_Normal', left: 0, top: 0, imageData: image });
  }
  while (layers.length < 45) layers.unshift({ name: `Original_${layers.length}`, left: 0, top: 0, imageData: pixels(2, 2, [50, 80, 100, 1]) });
  const source = path.join(sourceFolder, 'source.psd');
  fs.writeFileSync(source, writePsdBuffer({ width: 64, height: 64, children: layers, imageData: pixels(64, 64, [254, 223, 202, 255]) },
    { generateThumbnail: false, trimImageData: false }));
  writeJson(path.join(sourceFolder, 'manifest.json'), { ok: true, sessionId, psd: 'source.psd', psdSha256: sha256File(source) });
  const assetsDir = path.join(folder, 'paint');
  fs.mkdirSync(assetsDir);
  const image = pixels(160, 80, [0, 0, 0, 0]);
  for (let x = 20; x <= 139; x++) {
    const center = 20 + Math.round(30 * (1 - ((x - 79.5) / 59.5) ** 2));
    for (let y = center - 5; y <= center + 5; y++) image.data.set([105, 85, 80, 255], (y * 160 + x) * 4);
  }
  for (const name of ['Mouth_Normal', 'Mouth_Smile']) writePngRgba(path.join(assetsDir, `${name}.png`), image);
  return { root, sessionId, revisionId, source, assetsDir };
}

test('mouth strokes become continuous without moving the mouths or changing the other 43 layers', { skip: !fs.existsSync(python) }, (t) => {
  const data = fixture(t), hash = sha256File(data.source);
  const result = repairMouthLines(data.sessionId, data);
  assert.equal(result.ok, true, result.error);
  const report = readJson(result.report);
  assert.equal(report.other43LayersExact, true);
  assert.equal(report.verification.changedPixelsOutsideNormalMouth, 0);
  assert.equal(report.verification.changedCachedPixelsOutsideNormalMouth, 0);
  assert.ok(report.repairs.every((repair) => repair.after.visibleGaps === 0 && repair.after.connectedAcrossWidth));
  for (const repair of report.repairs) assert.deepEqual(repair.resultInkRect, repair.originalInkRect);
  assert.ok(report.verification.presets.every((preset) => preset.ok && preset.noseUnchanged));
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.equal(psd.children.length, 45);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth_Normal').hidden, false);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth_Smile').hidden, true);
  assert.equal(sha256File(data.source), hash);
});

test('opaque paint backgrounds are rejected without overwriting the original or producing a completed PSD', { skip: !fs.existsSync(python) }, (t) => {
  const data = fixture(t), hash = sha256File(data.source);
  writePngRgba(path.join(data.assetsDir, 'Mouth_Normal.png'), pixels(160, 80, [255, 255, 255, 255]));
  const result = repairMouthLines(data.sessionId, data);
  assert.equal(result.ok, false);
  assert.match(result.error, /genuinely transparent/);
  assert.equal(result.psd, null);
  assert.equal(sha256File(data.source), hash);
});

test('paint import preserves hidden RGB outside the existing bounds and rejects empty strokes', { skip: !fs.existsSync(python) }, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test', 'mouth-line-repair.test.py')],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
