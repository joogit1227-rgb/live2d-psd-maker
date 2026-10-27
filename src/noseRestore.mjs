import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from './psd.mjs';
import { ALIGNMENTS_ROOT, validatedAlignment } from './expressionAlignment.mjs';
import { expressionExportFile, layerState, replaceComposite } from './expressionPsd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, sha256File, writeJson } from './utils.mjs';

function processNose(mode, folder) {
  const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts', 'restore_nose.py'),
    mode, '--folder', folder], { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024,
    env: { ...process.env, PYTHONUTF8: '1' } });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '鼻の抽出・検証に失敗しました。');
}

export function restoreNose(sessionId, { exportId, referenceDir, planFile, root = ALIGNMENTS_ROOT } = {}) {
  if (!exportId || !referenceDir || !planFile) throw new Error('--from-export、--references-dir、--plan を指定してください。');
  const config = validatedAlignment(sessionId, { root });
  const source = expressionExportFile(sessionId, exportId, { root });
  const original = fs.readFileSync(source);
  const sourceSha256 = sha256File(source);
  const readOptions = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, readOptions);
  if (psd.children.length !== 38 || psd.children.some((layer) => layer.name === 'Nose' || !layer.imageData || layer.children)) {
    throw new Error('鼻を含まない38レイヤーPSDを指定してください。');
  }
  const faceIndex = psd.children.findIndex((layer) => layer.name === 'Face');
  if (faceIndex < 0) throw new Error('Faceレイヤーがありません。');
  const plan = readJson(planFile);
  if (!Array.isArray(plan.references) || plan.references.length < 1 || plan.references.length > 3
      || new Set(plan.references).size !== plan.references.length
      || plan.references.some((name) => typeof name !== 'string' || !/^[a-zA-Z0-9_.-]+\.png$/.test(name) || name.includes('..'))
      || !plan.references.includes(plan.source)) throw new Error('参照PNGの指定が不正です。');
  const before = psd.children.map(layerState);
  const runId = `nose-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(root, sessionId, 'nose-restoration', runId);
  fs.mkdirSync(path.join(folder, 'references'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'original-38layers.psd'), original, { flag: 'wx' });
  const report = { schemaVersion: 1, id: runId, ok: false, sessionId, sourceExportId: exportId,
    sourceSha256, sourceLayerCount: 38, expectedLayerCount: 39, scope: 'nose-only',
    eyeAndMouthChanges: false, colorConversion: false, references: [], psd: null };
  try {
    for (const name of plan.references) {
      const file = path.join(referenceDir, name);
      const hash = sha256File(file);
      fs.copyFileSync(file, path.join(folder, 'references', name), fs.constants.COPYFILE_EXCL);
      if (sha256File(path.join(folder, 'references', name)) !== hash) throw new Error('参照画像のコピーが一致しません。');
      report.references.push({ file: name, sha256: hash });
    }
    writeJson(path.join(folder, 'plan.json'), { ...plan, canvas: config.body.canvas, faceRect: config.body.faceRect });
    processNose('prepare', folder);
    const nose = readPngRgba(path.join(folder, 'nose-aligned.png'));
    psd.children.splice(faceIndex + 1, 0, { name: 'Nose', left: 0, top: 0, right: psd.width, bottom: psd.height,
      hidden: false, opacity: 1, blendMode: 'normal', imageData: nose });
    const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
    const candidate = path.join(folder, 'candidate.psd');
    fs.writeFileSync(candidate, replaceComposite(original, generated, fs.readFileSync(path.join(folder, 'cached-composite.bin'))), { flag: 'wx' });
    const written = readPsd(fs.readFileSync(candidate), readOptions);
    report.originalLayersExact = JSON.stringify(before) === JSON.stringify(written.children.filter((layer) => layer.name !== 'Nose').map(layerState));
    report.noseLayerExact = written.children.filter((layer) => layer.name === 'Nose').length === 1
      && written.children.find((layer) => layer.name === 'Nose').hidden === false
      && Buffer.from(written.children.find((layer) => layer.name === 'Nose').imageData.data).equals(Buffer.from(nose.data));
    report.layerCountExact = written.children.length === 39;
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(fs.readFileSync(candidate)));
    processNose('verify', folder);
    report.verification = readJson(path.join(folder, 'verification.json'));
    report.registration = readJson(path.join(folder, 'registration.json'));
    report.inputsUnchanged = sha256File(source) === sourceSha256 && report.references.every((entry) => sha256File(path.join(referenceDir, entry.file)) === entry.sha256);
    report.ok = report.originalLayersExact && report.noseLayerExact && report.layerCountExact && report.iccExact
      && report.verification.ok && report.inputsUnchanged;
    if (!report.ok) throw new Error('鼻の追加後の検証に失敗しました。元PSDは変更せず、検証用ファイルのみ保持しています。');
    report.psd = 'character-expressions-39layers-with-nose.psd';
    fs.renameSync(candidate, path.join(folder, report.psd));
    report.psdSha256 = sha256File(path.join(folder, report.psd));
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }
  writeJson(path.join(folder, 'manifest.json'), report);
  return { ok: report.ok, id: runId, folder, psd: report.psd && report.ok ? path.join(folder, report.psd) : null,
    sha256: report.psdSha256 || null, report: path.join(folder, 'manifest.json'), error: report.error || null };
}
