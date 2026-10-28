import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { armOverlapPsd } from '../src/armOverlap.mjs';
import { exportArmPsd } from '../src/armPsd.mjs';
import { localEnvironment } from '../src/local.mjs';
import { psdIccInfo } from '../src/psdRoundtrip.mjs';
import { PROJECT_ROOT, JOBS_ROOT, readJson, sha256File, writeJson } from '../src/utils.mjs';

const skip = !fs.existsSync(localEnvironment().python);
function rectangle(top, bottom, alpha = 255) {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let index = 0; index < data.length; index += 4) data.set([17, 21, 25, 0], index);
  for (let y = top; y < bottom; y++) for (let x = 39; x < 60; x++) {
    data.set([215, 155, 115, x === 39 ? 1 : alpha], (y * 96 + x) * 4);
  }
  return { width: 96, height: 96, data };
}

function withIcc(buffer) {
  let start = 26;
  start += 4 + buffer.readUInt32BE(start);
  const end = start + 4 + buffer.readUInt32BE(start);
  const profile = Buffer.from('Synthetic ICC resource: preserve these bytes without colour conversion.');
  const header = Buffer.alloc(12);
  header.write('8BIM');
  header.writeUInt16BE(1039, 4);
  header.writeUInt32BE(profile.length, 8);
  const resource = Buffer.concat([header, profile, Buffer.alloc(profile.length % 2)]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(buffer.readUInt32BE(start) + resource.length);
  return Buffer.concat([buffer.subarray(0, start), size, buffer.subarray(start + 4, end), resource, buffer.subarray(end)]);
}

function fixture(t, { completionPx = 6, alpha = 255, profile = false } = {}) {
  const poseId = `arm-export-fixture-${process.pid}-${Date.now()}`;
  const pose = path.join(JOBS_ROOT, poseId);
  fs.mkdirSync(path.join(pose, 'processed/layers'), { recursive: true });
  fs.mkdirSync(path.join(pose, 'processed/pose'), { recursive: true });
  const layers = [];
  for (const [name, top, bottom] of [['Shoulder_R', 8, 24], ['UpperArm_R', 16, 48],
    ['Elbow_R', 40, 54], ['Forearm_R', 46, 76], ['Hand_R', 68, 90]]) {
    layers.push({ name, left: 0, top: 0, imageData: rectangle(top, bottom, alpha) });
  }
  for (const [name, top, bottom] of [['UpperArm_R', 8, 54], ['Forearm_R', 40, 76], ['Hand_R', 68, 90]]) {
    writePngRgba(path.join(pose, 'processed/layers', `${name}.png`), rectangle(top, bottom, alpha));
  }
  while (layers.length < 45) layers.push({ name: layers.length === 44 ? 'Mouth_Smile' : `Original_${layers.length}`,
    hidden: alpha === 255 ? layers.length % 2 === 0 : false, left: 0, top: 0,
    imageData: rectangle(alpha === 255 ? 1 : 8, alpha === 255 ? 2 : 90, alpha) });
  const source = path.join(pose, 'source.psd');
  const bytes = writePsdBuffer({ width: 96, height: 96, children: layers },
    { generateThumbnail: false, trimImageData: false, noBackground: true });
  fs.writeFileSync(source, profile ? withIcc(bytes) : bytes);
  writeJson(path.join(pose, 'job.json'), { jobId: poseId });
  writeJson(path.join(pose, 'processed/pose/rig-manifest.json'), {
    overlap_px: 40, candidates: ['UpperArm_R', 'Forearm_R', 'Hand_R'].map((target) => ({ target, quality: 'accepted' })),
  });
  writeJson(path.join(pose, 'processed/pose/pose-landmarks.json'), { imageWidth: 96,
    joints: { r_shoulder: { x: 49, y: 18, confidence: 1 }, r_elbow: { x: 49, y: 46, confidence: 1 },
      r_wrist: { x: 49, y: 70, confidence: 1 } } });
  const evaluation = armOverlapPsd(source, { 'pose-job': poseId, 'completion-px': completionPx });
  const root = path.join(JOBS_ROOT, evaluation.jobId);
  t.after(() => {
    for (const directory of [pose, root]) {
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(JOBS_ROOT));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  return { source, evaluation, root, layers };
}

test('arm PSD adds hidden-by-original-art overlaps while all 45 layers and neutral appearance remain exact', { skip }, (t) => {
  const data = fixture(t, { profile: true }), sourceHash = sha256File(data.source);
  const result = exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.adopted, false);
  const report = readJson(result.report), verify = report.verification;
  assert.ok(Object.values(verify.checks).every(Boolean));
  assert.equal(verify.originalLayerCount, 45);
  assert.ok(result.layerCount > 45);
  assert.equal(report.jointAngleMasksIncluded, false);
  assert.equal(report.rigConfigured, false);
  assert.equal(report.sourceInputsUnchanged, true);
  assert.equal(sha256File(data.source), sourceHash);
  assert.deepEqual(psdIccInfo(fs.readFileSync(result.psd)), psdIccInfo(fs.readFileSync(data.source)));
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.ok(psd.children.slice(0, report.additions.length).every((layer) => layer.name.startsWith('Overlap_') && !layer.hidden));
  assert.deepEqual(psd.children.slice(report.additions.length).map((layer) => layer.name), data.layers.map((layer) => layer.name));
  for (const entry of report.additions) {
    const original = data.layers.find((layer) => layer.name === entry.sourceLayer).imageData.data;
    const patch = readPngRgba(path.join(result.folder, entry.file)).data;
    for (let index = 0; index < patch.length; index += 4) {
      if (patch[index + 3] > 0) assert.equal(original[index + 3], 0);
    }
  }
  assert.ok(fs.existsSync(path.join(result.folder, 'parts-contact-sheet.jpg')));
  assert.ok(fs.existsSync(path.join(result.folder, 'contact-sheet.jpg')));
});

test('OFF exports a byte-identical PSD without adding layers', { skip }, (t) => {
  const data = fixture(t, { completionPx: 0 });
  const result = exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.layerCount, 45);
  assert.equal(sha256File(result.psd), sha256File(data.source));
  assert.deepEqual(readJson(result.report).additions, []);
});

test('rounded composite alpha is not used to hide overlaps behind partially transparent art', { skip }, (t) => {
  const data = fixture(t, { alpha: 200 });
  assert.ok(data.evaluation.addedPixels > 0);
  const result = exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.layerCount, 45);
  assert.equal(sha256File(result.psd), sha256File(data.source));
});

test('tampered input pixels, unsupported run paths and stale PSD hashes cannot produce a validated PSD', { skip }, (t) => {
  const data = fixture(t), hash = sha256File(data.source);
  assert.throws(() => exportArmPsd(data.evaluation.jobId, { runId: '../outside' }), /Invalid job id/);
  assert.throws(() => exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId, expectedSourceSha256: '0'.repeat(64) }), /基準PSD/);
  const delta = path.join(PROJECT_ROOT, data.evaluation.directory, 'delta/UpperArm_R.png');
  const image = readPngRgba(delta);
  image.data.set([220, 160, 120, 255], (20 * 96 + 49) * 4);
  writePngRgba(delta, image);
  const result = exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId });
  assert.equal(result.ok, false);
  assert.equal(result.psd, null);
  assert.match(result.error, /pixel checks failed/);
  assert.equal(sha256File(data.source), hash);
});

test('a failed source completion keeps that original layer and exports no replacement overlap for it', { skip }, (t) => {
  const data = fixture(t), hash = sha256File(data.source);
  const run = path.join(PROJECT_ROOT, data.evaluation.directory);
  const file = path.join(run, 'manifest.json'), evaluation = readJson(file);
  const hand = evaluation.parts.find((part) => part.target === 'Hand_R');
  hand.status = 'fallback';
  hand.endpoints = [{ status: 'fallback', reason: 'fixture: ambiguous wrist cut' }];
  evaluation.status = 'partial';
  fs.copyFileSync(path.join(run, 'before/Hand_R.png'), path.join(run, 'after/Hand_R.png'));
  writePngRgba(path.join(run, 'delta/Hand_R.png'), { width: 96, height: 96, data: new Uint8ClampedArray(96 * 96 * 4) });
  writeJson(file, evaluation);
  const result = exportArmPsd(data.evaluation.jobId, { runId: data.evaluation.runId });
  assert.equal(result.ok, true, result.error);
  const report = readJson(result.report);
  assert.equal(report.originalLayersExact, true);
  assert.equal(report.parts.find((part) => part.sourceLayer === 'Hand_R').status, 'fallback');
  assert.match(report.parts.find((part) => part.sourceLayer === 'Hand_R').fallbackReason, /ambiguous wrist/);
  assert.ok(!report.additions.some((part) => part.sourceLayer === 'Hand_R'));
  assert.equal(sha256File(data.source), hash);
});
