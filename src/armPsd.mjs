import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from './psd.mjs';
import { layerState, preserveComposite } from './expressionPsd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { loadJob } from './job.mjs';
import { localEnvironment } from './local.mjs';
import { PROJECT_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';

// ag-psd does not expose ICC resource 1039. Copy only that resource verbatim;
// unrelated resources that contain layer indices remain managed by the writer.
function resourceBlocks(buffer) {
  let start = 26;
  start += 4 + buffer.readUInt32BE(start);
  const end = start + 4 + buffer.readUInt32BE(start);
  const blocks = [];
  let offset = start + 4;
  while (offset < end) {
    const first = offset;
    if (buffer.toString('ascii', offset, offset + 4) !== '8BIM') throw new Error('PSDの画像リソース形式が不正です。');
    const id = buffer.readUInt16BE(offset + 4);
    offset += 6;
    const length = buffer[offset] + 1;
    offset += length + length % 2;
    const bytes = buffer.readUInt32BE(offset);
    offset += 4 + bytes + bytes % 2;
    if (offset > end) throw new Error('PSDの画像リソースが途中で切れています。');
    blocks.push({ id, bytes: buffer.subarray(first, offset) });
  }
  return { start, end, blocks };
}

function preserveIcc(original, generated) {
  const source = resourceBlocks(original), output = resourceBlocks(generated);
  const blocks = [...output.blocks.filter((entry) => entry.id !== 1039),
    ...source.blocks.filter((entry) => entry.id === 1039)];
  const data = Buffer.concat(blocks.map((entry) => entry.bytes));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([generated.subarray(0, output.start), size, data, generated.subarray(output.end)]);
}

function processArmPsd(mode, folder) {
  const { python } = localEnvironment();
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts/arm_psd.py'), mode, '--folder', folder], {
    cwd: PROJECT_ROOT, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '腕のPSD候補の生成・検証に失敗しました。');
}

export function exportArmPsd(jobId, { runId, expectedSourceSha256 } = {}) {
  assertJobId(runId);
  const { root, manifest: job } = loadJob(jobId);
  if (job.kind !== 'arm-overlap-psd') throw new Error('既存PSDから評価した腕の補完結果を指定してください。');
  const snapshots = new Map();
  function capture(file, expected) {
    const resolved = fs.realpathSync(file);
    const relative = path.relative(fs.realpathSync(root), resolved);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) throw new Error('入力ファイルが対象フォルダの外にあります。');
    const sha256 = sha256File(resolved);
    if (expected && sha256 !== expected) throw new Error('入力ハッシュが評価時と一致しません。');
    snapshots.set(resolved, sha256);
    return resolved;
  }
  const source = capture(path.join(root, 'input/source.psd'), job.input.sha256);
  if (expectedSourceSha256 && expectedSourceSha256 !== job.input.sha256) throw new Error('指定した基準PSDのハッシュと一致しません。');
  const run = path.join(root, 'processed/arm-overlap', runId);
  const evaluation = readJson(capture(path.join(run, 'manifest.json')));
  if (evaluation.jobId !== jobId || evaluation.runId !== runId || !['completed', 'partial'].includes(evaluation.status)
      || !evaluation.pixelChecksPass || !evaluation.sourceFilesUnchanged
      || !Number.isInteger(evaluation.completion_px) || evaluation.completion_px < 0 || evaluation.completion_px > 256) {
    throw new Error('検証済みの腕補完結果を指定してください。');
  }
  if (!Array.isArray(evaluation.inputs) || !evaluation.inputs.length) throw new Error('入力の検証記録がありません。');
  for (const input of evaluation.inputs) capture(path.resolve(root, input.file), input.sha256);
  const audit = readJson(capture(path.join(root, 'input/source-audit.json')));
  if (audit.sourceSha256 !== job.input.sha256) throw new Error('PSD抽出時のハッシュが一致しません。');
  const targets = new Set();
  const sides = evaluation.side === 'both' ? ['R', 'L'] : [evaluation.side];
  if (!sides.every((side) => ['R', 'L'].includes(side)) || !Array.isArray(evaluation.parts) || !evaluation.parts.length) throw new Error('腕の対象が不正です。');
  for (const part of evaluation.parts) {
    if (!/^(Shoulder|UpperArm|Elbow|Forearm|Hand)_[RL]$/.test(part.target)
        || !sides.includes(part.target.slice(-1)) || targets.has(part.target) || !part.pass
        || !['completed', 'disabled', 'fallback'].includes(part.status)) throw new Error('腕の対象または画素検証結果が不正です。');
    targets.add(part.target);
    for (const state of ['before', 'after', 'delta']) capture(path.join(run, state, `${part.target}.png`), state === 'before' ? part.inputSha256 : undefined);
  }
  for (const side of sides) for (const part of ['UpperArm', 'Forearm', 'Hand']) {
    if (!targets.has(`${part}_${side}`)) throw new Error('腕の必須パーツの検証記録が不足しています。');
  }
  const original = fs.readFileSync(source);
  const readOptions = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, readOptions);
  if (!psd.children?.length || psd.children.some((layer) => layer.children || !layer.imageData)) throw new Error('平坦な画素レイヤーのPSDが必要です。');
  if (psd.children.length !== audit.sourceLayerCount) throw new Error('抽出時と元レイヤー数が異なります。');
  const before = psd.children.map(layerState);
  const id = `arm-psd-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(run, 'psd-exports', id);
  fs.mkdirSync(folder, { recursive: true });
  const report = { schemaVersion: 1, id, jobId, runId, createdAt: new Date().toISOString(),
    sourceSha256: job.input.sha256, originalLayerCount: before.length, ok: false, psd: null,
    adopted: false, requiresReview: true, rigConfigured: false, colorConversion: false,
    pose: 'original-straight-arm', jointAngleMasksIncluded: false, completion_px: evaluation.completion_px };
  try {
    fs.writeFileSync(path.join(folder, 'original.psd'), original, { flag: 'wx' });
    for (const part of evaluation.parts) for (const state of ['before', 'after', 'delta']) {
      const directory = path.join(folder, 'raw', state);
      fs.mkdirSync(directory, { recursive: true });
      fs.copyFileSync(path.join(run, state, `${part.target}.png`), path.join(directory, `${part.target}.png`), fs.constants.COPYFILE_EXCL);
    }
    writeJson(path.join(folder, 'export-input.json'), { ...report, parts: evaluation.parts });
    processArmPsd('prepare', folder);
    const preparation = readJson(path.join(folder, 'preparation.json'));
    const additions = preparation.additions.map((entry) => {
      if (psd.children.some((layer) => layer.name === entry.name)) throw new Error('補完レイヤー名が元PSDと重複しています。');
      return { name: entry.name, left: 0, top: 0, right: psd.width, bottom: psd.height,
        hidden: false, opacity: 1, blendMode: 'normal', imageData: readPngRgba(path.join(folder, entry.file)) };
    });
    psd.children.unshift(...additions);
    let buffer = original;
    if (additions.length) {
      const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
      // The merged preview is unchanged; its original channel count is valid.
      generated.writeUInt16BE(original.readUInt16BE(12), 12);
      buffer = preserveComposite(original, preserveIcc(original, generated));
    }
    fs.writeFileSync(path.join(folder, 'candidate.psd'), buffer, { flag: 'wx' });
    const written = readPsd(buffer, readOptions);
    report.originalLayersExact = JSON.stringify(before) === JSON.stringify(written.children.slice(additions.length).map(layerState));
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(buffer));
    report.layerCount = written.children.length;
    report.additions = preparation.additions;
    report.parts = preparation.parts;
    processArmPsd('verify', folder);
    report.verification = readJson(path.join(folder, 'verification.json'));
    report.sourceInputsUnchanged = [...snapshots].every(([file, hash]) => sha256File(file) === hash);
    report.ok = report.originalLayersExact && report.iccExact && report.sourceInputsUnchanged
      && report.layerCount === before.length + additions.length && report.verification.ok;
    if (!report.ok) throw new Error('PSDの再読込検証に失敗しました。完成候補としては出力していません。');
    const name = `character-straight-arm-overlap-${report.layerCount}layers-candidate.psd`;
    fs.renameSync(path.join(folder, 'candidate.psd'), path.join(folder, name));
    report.psd = name;
    report.psdSha256 = sha256File(path.join(folder, name));
    report.qualityStatus = 'requires-rig-review';
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }
  writeJson(path.join(folder, 'manifest.json'), report);
  return { ok: report.ok, jobId, runId, exportId: id, folder, layerCount: report.layerCount,
    psd: report.psd ? path.join(folder, report.psd) : null, sha256: report.psdSha256 || null,
    report: path.join(folder, 'manifest.json'), adopted: false, requiresReview: true, error: report.error || null };
}
