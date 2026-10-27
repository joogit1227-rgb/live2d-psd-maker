import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { writePngRgba, readPngRgba } from '../src/psd.mjs';
import { reviseMouths } from '../src/mouthRevision.mjs';
import { STATE_ROOT, sha256File, readJson, writeJson } from '../src/utils.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(color, index);
  return { width, height, data };
}

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-mouth-revision-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const root = path.join(folder, 'sessions'), sessionId = 'session-fixture', sourceSetId = 'set-fixture';
  const sourceFolder = path.join(root, sessionId, 'expression-sets', sourceSetId);
  fs.mkdirSync(sourceFolder, { recursive: true });
  const layers = [
    { name: 'Face', left: 18, top: 8, imageData: pixels(28, 40, [254, 223, 202, 255]) },
    { name: 'Nose', left: 32, top: 27, imageData: pixels(1, 3, [190, 154, 139, 255]) },
  ];
  for (const name of ['EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR', 'Eye_Sleep_L', 'Eye_Sleep_R', 'Eye_Smile_L', 'Eye_Smile_R']) {
    layers.push({ name, hidden: name.includes('_'), left: 22, top: 19, imageData: pixels(4, 3, [20, 80, 40, 255]) });
  }
  for (const name of ['Mouth', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Angry', 'Smile_Jaw']) {
    layers.push({ name, hidden: name !== 'Mouth', left: 28, top: 35, imageData: pixels(8, 3, [170, 50, 70, 255]) });
  }
  while (layers.length < 43) layers.unshift({ name: `Original_${layers.length}`, left: 0, top: 0, imageData: pixels(2, 2, [50, 80, 100, 1]) });
  const source = path.join(sourceFolder, 'source.psd');
  fs.writeFileSync(source, writePsdBuffer({ width: 64, height: 64, children: layers,
    imageData: pixels(64, 64, [254, 223, 202, 255]) }, { generateThumbnail: false, trimImageData: false }));
  writeJson(path.join(sourceFolder, 'manifest.json'), { ok: true, sessionId, psd: 'source.psd', psdSha256: sha256File(source) });
  const referenceDir = path.join(folder, 'refs');
  fs.mkdirSync(referenceDir);
  for (const name of ['normal.png', 'pout.png']) {
    const image = pixels(50, 50, [254, 223, 202, 255]);
    for (let y = 34; y < 37; y++) for (let x = 15; x < 35; x++) image.data.set([100, 70, 55, 255], (y * 50 + x) * 4);
    writePngRgba(path.join(referenceDir, name), image);
  }
  const plan = { parts: ['Mouth_Normal', 'Mouth_Punsuka'].map((name) => ({ name,
    source: name === 'Mouth_Normal' ? 'normal.png' : 'pout.png', rect: [10, 30, 40, 42],
    sourceEyeAnchors: [[10, 5], [40, 5]], targetEyeAnchors: [[24, 20], [40, 20]],
    adjustment: { dx: 0, dy: name === 'Mouth_Punsuka' ? -2 : 0 } })) };
  const planFile = path.join(folder, 'plan.json');
  writeJson(planFile, plan);
  return { root, source, sessionId, sourceSetId, referenceDir, planFile, plan };
}

test('reference normal mouth and raised pout preserve all existing artwork, nose, eyes and pixels outside the mouth', { skip: !fs.existsSync(python) }, (t) => {
  const data = fixture(t), before = sha256File(data.source);
  const result = reviseMouths(data.sessionId, data);
  assert.equal(result.ok, true, result.error);
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.equal(psd.children.length, 45);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth').hidden, true);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth_Normal').hidden, false);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth_Punsuka').hidden, true);
  assert.equal(psd.children.find((layer) => layer.name === 'Nose').hidden, false);
  const report = readJson(result.report);
  assert.equal(report.originalLayersPreserved, true);
  assert.equal(report.verification.changedPixelsOutsideMouth, 0);
  assert.equal(report.verification.changedCachedPixelsOutsideMouth, 0);
  assert.ok(report.verification.presets.every((preset) => preset.ok && preset.noseUnchanged));
  const normal = report.verification.presets.find((preset) => preset.id === 'normal-normal');
  const angry = report.verification.presets.find((preset) => preset.id === 'normal-angry');
  assert.deepEqual(normal.visibleMouthLayers, ['Mouth_Normal']);
  assert.deepEqual(angry.visibleMouthLayers, ['Mouth_Punsuka']);
  const registration = report.registration.parts.find((part) => part.name === 'Mouth_Punsuka');
  assert.equal(registration.matrix[5], registration.referenceMatrix[5] - 2);
  const originalPosition = readPngRgba(path.join(result.folder, 'aligned', 'Mouth_Punsuka-reference-position.png'));
  const shifted = readPngRgba(path.join(result.folder, 'aligned', 'Mouth_Punsuka.png'));
  for (let y = 0; y < shifted.height - 2; y++) {
    assert.deepEqual(shifted.data.slice(y * shifted.width * 4, (y + 1) * shifted.width * 4),
      originalPosition.data.slice((y + 2) * shifted.width * 4, (y + 3) * shifted.width * 4));
  }
  assert.equal(sha256File(data.source), before);
  assert.ok(fs.existsSync(path.join(result.folder, 'mouth-comparison.jpg')));
});

test('excessive manual mouth movement fails without producing a completed PSD or changing the baseline', { skip: !fs.existsSync(python) }, (t) => {
  const data = fixture(t), before = sha256File(data.source);
  data.plan.parts[1].adjustment.dy = -50;
  writeJson(data.planFile, data.plan);
  const result = reviseMouths(data.sessionId, data);
  assert.equal(result.ok, false);
  assert.equal(result.psd, null);
  assert.match(result.error, /within 10 body pixels/);
  assert.equal(sha256File(data.source), before);
  assert.equal(fs.readdirSync(result.folder).some((name) => name.endsWith('45layers.psd')), false);
});
