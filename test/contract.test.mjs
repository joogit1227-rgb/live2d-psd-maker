import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { buildPsd, readPngRgba, writePngRgba } from '../src/psd.mjs';
import { runQa } from '../src/qa.mjs';
import { loadLayerContract, loadLayerMap, PROJECT_ROOT } from '../src/utils.mjs';

const roots = [];

function tempRoot(name) {
  const root = fs.mkdtempSync(path.join(PROJECT_ROOT, `.still2rig-psd`, `test-${name}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

function makePng(layerDir, name) {
  const image = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) };
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const index = (y * 8 + x) * 4;
      image.data[index] = 100 + x * 4;
      image.data[index + 1] = 120;
      image.data[index + 2] = 140;
      image.data[index + 3] = x < 4 ? 255 : 0;
    }
  }
  writePngRgba(path.join(layerDir, name), image);
}

test('layer-contract.json defines unique targets with non-empty sources', () => {
  const contract = loadLayerContract();
  assert.equal(contract.schemaVersion, 1);
  const targets = contract.layers.map((entry) => entry.target);
  assert.equal(new Set(targets).size, targets.length, 'target must be unique');
  for (const entry of contract.layers) {
    assert.ok((entry.sources ?? []).length > 0, `${entry.target} has no sources`);
  }
  const required = contract.layers.filter((entry) => entry.required).map((entry) => entry.target);
  assert.ok(required.length > 0, 'contract must declare required layers');
  // 既存 Anime2.5 契約は互換確認用に残っている
  const anime = loadLayerMap();
  assert.ok(anime.layers.some((entry) => entry.requiredForProduction), 'anime25 contract exposes production expressions');
});

test('buildPsd applies visibility and order edits', () => {
  const root = tempRoot('edits');
  const layerDir = path.join(root, 'layers');
  fs.mkdirSync(layerDir, { recursive: true });
  for (const name of ['back hair.png', 'topwear.png', 'neck.png', 'face.png', 'eyewhite.png', 'irides.png', 'mouth.png', 'front hair.png']) {
    makePng(layerDir, name);
  }
  const output = path.join(root, 'out.psd');
  const reportFile = path.join(root, 'build.json');

  const base = buildPsd({ layerDir, output, reportFile, contract: loadLayerMap() });
  assert.ok(base.layerOrder.includes('face'));
  assert.ok(base.layerOrder.includes('back hair'));
  assert.ok(base.layerOrder.indexOf('back hair') < base.layerOrder.indexOf('front hair'));

  // 非表示（必須でないレイヤー。必須レイヤーを隠すと buildPsd が正しく拒否する）
  const hidden = buildPsd({ layerDir, output, reportFile, contract: loadLayerMap(), edits: { visibility: { 'back hair': false }, order: [] } });
  assert.equal(hidden.layerOrder.includes('back hair'), false);
  assert.ok(hidden.layerOrder.includes('face'));

  // 順序変更: face を先頭へ
  const reordered = buildPsd({ layerDir, output, reportFile, contract: loadLayerMap(), edits: { visibility: {}, order: ['face', 'back hair', 'topwear', 'neck', 'eyewhite', 'irides', 'mouth_close', 'front hair'] } });
  assert.equal(reordered.layerOrder[0], 'face');
  assert.ok(reordered.layerOrder.indexOf('back hair') < reordered.layerOrder.indexOf('front hair'));
});

test('runQa is contract-driven (anime25 vs live2d)', () => {
  const root = tempRoot('qa-contract');
  const layerDir = path.join(root, 'layers');
  fs.mkdirSync(layerDir, { recursive: true });
  for (const name of ['back hair.png', 'topwear.png', 'neck.png', 'face.png', 'eyewhite.png', 'irides.png', 'mouth.png', 'mouth_open.png', 'eye_close.png', 'front hair.png']) {
    makePng(layerDir, name);
  }
  const output = path.join(root, 'out.psd');
  const buildReportFile = path.join(root, 'build.json');
  const qaReportFile = path.join(root, 'qa.json');

  const animeBuild = buildPsd({ layerDir, output, reportFile: buildReportFile, contract: loadLayerMap() });
  const animeQa = runQa({ psdFile: output, layerDir, buildReportFile, reportFile: qaReportFile, contract: loadLayerMap() });
  assert.equal(animeQa.contract, 'anime25');
  assert.ok('armsBehindTopwear' in animeQa.checks);
  assert.equal(animeQa.registration !== null, true);

  const liveBuild = buildPsd({ layerDir, output, reportFile: buildReportFile, contract: loadLayerContract() });
  const liveQa = runQa({ psdFile: output, layerDir, buildReportFile, reportFile: qaReportFile, contract: loadLayerContract() });
  assert.equal(liveQa.contract, 'live2d');
  assert.ok('bodyBehindFace' in liveQa.checks);
  assert.equal(liveQa.registration, null);
  assert.ok(liveBuild.layerOrder.includes('Mouth'));
});
