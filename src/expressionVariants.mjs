import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { readPngRgba } from './psd.mjs';
import { ALIGNMENTS_ROOT } from './expressionAlignment.mjs';
import { layerState, preserveComposite } from './expressionPsd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { PROJECT_ROOT, STATE_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';

export const EYE_VARIANTS = ['Eye_Sleep_R', 'Eye_Sleep_L', 'Eye_Smile_R', 'Eye_Smile_L'];

function processVariants(mode, folder) {
  const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts', 'expression_variants.py'), mode, '--folder', folder],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || '表情差分の作成・検証に失敗しました。');
}

export function buildExpressionVariants(sessionId, { noseRunId, referenceDir, planFile, root = ALIGNMENTS_ROOT } = {}) {
  assertJobId(sessionId);
  if (!noseRunId || !referenceDir || !planFile) throw new Error('--from-nose、--references-dir、--plan を指定してください。');
  assertJobId(noseRunId);
  const sourceFolder = path.join(root, sessionId, 'nose-restoration', noseRunId);
  const baseline = readJson(path.join(sourceFolder, 'manifest.json'));
  if (!baseline.ok || baseline.sessionId !== sessionId || !baseline.psd || path.basename(baseline.psd) !== baseline.psd) {
    throw new Error('検証済みの鼻付きPSDを指定してください。');
  }
  const source = path.join(sourceFolder, baseline.psd);
  if (sha256File(source) !== baseline.psdSha256) throw new Error('鼻付き基準PSDのハッシュが一致しません。');
  const original = fs.readFileSync(source);
  const options = { useImageData: true, useRawThumbnail: true };
  const psd = readPsd(original, options);
  const required = ['Face', 'Nose', 'EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR',
    'Mouth', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Angry', 'Smile_Jaw'];
  if (psd.children.length !== 39 || required.some((name) => psd.children.filter((layer) => layer.name === name).length !== 1)
      || psd.children.find((layer) => layer.name === 'Nose').hidden || psd.children.some((layer) => !layer.imageData || layer.children || EYE_VARIANTS.includes(layer.name))) {
    throw new Error('鼻と既存の目・口を含む39レイヤーPSDが必要です。');
  }
  const plan = readJson(planFile);
  if (!Array.isArray(plan.parts) || plan.parts.length !== 4 || new Set(plan.parts.map((part) => part.name)).size !== 4
      || plan.parts.some((part) => !EYE_VARIANTS.includes(part.name) || !/^[a-zA-Z0-9_.-]+\.png$/.test(part.source) || part.source.includes('..'))) {
    throw new Error('眠り目・笑い目の左右4パーツを指定してください。');
  }
  const id = `face-expressions-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = path.join(root, sessionId, 'expression-sets', id);
  fs.mkdirSync(path.join(folder, 'references'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'original-39layers.psd'), original, { flag: 'wx' });
  const report = { schemaVersion: 1, id, sessionId, sourceNoseRunId: noseRunId, ok: false,
    sourceSha256: baseline.psdSha256, originalLayerCount: 39, expectedLayerCount: 43,
    colorConversion: false, jawLinked: false, references: [], psd: null };
  try {
    for (const name of new Set(plan.parts.map((part) => part.source))) {
      const file = path.join(referenceDir, name);
      const hash = sha256File(file);
      fs.copyFileSync(file, path.join(folder, 'references', name), fs.constants.COPYFILE_EXCL);
      if (sha256File(path.join(folder, 'references', name)) !== hash) throw new Error('参照PNGのコピーが一致しません。');
      report.references.push({ file: name, sha256: hash });
    }
    writeJson(path.join(folder, 'plan.json'), { ...plan, canvas: [psd.width, psd.height] });
    processVariants('prepare', folder);
    const before = psd.children.map(layerState);
    const additions = EYE_VARIANTS.map((name) => ({ name, left: 0, top: 0, right: psd.width, bottom: psd.height,
      hidden: true, opacity: 1, blendMode: 'normal', imageData: readPngRgba(path.join(folder, 'aligned', `${name}.png`)) }));
    const eyeIndex = psd.children.findIndex((layer) => layer.name === 'EyelashR');
    psd.children.splice(eyeIndex + 1, 0, ...additions);
    const buffer = preserveComposite(original, writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true }));
    const candidate = path.join(folder, 'candidate.psd');
    fs.writeFileSync(candidate, buffer, { flag: 'wx' });
    const readback = readPsd(buffer, options);
    report.originalLayersExact = JSON.stringify(before) === JSON.stringify(readback.children.filter((layer) => !EYE_VARIANTS.includes(layer.name)).map(layerState));
    report.additionsExact = additions.every((part) => {
      const written = readback.children.filter((layer) => layer.name === part.name);
      return written.length === 1 && written[0].hidden === true
        && Buffer.from(written[0].imageData.data).equals(Buffer.from(part.imageData.data));
    });
    report.layerCountExact = readback.children.length === 43;
    report.iccExact = JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(buffer));
    processVariants('verify', folder);
    report.verification = readJson(path.join(folder, 'verification.json'));
    report.registration = readJson(path.join(folder, 'registration.json'));
    report.inputsUnchanged = sha256File(source) === baseline.psdSha256
      && report.references.every((entry) => sha256File(path.join(referenceDir, entry.file)) === entry.sha256);
    report.ok = report.originalLayersExact && report.additionsExact && report.layerCountExact && report.iccExact
      && report.verification.ok && report.inputsUnchanged;
    if (!report.ok) throw new Error('表情PSDの検証で不一致がありました。完成PSDは作成せず、検証結果のみ保持しています。');
    report.psd = 'character-eye-mouth-expressions-43layers.psd';
    fs.renameSync(candidate, path.join(folder, report.psd));
    report.psdSha256 = sha256File(path.join(folder, report.psd));
  } catch (error) {
    report.ok = false;
    report.error = error instanceof Error ? error.message : String(error);
  }
  writeJson(path.join(folder, 'manifest.json'), report);
  return { ok: report.ok, id, folder, psd: report.ok ? path.join(folder, report.psd) : null,
    sha256: report.psdSha256 || null, preview: report.ok ? path.join(folder, 'expression-preview.html') : null,
    report: path.join(folder, 'manifest.json'), error: report.error || null };
}
