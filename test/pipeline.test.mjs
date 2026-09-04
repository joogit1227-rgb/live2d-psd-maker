import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import { buildPsd } from '../src/psd.mjs';
import { prepareJob } from '../src/job.mjs';
import { runQa } from '../src/qa.mjs';
import { PROJECT_ROOT, STATE_ROOT } from '../src/utils.mjs';
import { pythonCommand } from './helpers.mjs';

const roots = [];

function tempRoot(name) {
  fs.mkdirSync(STATE_ROOT, { recursive: true });
  const root = fs.mkdtempSync(path.join(STATE_ROOT, `test-${name}-`));
  roots.push(root);
  return root;
}

function fixture(root, ...args) {
  const layerDir = path.join(root, 'layers');
  const result = spawnSync(pythonCommand(), [
    path.join(PROJECT_ROOT, 'test', 'generate_fixture.py'),
    '--output', layerDir,
    ...args,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return layerDir;
}

function buildAndQa(root, layerDir) {
  const psdFile = path.join(root, 'output', 'fixture.psd');
  const buildReportFile = path.join(root, 'reports', 'build.json');
  const qaReportFile = path.join(root, 'reports', 'qa.json');
  const build = buildPsd({ layerDir, output: psdFile, reportFile: buildReportFile });
  const qa = runQa({ psdFile, layerDir, buildReportFile, reportFile: qaReportFile });
  return { build, qa, psdFile };
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

test('builds a production-structure-ready live2d PSD with safe layer order', () => {
  const root = tempRoot('ready');
  const result = buildAndQa(root, fixture(root));
  assert.equal(result.qa.contract, 'live2d');
  assert.equal(result.qa.structuralPass, true);
  assert.equal(result.qa.productionReady, true);
  assert.equal(result.qa.checks.bodyBehindFace, true);
  assert.equal(result.qa.checks.facePartsInFront, true);
  assert.equal(result.qa.checks.frontHairInFront, true);
  assert.ok(result.build.layerOrder.indexOf('BackHair') < result.build.layerOrder.indexOf('Topwear'));
  assert.ok(result.build.layerOrder.indexOf('Topwear') < result.build.layerOrder.indexOf('Neck'));
  assert.ok(result.build.layerOrder.indexOf('Neck') < result.build.layerOrder.indexOf('Face'));
  assert.ok(fs.statSync(result.psdFile).size > 1000);
});

test('runs prepare, local result, and finalize through the public CLI', () => {
  const fixtureRoot = tempRoot('e2e-fixture');
  const layerDir = fixture(fixtureRoot);
  const jobId = `e2e-${process.pid}-${Date.now()}`;
  const source = path.join(layerDir, 'face.png');
  const manifest = prepareJob(source, jobId);
  const jobDir = path.join(STATE_ROOT, 'jobs', jobId);
  roots.push(jobDir);
  // ローカルSee-throughの生出力（raw/imported）を模して直接構築する。
  // import コマンドはフェーズ2で廃止したため、run --backend local 相当の配置を再現する。
  const importedRoot = path.join(jobDir, 'raw', 'imported');
  const layerOutput = path.join(importedRoot, 'layerdiff_output', 'fixture');
  fs.mkdirSync(layerOutput, { recursive: true });
  for (const file of fs.readdirSync(layerDir)) {
    fs.copyFileSync(path.join(layerDir, file), path.join(layerOutput, file));
  }
  fs.writeFileSync(path.join(importedRoot, 'run-manifest.json'), JSON.stringify({
    schemaVersion: 1,
    producer: 'Live2D4PSD test fixture',
    jobId,
    input: { file: 'source.png', sha256: manifest.input.sha256 },
    seeThrough: { revision: manifest.inference.revision },
    artifacts: [],
  }, null, 2) + '\n');
  const overrideDir = path.join(fixtureRoot, 'layer-overrides');
  fs.mkdirSync(overrideDir);
  fs.copyFileSync(path.join(layerDir, 'topwear.png'), path.join(overrideDir, 'topwear.png'));
  const finalized = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'finalize', jobId,
    '--layer-overrides', overrideDir,
  ], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  assert.equal(finalized.status, 0, finalized.stderr);
  const job = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json'), 'utf8'));
  const finalizedQa = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, job.result.qaReport), 'utf8'));
  assert.equal(job.state, 'production-structure-ready', JSON.stringify(finalizedQa, null, 2));
  assert.equal(job.result.productionReady, true);
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, job.result.psd)));
  const inspection = JSON.parse(fs.readFileSync(path.join(jobDir, 'reports', 'layer-inspection.json'), 'utf8'));
  assert.deepEqual(inspection.layerOverrides, ['topwear.png']);

  // export: finalize 成果物（PSD / QAレポート / コンタクトシート）を指定ディレクトリへコピーする。
  const exportDir = path.join(fixtureRoot, 'exported');
  const exported = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'export', jobId,
    '--to', exportDir,
    '--psd-name', 'sample-Live2D.psd',
  ], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  assert.equal(exported.status, 0, exported.stderr);
  assert.ok(fs.existsSync(path.join(exportDir, 'sample-Live2D.psd')), 'exported PSD should exist');
  assert.ok(fs.existsSync(path.join(exportDir, 'qa-report.json')), 'exported QA report should exist');
  assert.ok(fs.existsSync(path.join(exportDir, 'layer-contact-sheet.jpg')), 'exported contact sheet should exist');

  const repaired = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'repair', jobId,
    '--layer-overrides', overrideDir,
  ], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
  assert.equal(repaired.status, 0, repaired.stderr);
  const repairedJob = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json'), 'utf8'));
  assert.equal(repairedJob.result.repairs.length, 1);
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, repairedJob.result.repairs[0].before.psd)));
  assert.ok(fs.existsSync(path.join(PROJECT_ROOT, repairedJob.result.psd)));
});

test('finalizes from a PNG layer directory (--from-layers)', () => {
  const fixtureRoot = tempRoot('from-layers');
  const layerDir = fixture(fixtureRoot);
  const jobId = `from-layers-${process.pid}-${Date.now()}`;
  const source = path.join(layerDir, 'face.png');
  prepareJob(source, jobId);
  const jobDir = path.join(STATE_ROOT, 'jobs', jobId);
  roots.push(jobDir);
  const finalized = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'finalize', jobId,
    '--from-layers', layerDir,
  ], { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  assert.equal(finalized.status, 0, finalized.stderr);
  const job = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json'), 'utf8'));
  assert.equal(job.state, 'production-structure-ready', JSON.stringify(job.result, null, 2));
  assert.equal(job.result.productionReady, true);
  const manifestFile = path.join(jobDir, 'processed', 'layers.json');
  assert.ok(fs.existsSync(manifestFile));
  const layers = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(layers.source, 'png-layers');
  assert.ok(layers.layers.some((entry) => entry.name === 'face.png'));
});

test('finalizes with the Live2D contract by default', () => {
  const fixtureRoot = tempRoot('live2d');
  const layerDir = fixture(fixtureRoot);
  const jobId = `live2d-${process.pid}-${Date.now()}`;
  prepareJob(path.join(layerDir, 'face.png'), jobId);
  const jobDir = path.join(STATE_ROOT, 'jobs', jobId);
  roots.push(jobDir);
  const finalized = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'finalize', jobId,
    '--from-layers', layerDir,
  ], { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  assert.equal(finalized.status, 0, finalized.stderr);
  const job = JSON.parse(fs.readFileSync(path.join(jobDir, 'job.json'), 'utf8'));
  assert.equal(job.result.contract, 'live2d');
  assert.equal(job.state, 'production-structure-ready', JSON.stringify(job.result, null, 2));
  assert.equal(job.result.productionReady, true);
  const qa = JSON.parse(fs.readFileSync(path.join(jobDir, 'reports', 'qa-report.json'), 'utf8'));
  assert.equal(qa.contract, 'live2d');
  assert.equal(qa.checks.bodyBehindFace, true);
  assert.equal(qa.checks.facePartsInFront, true);
});

test('split-lr generates, adopts, and rejects a left/right split candidate', () => {
  const fixtureRoot = tempRoot('split-lr');
  const layerDir = fixture(fixtureRoot);
  const jobId = `split-lr-${process.pid}-${Date.now()}`;
  prepareJob(path.join(layerDir, 'face.png'), jobId);
  const jobDir = path.join(STATE_ROOT, 'jobs', jobId);
  roots.push(jobDir);
  const finalized = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'finalize', jobId,
    '--from-layers', layerDir,
  ], { cwd: PROJECT_ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  assert.equal(finalized.status, 0, finalized.stderr);

  const split = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'split-lr', jobId,
    '--layer', 'eyewhite.png',
  ], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.equal(split.status, 0, split.stderr);
  const candidate = JSON.parse(split.stdout);
  assert.equal(candidate.action, 'candidate');
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layer-splits', 'eyewhite-l.png')));
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layer-splits', 'eyewhite-r.png')));

  const adopt = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'split-lr', jobId,
    '--layer', 'eyewhite.png',
    '--adopt',
  ], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.equal(adopt.status, 0, adopt.stderr);
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite-l.png')));
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite-r.png')));
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite.png')));

  const reject = spawnSync('node', [
    path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'),
    'split-lr', jobId,
    '--layer', 'eyewhite.png',
    '--reject',
  ], { cwd: PROJECT_ROOT, encoding: 'utf8' });
  assert.equal(reject.status, 0, reject.stderr);
  assert.equal(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite-l.png')), false);
  assert.equal(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite-r.png')), false);
  assert.ok(fs.existsSync(path.join(jobDir, 'processed', 'layers', 'eyewhite.png')));
});
