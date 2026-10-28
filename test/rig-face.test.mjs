import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { writePngRgba } from '../src/psd.mjs';
import { ACTIVE_MOUTHS, LEGACY_MOUTHS, EYE_PAIRS, prepareRigFace, deriveRigFaceEyes, faceRun } from '../src/rigFace.mjs';
import { compositeLayers, emptyImage, reinforceMouthUpperOutline, translateRgbaImage } from '../src/rigFaceImages.mjs';
import { eyeOpacity, mouthBlend, mouthGeometryOperations, FaceAuthoringSession } from '../src/rigFaceAuthoring.mjs';
import { STATE_ROOT, readJson, sha256File } from '../src/utils.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(STATE_ROOT, 'rig-face-test-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(STATE_ROOT));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const names = [...EYE_PAIRS.flat(), 'Face', 'Nose', 'Smile_Jaw', ...ACTIVE_MOUTHS.filter((n) => n !== 'Mouth_HalfOpen'), ...LEGACY_MOUTHS];
  while (names.length < 45) names.push(`Unused${names.length}`);
  const children = names.map((name) => {
    const imageData = emptyImage(10, 8), isEye = EYE_PAIRS.flat().includes(name);
    if (name === 'Face') for (let p = 0; p < imageData.data.length; p += 4) imageData.data.set([240, 190, 160, 255], p);
    else if (isEye) for (const x of [2, 7]) imageData.data.set([40, 90, 65, 128], (2 * 10 + x) * 4);
    else imageData.data.set([100, 30, 40, 255], (5 * 10 + 4) * 4);
    return { name, left: 0, top: 0, hidden: !isEye && name !== 'Face' && name !== 'Mouth_Normal', imageData, opacity: 1, blendMode: 'normal' };
  });
  // 合成順を本番と合わせ、顔の上に目を置く。
  children.unshift(children.splice(children.findIndex((l) => l.name === 'Face'), 1)[0]);
  const psd = { width: 10, height: 8, children };
  psd.imageData = compositeLayers(psd);
  const source = path.join(root, 'source.psd'), half = path.join(root, 'half.png');
  fs.writeFileSync(source, writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true }));
  writePngRgba(half, children.find((l) => l.name === 'Mouth_Normal').imageData);
  return { root, source, half };
}

test('46-layer preparation preserves original bytes and every original layer; half-open stays hidden', (t) => {
  const { root, source, half } = fixture(t), originalHash = sha256File(source);
  const prepared = prepareRigFace(source, half, { root, expectedSourceSha256: originalHash });
  assert.deepEqual(prepared.counts, { layers: 46, mouths: 7, activeMouths: 5, legacyMouths: 2, jaw: 1 });
  const run = faceRun(prepared.id, { root }), report = readJson(path.join(run.folder, 'reports/prepared.json'));
  assert.ok(Object.values(report.checks).every(Boolean));
  assert.equal(sha256File(source), originalHash);
  assert.equal(sha256File(path.join(run.folder, 'input/source-45.psd')), originalHash);
  assert.equal(run.manifest.normalMouthReview.approved, false);
  assert.equal(run.manifest.cmo3Exported, false);
  const another = prepareRigFace(source, half, { root });
  assert.notEqual(another.folder, prepared.folder);
});

test('eye derivation changes only six eye layers, keeps 46 layers and matches composite within one', (t) => {
  const { root, source, half } = fixture(t), originalHash = sha256File(source);
  const prepared = prepareRigFace(source, half, { root });
  const stage = deriveRigFaceEyes(prepared.id, { root });
  const report = readJson(path.join(prepared.folder, stage.report));
  assert.equal(report.ok, true);
  assert.equal(report.untouchedExact, true);
  assert.equal(report.comparison.outsideChangedPixels, 0);
  assert.ok(report.comparison.maxDifference <= 1);
  const psd = readPsd(fs.readFileSync(path.join(prepared.folder, stage.file)), { useImageData: true });
  assert.equal(psd.children.length, 46);
  for (const [left, right] of EYE_PAIRS) {
    const l = psd.children.find((layer) => layer.name === left).imageData;
    const r = psd.children.find((layer) => layer.name === right).imageData;
    assert.equal(l.data[(2 * 10 + 2) * 4 + 3], 0);
    assert.ok(l.data[(2 * 10 + 7) * 4 + 3] > 128);
    assert.equal(r.data[(2 * 10 + 7) * 4 + 3], 0);
    assert.ok(r.data[(2 * 10 + 2) * 4 + 3] > 128);
  }
  assert.equal(sha256File(source), originalHash);
  assert.deepEqual(deriveRigFaceEyes(prepared.id, { root }), stage);
});

test('hash mismatch and empty half-open refuse processing; corrupt work copy blocks eye edits', (t) => {
  const { root, source, half } = fixture(t), entries = fs.readdirSync(root);
  assert.throws(() => prepareRigFace(source, half, { root, expectedSourceSha256: '0'.repeat(64) }), /ハッシュ/);
  assert.deepEqual(fs.readdirSync(root), entries);
  const empty = path.join(root, 'empty.png');
  writePngRgba(empty, emptyImage(10, 8));
  assert.throws(() => prepareRigFace(source, empty, { root }), /非空/);
  const prepared = prepareRigFace(source, half, { root });
  fs.appendFileSync(prepared.psd, 'changed');
  assert.throws(() => deriveRigFaceEyes(prepared.id, { root }), /ハッシュ/);
  assert.equal(fs.existsSync(path.join(prepared.folder, 'working/eyes-46.psd')), false);
});

test('sleep and smile expressions never reveal normal eyes at any blink setting', () => {
  for (const mode of [0, 1, 2]) for (const open of [0, 0.1, 0.5, 1]) {
    const normal = eyeOpacity('EyeL', mode, open), sleep = eyeOpacity('Eye_Sleep_L', mode, open), smile = eyeOpacity('Eye_Smile_L', mode, open);
    assert.equal(normal + sleep + smile, 1);
    if (mode !== 0) assert.equal(normal, 0);
    if (mode === 1) assert.equal(sleep, 1);
    if (mode === 2) assert.equal(smile, 1);
  }
});

test('mouth transition has three anchors and positive geometry, not opacity alone', () => {
  assert.equal(mouthBlend(0).Mouth_Normal, 1);
  assert.equal(mouthBlend(0.35).Mouth_HalfOpen, 1);
  assert.equal(mouthBlend(1).Mouth_Open, 1);
  const half = [20, 10, 50, 17], full = [22, 9, 48, 29], normal = [20, 10, 50, 14];
  for (let i = 0; i <= 100; i++) {
    const open = i / 100, weights = Object.values(mouthBlend(open));
    assert.ok(weights.every((n) => n >= 0 && n <= 1));
    if (open >= 0.1 && (open <= 0.65 || open >= 0.7)) {
      assert.equal(Math.max(mouthBlend(open).Mouth_HalfOpen, mouthBlend(open).Mouth_Open), 1,
        '狭い切替区間以外は少なくとも一方の輪郭を完全表示する');
    }
    const ops = mouthGeometryOperations(half, half, full, normal, open);
    assert.ok(ops[0].factors.every((n) => Number.isFinite(n) && n > 0));
  }
  assert.notDeepEqual(mouthGeometryOperations(half, half, full, normal, 0), mouthGeometryOperations(half, half, full, normal, 1));
});

test('mouth textures do not overlap at the reported blurry openings', () => {
  for (const opening of [0.45, 0.6]) {
    assert.deepEqual(mouthBlend(opening), { Mouth_Normal: 0, Mouth_HalfOpen: 1, Mouth_Open: 0 });
  }
  assert.deepEqual(mouthBlend(0.7), { Mouth_Normal: 0, Mouth_HalfOpen: 0, Mouth_Open: 1 });
});

test('feature texture translation moves pixels without changing the source image', () => {
  const image = emptyImage(4, 4);
  image.data.set([10, 20, 30, 255], (2 * image.width + 1) * 4);
  const moved = translateRgbaImage(image, 0, -1);
  assert.deepEqual([...moved.data.subarray((image.width + 1) * 4, (image.width + 1) * 4 + 4)], [10, 20, 30, 255]);
  assert.deepEqual([...image.data.subarray((2 * image.width + 1) * 4, (2 * image.width + 1) * 4 + 4)], [10, 20, 30, 255]);
});

test('wrong project stops before any editing request; resume validates before switching', async (t) => {
  const { root, source, half } = fixture(t), prepared = prepareRigFace(source, half, { root });
  let edits = 0;
  const session = new FaceAuthoringSession(prepared.id, { workspace: async () => ({ project_id: 'other', busy: false }),
    operation: async () => { edits++; } }, { root });
  session.manifest.projectId = 'expected';
  await assert.rejects(session.mutate('rig_generate'), /別のモデル/);
  assert.equal(edits, 0);
  session.loadCapabilities = () => {};
  await assert.rejects(session.resumeFrom('before-import'), /eyes/);
  assert.equal(edits, 0);
});

test('upper and lower mouth outlines become continuous without painting transparent pixels', () => {
  const image = emptyImage(7, 5);
  for (let x = 1; x <= 5; x++) {
    const top = (1 * image.width + x) * 4, inner = (2 * image.width + x) * 4;
    image.data.set(x === 1 || x === 5 ? [55, 30, 35, 255] : [190, 115, 120, 80], top);
    image.data.set([170, 85, 95, 255], inner);
  }
  const beforeAlpha = image.data.filter((_, index) => index % 4 === 3 && image.data[index] === 0).length;
  const result = reinforceMouthUpperOutline(image);
  for (let x = 1; x <= 5; x++) {
    const p = (image.width + x) * 4;
    assert.deepEqual([...result.image.data.subarray(p, p + 3)], result.report.color);
    assert.equal(result.image.data[p + 3], 255);
    const lower = (2 * image.width + x) * 4;
    assert.deepEqual([...result.image.data.subarray(lower, lower + 3)], result.report.color);
    assert.equal(result.image.data[lower + 3], 255);
  }
  assert.equal(result.image.data.filter((_, index) => index % 4 === 3 && result.image.data[index] === 0).length, beforeAlpha);
  assert.equal(result.report.transparentPixelsAdded, 0);
  assert.equal(result.report.depth, 1);
});
