import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import './psd.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, sha256File, writeJson } from './utils.mjs';

const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');

// ag-psd does not expose ICC resource 1039. Inspect the original bytes directly.
export function psdIccInfo(buffer) {
  if (buffer.toString('ascii', 0, 4) !== '8BPS' || buffer.readUInt16BE(4) !== 1) throw new Error('PSD形式ではありません。');
  let offset = 26;
  offset += 4 + buffer.readUInt32BE(offset);
  const end = offset + 4 + buffer.readUInt32BE(offset);
  offset += 4;
  let profile = null;
  while (offset < end) {
    const signature = buffer.toString('ascii', offset, offset + 4);
    if (signature !== '8BIM') throw new Error('PSDの画像リソース形式が不正です。');
    const id = buffer.readUInt16BE(offset + 4);
    offset += 6;
    const nameLength = buffer[offset] + 1;
    offset += nameLength + nameLength % 2;
    const size = buffer.readUInt32BE(offset);
    offset += 4;
    if (offset + size > end) throw new Error('PSDの画像リソースが途中で切れています。');
    if (id === 1039) profile = buffer.subarray(offset, offset + size);
    offset += size + size % 2;
  }
  return { present: profile !== null, bytes: profile?.length || 0, sha256: profile === null ? null : digest(profile) };
}

function snapshot(psd) {
  const layers = [];
  function visit(entries, parent = '') {
    for (const [index, layer] of (entries || []).entries()) {
      const location = `${parent}/${index}`;
      layers.push({ location, name: layer.name, rect: [layer.left, layer.top, layer.right, layer.bottom],
        visible: !layer.hidden, opacity: layer.opacity ?? 1, blendMode: layer.blendMode || 'normal',
        size: layer.imageData ? [layer.imageData.width, layer.imageData.height] : null,
        rgbaSha256: layer.imageData ? digest(layer.imageData.data) : null });
      if (layer.children) visit(layer.children, location);
    }
  }
  visit(psd.children);
  return { canvas: [psd.width, psd.height], depth: psd.bitsPerChannel, mode: psd.colorMode, layers };
}

export function verifyPsdRoundtrip(source, { expectedLayers = 34, root = path.join(STATE_ROOT, 'psd-roundtrip') } = {}) {
  if (!Number.isInteger(expectedLayers) || expectedLayers < 1) throw new Error('レイヤー数は正の整数で指定してください。');
  const input = fs.readFileSync(source);
  const sourceSha256 = digest(input);
  const id = `roundtrip-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(root, id);
  fs.mkdirSync(folder, { recursive: true });
  const originalFile = path.join(folder, 'original.psd'), outputFile = path.join(folder, 'roundtrip.psd');
  fs.writeFileSync(originalFile, input, { flag: 'wx' });
  const report = { schemaVersion: 1, id, ok: false, sourceFile: path.basename(source), sourceSha256,
    expectedLayers, original: 'original.psd', output: 'roundtrip.psd', colorConversion: false,
    writer: 'ag-psd', independentReader: 'psd-tools', createdAt: new Date().toISOString() };
  try {
    const options = { useImageData: true, useRawThumbnail: true };
    const psd = readPsd(input, options);
    const before = snapshot(psd);
    if (before.layers.length !== expectedLayers) throw new Error(`レイヤー数が想定と異なります：${before.layers.length} / ${expectedLayers}`);
    fs.writeFileSync(outputFile, writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true }), { flag: 'wx' });
    const after = snapshot(readPsd(fs.readFileSync(outputFile), options));
    const iccBefore = psdIccInfo(input), iccAfter = psdIccInfo(fs.readFileSync(outputFile));
    report.agPsd = { before, after, exact: JSON.stringify(before) === JSON.stringify(after) };
    report.icc = { before: iccBefore, after: iccAfter, exact: JSON.stringify(iccBefore) === JSON.stringify(iccAfter) };
    report.outputSha256 = sha256File(outputFile);
    const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts/verify_psd_roundtrip.py'),
      '--source', originalFile, '--output', outputFile, '--report', path.join(folder, 'independent.json')],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '独立したPSD読取検証に失敗しました。');
    report.independent = readJson(path.join(folder, 'independent.json'));
    report.sourceUnchanged = sha256File(source) === sourceSha256;
    report.ok = report.agPsd.exact && report.icc.exact && report.independent.ok && report.sourceUnchanged;
    report.failedChecks = [!report.agPsd.exact && 'layer-rgba-or-metadata', !report.icc.exact && 'icc-resource',
      !report.independent.ok && 'independent-reader', !report.sourceUnchanged && 'source-changed'].filter(Boolean);
    if (!report.ok) report.error = `再出力の一致検証に失敗しました：${report.failedChecks.join(', ')}。後続の位置合わせには進んでいません。`;
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    report.sourceUnchanged = sha256File(source) === sourceSha256;
  }
  writeJson(path.join(folder, 'report.json'), report);
  return { ok: report.ok, id, sourceSha256, outputSha256: report.outputSha256 || null,
    sourceUnchanged: report.sourceUnchanged, folder, report: path.join(folder, 'report.json'), error: report.error || null };
}
