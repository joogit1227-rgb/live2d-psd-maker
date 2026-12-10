import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { buildPsd, readPngRgba, writePngRgba } from '../src/psd.mjs';
import { runQa } from '../src/qa.mjs';
import { loadLayerContract, PROJECT_ROOT } from '../src/utils.mjs';

const roots = [];

function tempRoot(name) {
  const root = fs.mkdtempSync(path.join(PROJECT_ROOT, `.still2rig-psd`, `test-${name}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

function makePng(layerDir, name, visible = true) {
  const image = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) };
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const index = (y * 8 + x) * 4;
      image.data[index] = 100 + x * 4;
      image.data[index + 1] = 120;
      image.data[index + 2] = 140;
      image.data[index + 3] = visible && x < 4 ? 255 : 0;
    }
  }
  writePngRgba(path.join(layerDir, name), image);
}

function live2dLayerDir(layerDir, mouthVisible = true) {
  fs.mkdirSync(layerDir, { recursive: true });
  for (const name of ['back hair.png', 'topwear.png', 'neck.png', 'face.png', 'eyewhite.png', 'irides.png', 'mouth.png', 'front hair.png']) {
    makePng(layerDir, name);
  }
  if (!mouthVisible) makePng(layerDir, 'mouth.png', false);
  return layerDir;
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
});

test('buildPsd applies visibility and order edits (live2d contract)', () => {
  const root = tempRoot('edits');
  const layerDir = live2dLayerDir(path.join(root, 'layers'));
  const output = path.join(root, 'out.psd');
  const reportFile = path.join(root, 'build.json');

  const base = buildPsd({ layerDir, output, reportFile, contract: loadLayerContract() });
  assert.ok(base.layerOrder.includes('Face'));
  assert.ok(base.layerOrder.includes('Mouth'));
  assert.ok(base.layerOrder.includes('BackHair'));
  assert.ok(base.layerOrder.indexOf('BackHair') < base.layerOrder.indexOf('Face'));
  assert.ok(base.layerOrder.indexOf('Face') < base.layerOrder.indexOf('FrontHair'));

  // 非表示（必須でないレイヤー。必須レイヤーを隠すと buildPsd が正しく拒否する）
  const hidden = buildPsd({
    layerDir,
    output,
    reportFile,
    contract: loadLayerContract(),
    edits: { visibility: { BackHair: false }, order: [] },
  });
  assert.equal(hidden.layerOrder.includes('BackHair'), false);
  assert.ok(hidden.layerOrder.includes('Face'));

  // 順序変更: Face を先頭へ
  const reordered = buildPsd({
    layerDir,
    output,
    reportFile,
    contract: loadLayerContract(),
    edits: { visibility: {}, order: ['Face', 'BackHair', 'Neck', 'Mouth', 'FrontHair'] },
  });
  assert.equal(reordered.layerOrder[0], 'Face');
  assert.ok(reordered.layerOrder.indexOf('BackHair') < reordered.layerOrder.indexOf('FrontHair'));
});

test('the clothing layers sit between Topwear and Neck and stay optional', () => {
  const contract = loadLayerContract();
  const targets = contract.layers.map((entry) => entry.target);
  const topwear = targets.indexOf('Topwear');
  assert.deepEqual(targets.slice(topwear + 1, topwear + 4), ['OverShirtSleeveL', 'OverShirtSleeveR', 'OverShirtBody']);
  assert.ok(targets.indexOf('OverShirtBody') < targets.indexOf('Neck'));
  for (const target of ['OverShirtSleeveL', 'OverShirtSleeveR', 'OverShirtBody']) {
    assert.equal(contract.layers.find((entry) => entry.target === target).required, false, `${target} must stay optional`);
  }

  // See-through の出力には無いので、無いままでもビルドは通る（通常のパイプラインを壊さない）。
  const root = tempRoot('clothing-contract');
  const layerDir = live2dLayerDir(path.join(root, 'layers'));
  const output = path.join(root, 'out.psd');
  const plain = buildPsd({ layerDir, output, reportFile: path.join(root, 'build-plain.json'), contract });
  assert.equal(plain.layerOrder.includes('OverShirtBody'), false);

  // 絵を置けば Tシャツの上（Topwear の直後）に入り、首より後ろに残る。
  for (const name of ['overshirtsleevel.png', 'overshirtsleever.png', 'overshirtbody.png']) makePng(layerDir, name);
  const withShirt = buildPsd({ layerDir, output, reportFile: path.join(root, 'build-shirt.json'), contract });
  const order = withShirt.layerOrder;
  assert.deepEqual(
    order.slice(order.indexOf('Topwear'), order.indexOf('Topwear') + 4),
    ['Topwear', 'OverShirtSleeveL', 'OverShirtSleeveR', 'OverShirtBody'],
  );
  assert.ok(order.indexOf('OverShirtBody') < order.indexOf('Neck'));

  // 構造QA（body は Face より後ろ）も通る。
  const qa = runQa({ psdFile: output, layerDir, buildReportFile: path.join(root, 'build-shirt.json'), reportFile: path.join(root, 'qa-shirt.json'), contract });
  assert.equal(qa.checks.bodyBehindFace, true);
  assert.equal(qa.structuralPass, true);
});

test('runQa validates live2d structure and flags an empty mouth layer', () => {
  const root = tempRoot('qa-live2d');
  const layerDir = live2dLayerDir(path.join(root, 'layers'));
  const output = path.join(root, 'out.psd');
  const buildReportFile = path.join(root, 'build.json');
  const qaReportFile = path.join(root, 'qa.json');

  const contract = loadLayerContract();
  const build = buildPsd({ layerDir, output, reportFile: buildReportFile, contract });
  const qa = runQa({ psdFile: output, layerDir, buildReportFile, reportFile: qaReportFile, contract });
  assert.equal(qa.contract, 'live2d');
  assert.ok('bodyBehindFace' in qa.checks);
  assert.equal(qa.checks.bodyBehindFace, true);
  assert.equal(qa.checks.facePartsInFront, true);
  assert.equal(qa.checks.frontHairInFront, true);
  assert.equal(qa.productionReady, true);
  assert.equal(build.productionReady, undefined, 'build report no longer carries an expression-based productionReady');

  // See-through が mouth.png を空で生成したケース → productionReady=false + requiredIssues
  const emptyDir = live2dLayerDir(path.join(root, 'empty'), false);
  const emptyOutput = path.join(root, 'empty.psd');
  const emptyBuildFile = path.join(root, 'empty-build.json');
  buildPsd({ layerDir: emptyDir, output: emptyOutput, reportFile: emptyBuildFile, contract });
  const emptyQa = runQa({
    psdFile: emptyOutput,
    layerDir: emptyDir,
    buildReportFile: emptyBuildFile,
    reportFile: path.join(root, 'empty-qa.json'),
    contract,
  });
  assert.equal(emptyQa.checks.requiredLayers, false);
  assert.equal(emptyQa.productionReady, false);
  const mouthIssue = emptyQa.requiredIssues.find((issue) => issue.target === 'Mouth');
  assert.equal(mouthIssue?.issue, 'empty');
  assert.equal(mouthIssue?.source, 'mouth.png');
});
