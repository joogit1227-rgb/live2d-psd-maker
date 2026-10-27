import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from './psd.mjs';
import { ALIGNMENTS_ROOT } from './expressionAlignment.mjs';
import { layerState, replaceComposite } from './expressionPsd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { PROJECT_ROOT, STATE_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';

export const REPAIR_TARGETS = ['Mouth_Normal', 'Mouth_Smile'];

function processRepair(mode, folder) {
  const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts', 'repair_mouth_lines.py'), mode, '--folder', folder],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '口の線の補修・検証に失敗しました。');
}

export function repairMouthLines(sessionId, { revisionId, assetsDir, root = ALIGNMENTS_ROOT } = {}) {
  assertJobId(sessionId);
  if (!revisionId || !assetsDir) throw new Error('--from-revision と --assets-dir を指定してください。');
  assertJobId(revisionId);
  const sourceFolder = path.join(root, sessionId, 'mouth-adjustments', revisionId);
  const baseline = readJson(path.join(sourceFolder, 'manifest.json'));
  if (!baseline.ok || baseline.sessionId !== sessionId || !baseline.psd || path.basename(baseline.psd) !== baseline.psd) throw new Error('検証済みの45レイヤーPSDを指定してください。');
  const source = path.join(sourceFolder, baseline.psd);
  if (sha256File(source) !== baseline.psdSha256) throw new Error('基準PSDのハッシュが一致しません。');
  const original = fs.readFileSync(source);
  const options = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, options);
  if (psd.children.length !== 45 || REPAIR_TARGETS.some((name) => psd.children.filter((layer) => layer.name === name && layer.imageData).length !== 1)) throw new Error('通常口・微笑み口を含む45レイヤーPSDが必要です。');
  const id = `mouth-lines-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(root, sessionId, 'mouth-line-repairs', id);
  fs.mkdirSync(path.join(folder, 'paint'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'original-45layers.psd'), original, { flag: 'wx' });
  const report = { schemaVersion: 1, id, sessionId, sourceRevisionId: revisionId, sourceSha256: baseline.psdSha256,
    ok: false, layerCount: 45, changedLayers: REPAIR_TARGETS, geometry: 'original-ink-bounds-preserved',
    colorConversion: false, paint: [], psd: null };
  try {
    for (const name of REPAIR_TARGETS) {
      const file = path.join(assetsDir, `${name}.png`), hash = sha256File(file);
      fs.copyFileSync(file, path.join(folder, 'paint', `${name}.png`), fs.constants.COPYFILE_EXCL);
      report.paint.push({ layer: name, file: `${name}.png`, sha256: hash });
    }
    const prompts = path.join(assetsDir, 'prompts.json');
    if (fs.existsSync(prompts)) fs.copyFileSync(prompts, path.join(folder, 'generation-prompts.json'), fs.constants.COPYFILE_EXCL);
    processRepair('prepare', folder);
    const before = psd.children.filter((layer) => !REPAIR_TARGETS.includes(layer.name)).map(layerState);
    for (const name of REPAIR_TARGETS) psd.children.find((layer) => layer.name === name).imageData = readPngRgba(path.join(folder, 'repaired', `${name}.png`));
    const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
    const buffer = replaceComposite(original, generated, fs.readFileSync(path.join(folder, 'cached-composite.bin')));
    fs.writeFileSync(path.join(folder, 'candidate.psd'), buffer, { flag: 'wx' });
    const written = readPsd(buffer, options);
    report.other43LayersExact = JSON.stringify(before) === JSON.stringify(written.children.filter((layer) => !REPAIR_TARGETS.includes(layer.name)).map(layerState));
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(buffer));
    processRepair('verify', folder);
    report.repairs = readJson(path.join(folder, 'repairs.json'));
    report.verification = readJson(path.join(folder, 'verification.json'));
    report.inputsUnchanged = sha256File(source) === baseline.psdSha256 && report.paint.every((entry) => sha256File(path.join(assetsDir, entry.file)) === entry.sha256);
    report.ok = report.other43LayersExact && report.iccExact && written.children.length === 45 && report.verification.ok && report.inputsUnchanged;
    if (!report.ok) throw new Error('口の線の再読込検証に失敗しました。完成PSDは作成していません。');
    report.psd = 'character-eye-mouth-expressions-45layers-mouth-lines-repaired.psd';
    fs.renameSync(path.join(folder, 'candidate.psd'), path.join(folder, report.psd));
    report.psdSha256 = sha256File(path.join(folder, report.psd));
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }
  writeJson(path.join(folder, 'manifest.json'), report);
  return { ok: report.ok, id, folder, psd: report.ok ? path.join(folder, report.psd) : null,
    sha256: report.psdSha256 || null, report: path.join(folder, 'manifest.json'), error: report.error || null };
}
