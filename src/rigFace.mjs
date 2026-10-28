import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba, writePngRgba } from './psd.mjs';
import { layerState, preserveComposite } from './expressionPsd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { alphaBounds, alphaOver, compositeLayers, emptyImage, imageDifference, reconcileEyeRounding } from './rigFaceImages.mjs';
import { PROJECT_ROOT, STATE_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';

export const RIG_FACE_ROOT = path.join(STATE_ROOT, 'rig-face');
export const ACTIVE_MOUTHS = ['Mouth_Normal', 'Mouth_HalfOpen', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Punsuka'];
export const LEGACY_MOUTHS = ['Mouth', 'Mouth_Angry'];
export const EYE_PAIRS = [['EyeWhiteL', 'EyeWhiteR'], ['EyeL', 'EyeR'], ['EyelashL', 'EyelashR']];
const OPTIONS = { useImageData: true, useRawThumbnail: true };
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function faceRun(id, { root = RIG_FACE_ROOT } = {}) {
  assertJobId(id);
  const folder = path.join(root, id), manifest = readJson(path.join(folder, 'manifest.json'));
  if (manifest.id !== id || manifest.kind !== 'rig-face') throw new Error('表情調整の記録が一致しません。');
  return { folder, manifest };
}

export function saveFaceRun(folder, manifest) {
  writeJson(path.join(folder, 'manifest.json'), manifest);
}

function assertFlat(psd, count) {
  if (psd.children?.length !== count || psd.children.some((l) => !l.imageData || l.children)) {
    throw new Error(`${count}枚の平坦な画素レイヤーが必要です。`);
  }
  if (new Set(psd.children.map((l) => l.name)).size !== count) throw new Error('レイヤー名が重複しています。');
}

function counts(psd) {
  return { layers: psd.children.length,
    mouths: psd.children.filter((l) => l.name.startsWith('Mouth')).length,
    activeMouths: psd.children.filter((l) => ACTIVE_MOUTHS.includes(l.name)).length,
    legacyMouths: psd.children.filter((l) => LEGACY_MOUTHS.includes(l.name)).length,
    jaw: psd.children.filter((l) => l.name === 'Smile_Jaw').length };
}

export function prepareRigFace(source, halfOpen, { expectedSourceSha256, root = RIG_FACE_ROOT } = {}) {
  if (!source || !halfOpen) throw new Error('元PSDと位置合わせ済みの半開き口PNGを指定してください。');
  const bytes = fs.readFileSync(source), sourceHash = digest(bytes), halfBytes = fs.readFileSync(halfOpen);
  if (expectedSourceSha256 && sourceHash !== expectedSourceSha256) throw new Error('元PSDのハッシュが一致しません。');
  if (bytes.length < 26) throw new Error('PSDのヘッダーが不正です。');
  if (bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3) throw new Error('8bit RGB PSDが必要です。');
  const psd = readPsd(bytes, OPTIONS);
  assertFlat(psd, 45);
  for (const name of [...EYE_PAIRS.flat(), 'Face', 'Nose', 'Smile_Jaw', ...ACTIVE_MOUTHS.filter((n) => n !== 'Mouth_HalfOpen'), ...LEGACY_MOUTHS]) {
    if (!psd.children.some((l) => l.name === name)) throw new Error(`必要なレイヤーがありません：${name}`);
  }
  if (psd.children.some((l) => l.name === 'Mouth_HalfOpen')) throw new Error('半開き口が既に追加されています。');
  const half = readPngRgba(halfOpen);
  if (half.width !== psd.width || half.height !== psd.height || !alphaBounds(half)) throw new Error('半開き口はPSDと同寸法の非空透過PNGで指定してください。');
  const id = `face-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const folder = path.join(root, id);
  for (const sub of ['input', 'working', 'assets', 'reports', 'checkpoints', 'previews']) fs.mkdirSync(path.join(folder, sub), { recursive: true });
  fs.writeFileSync(path.join(folder, 'input/source-45.psd'), bytes, { flag: 'wx' });
  fs.writeFileSync(path.join(folder, 'input/half-open.png'), halfBytes, { flag: 'wx' });
  const before = psd.children.map(layerState);
  const mouthIndex = psd.children.findIndex((l) => l.name === 'Mouth_Punsuka');
  psd.children.splice(mouthIndex + 1, 0, { name: 'Mouth_HalfOpen', left: 0, top: 0, right: psd.width, bottom: psd.height,
    hidden: true, opacity: 1, blendMode: 'normal', imageData: half });
  const generated = preserveComposite(bytes, writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true }));
  const written = readPsd(generated, OPTIONS);
  const oldReadback = written.children.filter((l) => l.name !== 'Mouth_HalfOpen').map(layerState);
  const checks = { original45LayersExact: JSON.stringify(before) === JSON.stringify(oldReadback),
    iccExact: JSON.stringify(psdIccInfo(bytes)) === JSON.stringify(psdIccInfo(generated)),
    cachedCompositeExact: digest(readPsd(bytes, OPTIONS).imageData.data) === digest(written.imageData.data),
    hiddenHalfOpenExact: written.children.filter((l) => l.name === 'Mouth_HalfOpen' && l.hidden && digest(l.imageData.data) === digest(half.data)).length === 1,
    layerCount46: written.children.length === 46, sourceUnchanged: sha256File(source) === sourceHash,
    copiedInputExact: sha256File(path.join(folder, 'input/source-45.psd')) === sourceHash };
  const ok = Object.values(checks).every(Boolean);
  const report = { checks, counts: counts(written), originalLayers: before, workingLayers: written.children.map(layerState) };
  writeJson(path.join(folder, 'reports/prepared.json'), report);
  const manifest = { schemaVersion: 1, kind: 'rig-face', id, createdAt: new Date().toISOString(),
    source: { file: 'input/source-45.psd', sha256: sourceHash }, halfOpen: { file: 'input/half-open.png', sha256: digest(halfBytes) },
    canvas: [psd.width, psd.height], colorConversion: false, counts: report.counts,
    stages: { prepared: { ok, report: 'reports/prepared.json' } }, status: ok ? 'prepared' : 'failed',
    normalMouthReview: { required: true, approved: false }, modelSaved: false, cmo3Exported: false, cubismVerified: false };
  if (ok) {
    fs.writeFileSync(path.join(folder, 'working/prepared-46.psd'), generated, { flag: 'wx' });
    manifest.working = { file: 'working/prepared-46.psd', sha256: digest(generated) };
    for (const [index, layer] of written.children.entries()) writePngRgba(path.join(folder, 'assets', `${String(index).padStart(3, '0')}.png`), layer.imageData);
  }
  saveFaceRun(folder, manifest);
  if (!ok) throw new Error('46レイヤーPSDの一致検証に失敗しました。後続処理は行っていません。');
  return { ok, id, folder, counts: report.counts, psd: path.join(folder, manifest.working.file) };
}

export function deriveRigFaceEyes(id, options = {}) {
  const { folder, manifest } = faceRun(id, options);
  if (!manifest.stages.prepared?.ok) throw new Error('PSD準備が未完了です。');
  if (manifest.stages.eyePixels?.ok) return manifest.stages.eyePixels;
  const file = path.join(folder, manifest.working.file);
  if (sha256File(file) !== manifest.working.sha256) throw new Error('作業PSDのハッシュが変わっています。');
  const bytes = fs.readFileSync(file), psd = readPsd(bytes, OPTIONS);
  assertFlat(psd, 46);
  const oldStates = psd.children.map(layerState), before = compositeLayers(psd);
  const face = psd.children.find((l) => l.name === 'Face');
  const box = alphaBounds(face.imageData), splitX = Math.round((box[0] + box[2]) / 2 + (face.left || 0));
  const allowed = new Uint8Array(psd.width * psd.height), pairs = [];
  for (const names of EYE_PAIRS) {
    const [leftLayer, rightLayer] = names.map((name) => psd.children.find((l) => l.name === name));
    if (JSON.stringify(layerState(leftLayer).rect) !== JSON.stringify(layerState(rightLayer).rect)
      || digest(leftLayer.imageData.data) !== digest(rightLayer.imageData.data)
      || leftLayer.hidden || rightLayer.hidden || (leftLayer.opacity ?? 1) !== 1 || (rightLayer.opacity ?? 1) !== 1) {
      throw new Error('左右重複の前提が一致しません。自動分割は行いません。');
    }
    const merged = alphaOver(leftLayer.imageData, rightLayer.imageData);
    const split = [emptyImage(merged.width, merged.height), emptyImage(merged.width, merged.height)];
    for (let y = 0; y < merged.height; y++) for (let x = 0; x < merged.width; x++) {
      const p = (y * merged.width + x) * 4, canvasX = x + (leftLayer.left || 0), canvasY = y + (leftLayer.top || 0);
      if (Math.abs(canvasX - splitX) < 1 && merged.data[p + 3]) throw new Error('目の分割線が可視画素と重なっています。');
      if (merged.data[p + 3]) allowed[canvasY * psd.width + canvasX] = 1;
      split[canvasX >= splitX ? 0 : 1].data.set(merged.data.subarray(p, p + 4), p);
    }
    leftLayer.imageData = split[0]; rightLayer.imageData = split[1];
    if (split.some((image) => !alphaBounds(image))) throw new Error('左右いずれかの目が空になりました。');
    for (let i = 0; i < 2; i++) writePngRgba(path.join(folder, 'assets', `${names[i]}-split.png`), split[i]);
    pairs.push({ names, splitX, sourcePairCompositeSha256: digest(merged.data), derivedRgbaSha256: split.map((image) => digest(image.data)) });
  }
  const rounding = reconcileEyeRounding(psd, before, new Set(EYE_PAIRS.flat()));
  for (const pair of pairs) {
    pair.derivedRgbaSha256 = pair.names.map((name) => {
      const image = psd.children.find((l) => l.name === name).imageData;
      writePngRgba(path.join(folder, 'assets', `${name}-split.png`), image);
      return digest(image.data);
    });
  }
  const comparison = imageDifference(before, compositeLayers(psd), allowed);
  writeJson(path.join(folder, 'reports/eye-split-comparison.json'), { comparison, pairs, splitX, rounding });
  if (comparison.outsideChangedPixels || comparison.maxDifference > 1) throw new Error('左右分割後の初期表示に許容値を超える差があります。');
  const output = preserveComposite(bytes, writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true }));
  const readback = readPsd(output, OPTIONS);
  const names = new Set(EYE_PAIRS.flat());
  const untouchedExact = JSON.stringify(oldStates.filter((l) => !names.has(l.name)))
    === JSON.stringify(readback.children.filter((l) => !names.has(l.name)).map(layerState));
  if (!untouchedExact || readback.children.length !== 46) throw new Error('目以外のレイヤーが変わりました。');
  if (sha256File(path.join(folder, manifest.source.file)) !== manifest.source.sha256) throw new Error('退避した原本のハッシュが変わっています。');
  fs.writeFileSync(path.join(folder, 'working/eyes-46.psd'), output, { flag: 'wx' });
  const report = { ok: true, counts: counts(readback), comparison, untouchedExact, pairs, rounding,
    sourceUnchanged: sha256File(path.join(folder, manifest.source.file)) === manifest.source.sha256,
    layerStates: readback.children.map(layerState) };
  writeJson(path.join(folder, 'reports/eye-pixels.json'), report);
  manifest.stages.eyePixels = { ok: true, report: 'reports/eye-pixels.json', file: 'working/eyes-46.psd', sha256: digest(output) };
  saveFaceRun(folder, manifest);
  return manifest.stages.eyePixels;
}

export async function rigFaceCommand(positional, options) {
  const [command, id] = positional;
  if (command === 'prepare') return prepareRigFace(id, options['half-open'], { expectedSourceSha256: options['source-sha256'] });
  if (command === 'verify' && options.stage === 'prepared') {
    const { folder, manifest } = faceRun(id);
    if (!manifest.stages.prepared?.ok) throw new Error('PSD準備が未完了です。');
    const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts/verify_rig_face.py'), '--run', folder],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error('独立したPSD読取検証に失敗しました。prepared-independent.jsonを確認してください。');
    const report = readJson(path.join(folder, 'reports/prepared-independent.json'));
    manifest.stages.preparedIndependent = { ok: report.ok, report: 'reports/prepared-independent.json' };
    saveFaceRun(folder, manifest);
    return report;
  }
  const { runFaceOperation } = await import('./rigFaceAuthoring.mjs');
  return runFaceOperation(command, id, options);
}
