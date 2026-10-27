import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { writePsdBuffer } from 'ag-psd';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { armOverlapPsd } from '../src/armOverlap.mjs';
import { localEnvironment } from '../src/local.mjs';
import { PROJECT_ROOT, JOBS_ROOT, readJson, sha256File, writeJson } from '../src/utils.mjs';

const skip = !fs.existsSync(localEnvironment().python);
function rectangle(top, bottom) {
  const data = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([17, 21, 25, 0], i);
  for (let y = top; y < bottom; y++) for (let x = 39; x < 60; x++) {
    data.set([215, 155, 115, x === 39 ? 1 : 255], (y * 96 + x) * 4);
  }
  return { width: 96, height: 96, data };
}

function fixture(t) {
  const jobId = `arm-psd-fixture-${process.pid}-${Date.now()}`;
  const root = path.join(JOBS_ROOT, jobId);
  fs.mkdirSync(path.join(root, 'processed/layers'), { recursive: true });
  fs.mkdirSync(path.join(root, 'processed/pose'), { recursive: true });
  t.after(() => {
    assert.equal(path.dirname(root), JOBS_ROOT);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const joints = { r_shoulder: { x: 49, y: 18, confidence: 1 },
    r_elbow: { x: 49, y: 46, confidence: 1 }, r_wrist: { x: 49, y: 70, confidence: 1 } };
  writeJson(path.join(root, 'job.json'), { schemaVersion: 1, jobId });
  writeJson(path.join(root, 'processed/pose/pose-landmarks.json'), { imageWidth: 96, joints });
  writeJson(path.join(root, 'processed/pose/rig-manifest.json'), { overlap_px: 40,
    candidates: ['UpperArm_R', 'Forearm_R', 'Hand_R'].map((target) => ({ target, quality: 'accepted' })) });
  const layers = [];
  for (const [name, top, bottom] of [['Shoulder_R', 8, 24], ['UpperArm_R', 16, 48],
    ['Elbow_R', 40, 54], ['Forearm_R', 46, 76], ['Hand_R', 68, 90]]) {
    layers.push({ name, left: 0, top: 0, imageData: rectangle(top, bottom) });
  }
  for (const [name, top, bottom] of [['UpperArm_R', 8, 54], ['Forearm_R', 40, 76], ['Hand_R', 68, 90]]) {
    writePngRgba(path.join(root, 'processed/layers', `${name}.png`), rectangle(top, bottom));
  }
  // Preserve all 45 layers, including hidden facial expressions, as an immutable source.
  for (let index = layers.length; index < 45; index++) {
    layers.push({ name: index === 44 ? 'Mouth_Smile' : `Body_${index}`, hidden: index % 2 === 0,
      left: 0, top: 0, imageData: rectangle(1, 2) });
  }
  const source = path.join(root, 'source.psd');
  fs.writeFileSync(source, writePsdBuffer({ width: 96, height: 96, children: layers },
    { generateThumbnail: false, trimImageData: false, noBackground: true }));
  return { jobId, root, source, layers };
}

function evaluate(t, data, completionPx, jointPreview = 'raw') {
  const result = armOverlapPsd(data.source, { 'pose-job': data.jobId, 'completion-px': completionPx,
    'joint-preview': jointPreview });
  const root = path.join(JOBS_ROOT, result.jobId);
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(JOBS_ROOT));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { result, output: path.join(PROJECT_ROOT, result.directory) };
}

test('PSD arm evaluation preserves all 45 source layers, exact extracted RGBA and independent completion width', { skip }, (t) => {
  const data = fixture(t), sourceHash = sha256File(data.source);
  const poseHash = sha256File(path.join(data.root, 'processed/pose/rig-manifest.json'));
  const { result, output } = evaluate(t, data, 6, 'controlled');
  assert.equal(result.sourceLayerCount, 45);
  assert.equal(result.sourceAndPoseUnchanged, true);
  assert.equal(result.extractionRgbaExact, true);
  assert.equal(result.adopted, false);
  assert.equal(result.pixelChecksPass, true);
  assert.ok(result.addedPixels > 0);
  assert.equal(sha256File(data.source), sourceHash);
  assert.equal(sha256File(path.join(data.root, 'processed/pose/rig-manifest.json')), poseHash);
  const report = readJson(path.join(output, 'manifest.json'));
  assert.equal(report.completion_px, 6);
  assert.equal(report.neutralPoseReview.requiresVisualReview, true);
  assert.equal(report.psdSource.colorConversion, false);
  assert.equal(report.controlledPreview.previewOnly, true);
  assert.equal(report.controlledPreview.adopted, false);
  assert.ok(report.parts.every((part) => part.pass && part.maxAddedDistancePx <= 6));
  for (const layer of data.layers.slice(0, 5)) {
    const before = readPngRgba(path.join(output, 'before', `${layer.name}.png`));
    assert.deepEqual(before.data, layer.imageData.data);
  }
  for (const file of ['contact-sheet.jpg', 'character-arm-comparison.jpg', 'character-difference.png',
    'rotation/elbow_R/+045-after.png', 'rotation/wrist_R/+030-after.png',
    'rotation-controlled/elbow_R/contact-sheet.jpg', 'rotation-controlled/elbow_R/+045-joint-underlay.png']) {
    assert.ok(fs.existsSync(path.join(output, file)), file);
  }
  assert.ok(!fs.readdirSync(output).some((name) => name.endsWith('.psd')));
});

test('PSD completion OFF preserves PNG file bytes and produces no changed composite pixels', { skip }, (t) => {
  const data = fixture(t);
  const { result, output } = evaluate(t, data, 0, 'controlled');
  assert.equal(result.addedPixels, 0);
  const report = readJson(path.join(output, 'manifest.json'));
  assert.equal(report.neutralPoseReview.changedCompositePixels, 0);
  for (const part of report.parts) {
    assert.equal(part.status, 'disabled');
    assert.equal(sha256File(path.join(output, 'before', `${part.target}.png`)),
      sha256File(path.join(output, 'after', `${part.target}.png`)));
  }
});

test('PSD input rejects unrelated pose pixels, low confidence and hidden core arms without changing the source', { skip }, (t) => {
  const data = fixture(t), sourceHash = sha256File(data.source);
  const file = path.join(data.root, 'processed/layers/Hand_R.png');
  const png = fs.readFileSync(file);
  writePngRgba(file, rectangle(3, 5));
  assert.throws(() => armOverlapPsd(data.source, { 'pose-job': data.jobId }), /pose source does not match PSD/);
  fs.writeFileSync(file, png);
  const poseFile = path.join(data.root, 'processed/pose/pose-landmarks.json');
  const pose = readJson(poseFile);
  pose.joints.r_wrist.confidence = 0.1;
  writeJson(poseFile, pose);
  assert.throws(() => armOverlapPsd(data.source, { 'pose-job': data.jobId }), /invalid pose joint/);
  pose.joints.r_wrist.confidence = 1;
  writeJson(poseFile, pose);
  assert.equal(sha256File(data.source), sourceHash);
  data.layers.find((layer) => layer.name === 'Hand_R').hidden = true;
  fs.writeFileSync(data.source, writePsdBuffer({ width: 96, height: 96, children: data.layers },
    { generateThumbnail: false, trimImageData: false, noBackground: true }));
  assert.throws(() => armOverlapPsd(data.source, { 'pose-job': data.jobId }), /visible, fully opaque layer setting required/);
});
