import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from './psd.mjs';
import { ALIGNMENTS_ROOT, validatedAlignment, renderAlignment } from './expressionAlignment.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { PROJECT_ROOT, STATE_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';

export const EXPRESSION_LAYERS = { open: 'Mouth_Open', smile: 'Mouth_Smile', angry: 'Mouth_Angry', chin: 'Smile_Jaw' };
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');

function compositeOffset(buffer) {
  if (buffer.toString('ascii', 0, 4) !== '8BPS' || buffer.readUInt16BE(4) !== 1) throw new Error('通常のPSD形式のみ出力できます。');
  let offset = 26;
  for (let section = 0; section < 3; section++) {
    const length = buffer.readUInt32BE(offset);
    offset += 4 + length;
    if (offset > buffer.length) throw new Error('PSDセクションの長さが不正です。');
  }
  return offset;
}

// ag-psd re-mattes cached composite pixels, introducing rounding differences.
// All added layers are hidden, so the original compressed composite remains valid.
export function preserveComposite(original, generated) {
  checkCompositeHeader(original, generated);
  return replaceComposite(original, generated, original.subarray(compositeOffset(original)));
}

function checkCompositeHeader(original, generated) {
  if (!original.subarray(12, 26).equals(generated.subarray(12, 26))) {
    throw new Error('統合表示のチャンネル・寸法・色モードが変わったため、出力を中止しました。');
  }
}

export function replaceComposite(original, generated, data) {
  checkCompositeHeader(original, generated);
  return Buffer.concat([generated.subarray(0, compositeOffset(generated)), data]);
}

export function layerState(layer) {
  return { name: layer.name, rect: [layer.left, layer.top, layer.right, layer.bottom],
    visible: !layer.hidden, opacity: layer.opacity ?? 1, blendMode: layer.blendMode || 'normal',
    rgbaSha256: digest(layer.imageData.data) };
}

export function exportExpressionPsd(id, { root = ALIGNMENTS_ROOT, expectedRevision, expectedBodyLayers = 34 } = {}) {
  assertJobId(id);
  if (!Number.isInteger(expectedBodyLayers) || expectedBodyLayers < 1) throw new Error('元レイヤー数が不正です。');
  const session = path.join(root, id);
  const config = validatedAlignment(id, { root });
  if (expectedRevision !== undefined && expectedRevision !== config.revision) throw new Error('位置合わせが更新されています。保存値を再読込してから出力してください。');
  if (config.body.layers.length !== expectedBodyLayers) throw new Error(`元PSDは${expectedBodyLayers}レイヤーである必要があります。`);
  const originalFile = path.join(session, config.body.original);
  const original = fs.readFileSync(originalFile);
  const readOptions = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, readOptions);
  if (psd.children.length !== expectedBodyLayers || psd.children.some((layer) => layer.children || !layer.imageData)) {
    throw new Error('全身PSDのレイヤー構造が位置合わせ時と異なります。');
  }
  if (psd.children.some((layer) => Object.values(EXPRESSION_LAYERS).includes(layer.name))) throw new Error('追加表情のレイヤー名が元PSDと重複しています。');
  const mouthIndex = psd.children.findIndex((layer) => layer.name === 'Mouth');
  if (mouthIndex < 0 || psd.children[mouthIndex].hidden) throw new Error('元のMouthレイヤーが表示状態である必要があります。');
  const before = psd.children.map(layerState);
  const exportId = `expressions-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(session, 'exports', exportId);
  fs.mkdirSync(folder, { recursive: true });
  const total = expectedBodyLayers + 4;
  const finalName = `character-expressions-${total}layers.psd`;
  const candidate = path.join(folder, 'candidate.psd');
  const report = { schemaVersion: 1, id: exportId, sessionId: id, revision: config.revision,
    createdAt: new Date().toISOString(), ok: false, sourceSha256: digest(original),
    originalLayerCount: expectedBodyLayers, expectedLayerCount: total, colorConversion: false,
    jawPurpose: 'unconfirmed', jawStorage: 'independent-hidden-layer', smileJawLinked: false,
    alignmentSha256: null, originalLayerOrder: before.map((layer) => layer.name),
    additions: [], psd: null };
  try {
    const alignmentFile = path.join(folder, 'alignment.json');
    writeJson(alignmentFile, config);
    report.alignmentSha256 = sha256File(alignmentFile);
    // Re-render from immutable raw assets and saved transforms; never trust edited cached derivatives.
    const derived = path.join(folder, 'derived');
    renderAlignment(session, config, derived);
    const renderReport = readJson(path.join(derived, 'manifest.json'));
    const additions = [];
    for (const [role, name] of Object.entries(EXPRESSION_LAYERS)) {
      if (renderReport.parts[role].empty || renderReport.parts[role].clipped) throw new Error(`${name} が全透明またはキャンバス外です。位置合わせを確認してください。`);
      const asset = path.join(derived, 'aligned', `${role}.png`);
      const imageData = readPngRgba(asset);
      additions.push({ name, left: 0, top: 0, right: psd.width, bottom: psd.height,
        hidden: true, opacity: 1, blendMode: 'normal', imageData });
      report.additions.push({ role, name, hidden: true, asset: `derived/aligned/${role}.png`,
        rgbaSha256: digest(imageData.data), initialTransform: config.parts[role].initialTransform,
        adjustment: config.parts[role].adjustment, resolved: config.parts[role].resolved });
    }
    psd.children.splice(mouthIndex + 1, 0, ...additions);
    const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
    const output = preserveComposite(original, generated);
    fs.writeFileSync(candidate, output, { flag: 'wx' });
    const written = readPsd(output, readOptions);
    const originalReadback = written.children.filter((layer) => !Object.values(EXPRESSION_LAYERS).includes(layer.name)).map(layerState);
    report.originalLayersExact = JSON.stringify(before) === JSON.stringify(originalReadback);
    report.layerCountExact = written.children.length === total;
    report.layerOrder = written.children.map((layer) => layer.name);
    report.additionsExact = report.additions.every((entry) => {
      const matches = written.children.filter((layer) => layer.name === entry.name);
      return matches.length === 1 && matches[0].hidden === true && digest(matches[0].imageData.data) === entry.rgbaSha256;
    });
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(output));
    report.cachedCompositeExact = digest(readPsd(original, readOptions).imageData.data) === digest(written.imageData.data);
    writeJson(path.join(folder, 'manifest-input.json'), report);
    const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts/verify_expression_psd.py'),
      '--source', originalFile, '--output', candidate, '--manifest', path.join(folder, 'manifest-input.json'),
      '--report', path.join(folder, 'verification.json')], {
      encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024,
    });
    if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '独立したPSD検証に失敗しました。');
    report.independent = readJson(path.join(folder, 'verification.json'));
    const latest = validatedAlignment(id, { root });
    report.inputsUnchanged = digest(original) === sha256File(originalFile)
      && JSON.stringify(latest) === JSON.stringify(config);
    report.ok = report.originalLayersExact && report.layerCountExact && report.additionsExact && report.iccExact
      && report.cachedCompositeExact && report.independent.ok && report.inputsUnchanged;
    if (!report.ok) throw new Error('再読込検証で不一致がありました。検証用ファイルのみ保持し、完成PSDは作成していません。');
    fs.renameSync(candidate, path.join(folder, finalName));
    report.psd = finalName;
    report.psdSha256 = sha256File(path.join(folder, finalName));
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }
  writeJson(path.join(folder, 'manifest.json'), report);
  return { ok: report.ok, sessionId: id, exportId, revision: config.revision, layerCount: total,
    folder, psd: report.psd ? path.join(folder, report.psd) : null, sha256: report.psdSha256 || null,
    report: path.join(folder, 'manifest.json'), error: report.error || null };
}

export function expressionExportFile(id, exportId, { root = ALIGNMENTS_ROOT, artifact } = {}) {
  assertJobId(id); assertJobId(exportId);
  const folder = path.join(root, id, 'exports', exportId);
  const manifest = readJson(path.join(folder, 'manifest.json'));
  if (!manifest.ok || manifest.id !== exportId || manifest.sessionId !== id || path.basename(manifest.psd || '') !== manifest.psd) {
    throw new Error('検証済みのPSDが見つかりません。');
  }
  const file = path.join(folder, manifest.psd);
  if (sha256File(file) !== manifest.psdSha256) throw new Error('PSDの検証時ハッシュが一致しません。');
  if (artifact !== undefined) {
    if (!['contact-sheet.jpg', 'original-visible.png', 'output-visible.png', 'original-cached.png', 'output-cached.png',
      ...Object.values(EXPRESSION_LAYERS).map((name) => `preview-${name}.png`)].includes(artifact)) throw new Error('出力画像が見つかりません。');
    return path.join(folder, artifact);
  }
  return file;
}
