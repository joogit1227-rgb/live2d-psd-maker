import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { PROJECT_ROOT, STATE_ROOT } from '../src/utils.mjs';
import { pythonCommand } from './helpers.mjs';

const roots = [];

function tempRoot(name) {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
  const root = fs.mkdtempSync(path.join(STATE_ROOT, `test-${name}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

function fixture(root) {
  // generate_fixture.py は 96x96 の口（弧）を含むレイヤー群を作る。
  const layerDir = path.join(root, 'layers');
  const result = spawnSync(pythonCommand(), [
    path.join(PROJECT_ROOT, 'test', 'generate_fixture.py'),
    '--output', layerDir,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return layerDir;
}

function emptyPng(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function visiblePixels(file) {
  const image = readPngRgba(file);
  let visible = 0;
  for (let index = 3; index < image.data.length; index += 4) {
    if (image.data[index] > 16) visible += 1;
  }
  return visible;
}

function runInspectLayers(layerDir, outputDir, reportFile, expressionsDir) {
  const args = [
    path.join(PROJECT_ROOT, 'scripts', 'inspect_layers.py'),
    '--input-type', 'png',
    '--input', layerDir,
    '--output-dir', outputDir,
    '--report', reportFile,
    '--contact-sheet', path.join(path.dirname(reportFile), 'sheet.jpg'),
  ];
  if (expressionsDir) args.push('--expressions', expressionsDir);
  return spawnSync(pythonCommand(), args, { encoding: 'utf8' });
}

test('repair --expressions replaces an empty mouth.png (mouth empty path)', () => {
  const root = tempRoot('mouth-repair');
  const layerDir = fixture(root);

  // 差し替え用の口パーツを parts/mouth.png として用意する（ユーザーが用意する想定）。
  const partsDir = path.join(root, 'parts');
  fs.mkdirSync(partsDir);
  fs.copyFileSync(path.join(layerDir, 'mouth.png'), path.join(partsDir, 'mouth.png'));

  // 入力 mouth.png を空（See-through が口を分離できず透明になったケース）にする。
  writePngRgba(path.join(layerDir, 'mouth.png'), emptyPng(96, 96));
  assert.equal(visiblePixels(path.join(layerDir, 'mouth.png')), 0, 'fixture mouth.png is empty');

  const outputDir = path.join(root, 'out');
  const reportFile = path.join(root, 'report.json');
  const result = runInspectLayers(layerDir, outputDir, reportFile, partsDir);
  assert.equal(result.status, 0, result.stderr);

  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.ok(report.expressionFiles.includes('mouth.png'),
    `expressionFiles should list mouth.png, got ${JSON.stringify(report.expressionFiles)}`);
  assert.ok(visiblePixels(path.join(outputDir, 'mouth.png')) > 0,
    'repaired mouth.png should have visible pixels');
});

test('without --expressions an empty mouth.png stays empty', () => {
  const root = tempRoot('mouth-empty');
  const layerDir = fixture(root);
  writePngRgba(path.join(layerDir, 'mouth.png'), emptyPng(96, 96));

  const outputDir = path.join(root, 'out');
  const reportFile = path.join(root, 'report.json');
  const result = runInspectLayers(layerDir, outputDir, reportFile);
  assert.equal(result.status, 0, result.stderr);

  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.ok(!report.expressionFiles.includes('mouth.png'), 'no expressions supplied');
  assert.equal(visiblePixels(path.join(outputDir, 'mouth.png')), 0,
    'empty mouth.png must not be auto-filled without an explicit replacement');
});
