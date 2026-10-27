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

const TARGETS = ['Mouth_Normal', 'Mouth_Punsuka'];

function processMouths(mode, folder) {
  const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts', 'revise_mouths.py'), mode, '--folder', folder],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '口の調整・検証に失敗しました。');
}

export function reviseMouths(sessionId, { sourceSetId, referenceDir, planFile, root = ALIGNMENTS_ROOT } = {}) {
  assertJobId(sessionId);
  if (!sourceSetId || !referenceDir || !planFile) throw new Error('--from-set、--references-dir、--plan を指定してください。');
  assertJobId(sourceSetId);
  const sourceFolder = path.join(root, sessionId, 'expression-sets', sourceSetId);
  const baseline = readJson(path.join(sourceFolder, 'manifest.json'));
  if (!baseline.ok || baseline.sessionId !== sessionId || !baseline.psd || path.basename(baseline.psd) !== baseline.psd) throw new Error('検証済みの43レイヤーPSDを指定してください。');
  const source = path.join(sourceFolder, baseline.psd);
  if (sha256File(source) !== baseline.psdSha256) throw new Error('基準PSDのハッシュが一致しません。');
  const original = fs.readFileSync(source);
  const options = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, options);
  if (psd.children.length !== 43 || psd.children.some((layer) => !layer.imageData || layer.children || TARGETS.includes(layer.name))
      || psd.children.filter((layer) => layer.name === 'Mouth' && !layer.hidden).length !== 1
      || psd.children.filter((layer) => layer.name === 'Nose' && !layer.hidden).length !== 1) throw new Error('通常口と鼻が表示された43レイヤーPSDが必要です。');
  const plan = readJson(planFile);
  if (!Array.isArray(plan.parts) || plan.parts.length !== 2 || new Set(plan.parts.map((part) => part.name)).size !== 2
      || plan.parts.some((part) => !TARGETS.includes(part.name) || !/^[a-zA-Z0-9_.-]+\.png$/.test(part.source) || part.source.includes('..'))) throw new Error('ノーマル口とぷんすか口の参照PNGを指定してください。');
  const before = psd.children.map(layerState);
  const id = `mouth-adjustment-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(root, sessionId, 'mouth-adjustments', id);
  fs.mkdirSync(path.join(folder, 'references'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'original-43layers.psd'), original, { flag: 'wx' });
  const report = { schemaVersion: 1, id, sessionId, sourceSetId, ok: false, sourceSha256: baseline.psdSha256,
    expectedLayerCount: 45, allowedVisibilityChanges: ['Mouth'], colorConversion: false, references: [], psd: null };
  try {
    for (const name of new Set(plan.parts.map((part) => part.source))) {
      const file = path.join(referenceDir, name), hash = sha256File(file);
      fs.copyFileSync(file, path.join(folder, 'references', name), fs.constants.COPYFILE_EXCL);
      if (sha256File(path.join(folder, 'references', name)) !== hash) throw new Error('参照PNGのコピーが一致しません。');
      report.references.push({ file: name, sha256: hash });
    }
    writeJson(path.join(folder, 'plan.json'), { ...plan, canvas: [psd.width, psd.height] });
    processMouths('prepare', folder);
    psd.children.find((layer) => layer.name === 'Mouth').hidden = true;
    const mouthIndex = psd.children.findIndex((layer) => layer.name === 'Mouth_Angry');
    psd.children.splice(mouthIndex + 1, 0, ...TARGETS.map((name) => ({ name, left: 0, top: 0, right: psd.width, bottom: psd.height,
      hidden: name !== 'Mouth_Normal', opacity: 1, blendMode: 'normal', imageData: readPngRgba(path.join(folder, 'aligned', `${name}.png`)) })));
    const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
    const buffer = replaceComposite(original, generated, fs.readFileSync(path.join(folder, 'cached-composite.bin')));
    fs.writeFileSync(path.join(folder, 'candidate.psd'), buffer, { flag: 'wx' });
    const written = readPsd(buffer, options);
    const preserved = written.children.filter((layer) => !TARGETS.includes(layer.name)).map(layerState);
    const expected = before.map((layer) => layer.name === 'Mouth' ? { ...layer, visible: false } : layer);
    report.originalLayersPreserved = JSON.stringify(expected) === JSON.stringify(preserved);
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(buffer));
    processMouths('verify', folder);
    report.registration = readJson(path.join(folder, 'registration.json'));
    report.verification = readJson(path.join(folder, 'verification.json'));
    report.inputsUnchanged = sha256File(source) === baseline.psdSha256 && report.references.every((entry) => sha256File(path.join(referenceDir, entry.file)) === entry.sha256);
    report.ok = report.originalLayersPreserved && report.iccExact && written.children.length === 45 && report.verification.ok && report.inputsUnchanged;
    if (!report.ok) throw new Error('口の調整後の検証で不一致がありました。完成PSDは作成していません。');
    report.psd = 'character-eye-mouth-expressions-45layers.psd';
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
