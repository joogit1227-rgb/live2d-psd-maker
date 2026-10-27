import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readPsd } from 'ag-psd';
import { writePngRgba } from './psd.mjs';
import { PROJECT_ROOT, STATE_ROOT, assertJobId, readJson, sha256File, writeJson } from './utils.mjs';
import { psdIccInfo, verifyPsdRoundtrip } from './psdRoundtrip.mjs';

export const ALIGNMENTS_ROOT = path.join(STATE_ROOT, 'alignments');
export const PARTS = ['open', 'smile', 'angry', 'chin'];
const SOURCE_NAMES = {
  open: 'mouse_open_2.psd', smile: 'mouse-smile.psd',
  angry: 'ぷんすか口.psd', chin: 'スマイルあごパーツ.psd',
};

function sessionRoot(id, root) {
  assertJobId(id);
  return path.join(root, id);
}

function bbox(image) {
  let left = image.width, top = image.height, right = 0, bottom = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!image.data[(y * image.width + x) * 4 + 3]) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
  }
  if (!right || !bottom) throw new Error('透明な素材は位置合わせできません。');
  return [left, top, right, bottom];
}

function loadPsd(file) {
  const psd = readPsd(fs.readFileSync(file), {
    useImageData: true, skipCompositeImageData: true, skipThumbnail: true,
  });
  if (psd.bitsPerChannel !== 8 || psd.colorMode !== 3) {
    throw new Error(`${path.basename(file)}: RGB・8bitのPSDを使用してください。`);
  }
  return psd;
}

function checkLayer(layer) {
  if (!layer.imageData || layer.children || layer.mask || layer.vectorMask || layer.effects || layer.clipping
      || (layer.opacity !== undefined && layer.opacity !== 1)
      || (layer.blendMode && layer.blendMode !== 'normal')) {
    throw new Error(`${layer.name}: マスク・効果・不透明度などを含むレイヤーには未対応です。原本は変更していません。`);
  }
}

function extractLayer(folder, role, file, psd, layer) {
  checkLayer(layer);
  const asset = `assets/${role}.png`;
  writePngRgba(path.join(folder, asset), layer.imageData);
  const icc = psdIccInfo(fs.readFileSync(file));
  const content = bbox(layer.imageData);
  const left = layer.left || 0, top = layer.top || 0;
  return {
    sourceFile: path.basename(file), sourceSha256: sha256File(file),
    original: `originals/${role}.psd`, sourceCanvas: [psd.width, psd.height],
    layer: layer.name, sourceRect: [left, top, left + layer.imageData.width, top + layer.imageData.height],
    contentRect: content.map((v, i) => v + (i % 2 ? top : left)),
    asset, assetSha256: sha256File(path.join(folder, asset)),
    icc,
    colorProfile: icc.present ? 'embedded-unconverted' : 'unspecified-unconverted',
  };
}

export function resolveTransform(part) {
  const { initialTransform: initial, adjustment } = part;
  const scale = initial.scale * adjustment.scale;
  const angle = (initial.rotation + adjustment.rotation) * Math.PI / 180;
  const a = scale * Math.cos(angle), b = scale * Math.sin(angle);
  const x = initial.x + adjustment.dx, y = initial.y + adjustment.dy;
  const [left, top, right, bottom] = part.contentRect;
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  return { x, y, scale, rotation: initial.rotation + adjustment.rotation,
    matrix: [a, b, -b, a, x - a * cx + b * cy, y - b * cx - a * cy].map((value) => value === 0 ? 0 : value) };
}

export function renderAlignment(folder, config, output, prepare = false) {
  const configFile = path.join(output, 'alignment.json');
  writeJson(configFile, config);
  const python = process.env.LIVE2D4PSD_ALIGNMENT_PYTHON || path.join(STATE_ROOT, 'see-venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'scripts', 'align_expressions.py'),
    '--session', folder, '--config', configFile, '--output', output, ...(prepare ? ['--prepare'] : [])],
  { encoding: 'utf8', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' }, maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`位置合わせ画像の保存に失敗しました。直前の保存値と原本は保持されています。\n${result.error?.message || result.stderr}`);
  }
}

function verifySources(folder, config) {
  const entries = [config.body, ...Object.values(config.parts)];
  for (const entry of entries) {
    if (sha256File(path.join(folder, entry.original)) !== entry.sourceSha256) {
      throw new Error('保管したPSDのハッシュが一致しません。処理を中止しました。');
    }
  }
  for (const entry of [...Object.values(config.parts), ...config.body.layers]) {
    if (sha256File(path.join(folder, entry.asset)) !== entry.assetSha256) {
      throw new Error('保管したPNGのハッシュが一致しません。処理を中止しました。');
    }
  }
  for (const [file, hash] of Object.entries(config.referenceHashes || {})) {
    if (sha256File(path.join(folder, file)) !== hash) throw new Error('基準画像のハッシュが一致しません。');
  }
}

function validateBody(folder, config) {
  if (!config.bodyValidation) {
    const result = verifyPsdRoundtrip(path.join(folder, config.body.original), {
      expectedLayers: config.body.layers.length, root: path.join(folder, 'validation'),
    });
    if (!result.ok) throw new Error(`全身PSDの無加工再出力検証に失敗しました。位置合わせを中止しました。\n${result.error}\n${result.report}`);
    const report = readJson(result.report);
    config.bodyValidation = { ok: true, sourceSha256: result.sourceSha256,
      report: `validation/${result.id}/report.json`, reportSha256: sha256File(result.report) };
    config.duplicateAudit = report.independent.duplicatePairs;
  }
  const file = path.join(folder, config.bodyValidation.report);
  if (sha256File(file) !== config.bodyValidation.reportSha256) throw new Error('全身PSDの検証記録が変更されています。位置合わせを中止しました。');
  const report = readJson(file);
  if (!report.ok || report.sourceSha256 !== config.body.sourceSha256 || report.expectedLayers !== config.body.layers.length) {
    throw new Error('全身PSDの検証結果が現在の素材と一致しません。位置合わせを中止しました。');
  }
  for (const entry of [config.body, ...Object.values(config.parts || {})]) {
    entry.icc = psdIccInfo(fs.readFileSync(path.join(folder, entry.original)));
    entry.colorProfile = entry.icc.present ? 'embedded-unconverted' : 'unspecified-unconverted';
  }
  config.policies = { originalLayers: 'preserve-all-without-repair', expressionTransforms: 'uniform-scale-rotation-translation-derived-png-only',
    chinPurpose: 'unconfirmed', chinAutomaticIntegration: false, psdIntegration: 'phase-3-only',
    eyeEyebrowAssets: 'deferred', otherExpressionPsds: 'excluded', colorConversion: false };
}

export function loadAlignment(id, { root = ALIGNMENTS_ROOT } = {}) {
  const config = readJson(path.join(sessionRoot(id, root), 'alignment.json'));
  if (config.id !== id || config.schemaVersion !== 1) throw new Error('位置合わせ設定の形式が不正です。');
  return config;
}

export function validatedAlignment(id, { root = ALIGNMENTS_ROOT } = {}) {
  const config = loadAlignment(id, { root });
  const folder = sessionRoot(id, root);
  if (!config.bodyValidation?.ok) throw new Error('先に位置合わせを保存し、全身PSDの無加工再出力検証を完了してください。');
  verifySources(folder, config);
  validateBody(folder, config);
  for (const part of Object.values(config.parts)) {
    const resolved = resolveTransform(part);
    if (JSON.stringify(resolved) !== JSON.stringify(part.resolved) || !resolved.matrix.every(Number.isFinite)) {
      throw new Error('保存した調整値と変換行列が一致しません。位置合わせを再保存してください。');
    }
  }
  return config;
}

export function listAlignments({ root = ALIGNMENTS_ROOT } = {}) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((id) => /^[a-z0-9][a-z0-9._-]{0,79}$/.test(id))
    .flatMap((id) => {
      try { const config = loadAlignment(id, { root });
        return [{ id, bodyFile: config.body.sourceFile, revision: config.revision, updatedAt: config.updatedAt }];
      } catch { return []; }
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function createAlignment({ sourceDir = path.join(PROJECT_ROOT, 'PSD'), root = ALIGNMENTS_ROOT } = {}) {
  const files = fs.readdirSync(sourceDir).filter((name) => name.toLowerCase().endsWith('.psd'));
  for (const name of Object.values(SOURCE_NAMES)) {
    if (!files.includes(name)) throw new Error(`PSDフォルダに ${name} がありません。`);
  }
  const bodies = files.filter((name) => !Object.values(SOURCE_NAMES).includes(name)).flatMap((name) => {
    const psd = loadPsd(path.join(sourceDir, name));
    const names = psd.children?.map((layer) => layer.name) || [];
    return names.includes('Face') && names.includes('Mouth') ? [{ name, psd }] : [];
  });
  if (bodies.length !== 1) throw new Error('FaceとMouthを含む全身PSDを1つに絞ってください。');
  let { name, psd } = bodies[0];
  for (const required of ['Face', 'Mouth']) {
    if (psd.children.filter((layer) => layer.name === required && !layer.hidden).length !== 1) {
      throw new Error(`${required} は表示状態の単一レイヤーである必要があります。`);
    }
  }
  const id = `expressions-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const folder = sessionRoot(id, root);
  fs.mkdirSync(path.join(folder, 'originals'), { recursive: true });
  fs.mkdirSync(path.join(folder, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(sourceDir, name), path.join(folder, 'originals/body.psd'), fs.constants.COPYFILE_EXCL);
  // Validate the copied PSD before any expression pixels are extracted or transformed.
  const verification = verifyPsdRoundtrip(path.join(folder, 'originals/body.psd'), {
    expectedLayers: psd.children.length, root: path.join(folder, 'validation'),
  });
  if (!verification.ok) throw new Error(`全身PSDの無加工再出力検証に失敗しました。位置合わせを中止しました。\n${verification.error}\n${verification.report}`);
  const validationReport = readJson(verification.report);
  psd = loadPsd(path.join(folder, 'originals/body.psd'));
  const body = { sourceFile: name, sourceSha256: sha256File(path.join(sourceDir, name)),
    original: 'originals/body.psd', canvas: [psd.width, psd.height], icc: psdIccInfo(fs.readFileSync(path.join(folder, 'originals/body.psd'))), layers: [] };
  for (const [index, layer] of psd.children.entries()) {
    checkLayer(layer);
    const entry = extractLayer(folder, `body-${index}`, path.join(sourceDir, name), psd, layer);
    body.layers.push({ ...entry, original: 'originals/body.psd', hidden: Boolean(layer.hidden) });
  }
  body.faceRect = body.layers.find((layer) => layer.layer === 'Face').contentRect;
  body.mouthRect = body.layers.find((layer) => layer.layer === 'Mouth').contentRect;
  const [left, top, right, bottom] = body.mouthRect;
  const parts = {};
  for (const role of PARTS) {
    const file = path.join(sourceDir, SOURCE_NAMES[role]);
    fs.copyFileSync(file, path.join(folder, `originals/${role}.psd`), fs.constants.COPYFILE_EXCL);
    const expression = loadPsd(path.join(folder, `originals/${role}.psd`));
    const layers = expression.children?.filter((layer) => !layer.hidden) || [];
    if (layers.length !== 1) throw new Error(`${SOURCE_NAMES[role]}: 表示レイヤーは1つにしてください。`);
    const entry = extractLayer(folder, role, file, expression, layers[0]);
    const width = entry.contentRect[2] - entry.contentRect[0];
    const height = entry.contentRect[3] - entry.contentRect[1];
    const scale = role === 'chin' ? 1 : (right - left) / width;
    parts[role] = { ...entry,
      initialTransform: { x: (left + right) / 2, y: role === 'chin' ? bottom + height / 2 + 4 : top + height * scale / 2,
        scale, rotation: 0 },
      adjustment: { dx: 0, dy: 0, scale: 1, rotation: 0 },
    };
    parts[role].resolved = resolveTransform(parts[role]);
  }
  const now = new Date().toISOString();
  const config = { schemaVersion: 1, id, revision: 0, createdAt: now, updatedAt: now,
    status: 'draft', initialPlacement: 'normal-mouth-width-and-top-edge-heuristic',
    coordinateSystem: 'source-document-pixels-to-body-document-pixels; clockwise-degrees; uniform-scale',
    colorHandling: 'raw-channel-values; no-profile-conversion',
    bodyValidation: { ok: true, sourceSha256: verification.sourceSha256,
      report: `validation/${verification.id}/report.json`, reportSha256: sha256File(verification.report) },
    duplicateAudit: validationReport.independent.duplicatePairs,
    deferredSources: files.filter((file) => file !== name && !Object.values(SOURCE_NAMES).includes(file)),
    previewMouth: 'open', chinEnabled: false, body, parts };
  validateBody(folder, config);
  const revisionDir = 'revisions/000000';
  config.revisionDir = revisionDir;
  renderAlignment(folder, config, path.join(folder, revisionDir), true);
  config.referenceHashes = Object.fromEntries(['reference.png', 'under-mouth.png', 'over-mouth.png', 'normal-mouth.png']
    .map((file) => [file, sha256File(path.join(folder, file))]));
  verifySources(folder, config);
  writeJson(path.join(folder, revisionDir, 'alignment.json'), config);
  writeJson(path.join(folder, 'alignment.json'), config);
  return config;
}

function validatePatch(current, patch) {
  if (!patch || patch.expectedRevision !== current.revision) throw new Error('他の画面で更新されています。保存値を再読込してください。');
  if (!patch.adjustments || Object.keys(patch.adjustments).some((role) => !PARTS.includes(role))) {
    throw new Error('調整対象が不正です。');
  }
  for (const [role, adjustment] of Object.entries(patch.adjustments)) {
    const bounds = { dx: [-current.body.canvas[0] * 2, current.body.canvas[0] * 2],
      dy: [-current.body.canvas[1] * 2, current.body.canvas[1] * 2], scale: [0.05, 20], rotation: [-180, 180] };
    if (Object.keys(adjustment).length !== 4 || Object.keys(adjustment).some((key) => !Object.hasOwn(bounds, key))) {
      throw new Error('移動・倍率・回転の4項目を指定してください。');
    }
    for (const [key, [min, max]] of Object.entries(bounds)) {
      const value = adjustment[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${role}.${key} の値が範囲外です。`);
      }
    }
    current.parts[role].adjustment = { ...adjustment };
    current.parts[role].resolved = resolveTransform(current.parts[role]);
  }
  if (!['normal', 'open', 'smile', 'angry'].includes(patch.previewMouth) || typeof patch.chinEnabled !== 'boolean') {
    throw new Error('比較表示の設定が不正です。');
  }
  current.previewMouth = patch.previewMouth;
  current.chinEnabled = patch.chinEnabled;
}

export function saveAlignment(id, patch, { root = ALIGNMENTS_ROOT } = {}) {
  const folder = sessionRoot(id, root);
  const lock = path.join(folder, '.save-lock');
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
  } catch { throw new Error('別の保存処理が実行中です。完了後に再試行してください。'); }
  try {
    const config = loadAlignment(id, { root });
    validatePatch(config, patch);
    verifySources(folder, config);
    validateBody(folder, config);
    config.revision += 1;
    config.updatedAt = new Date().toISOString();
    config.revisionDir = `revisions/${String(config.revision).padStart(6, '0')}-${crypto.randomBytes(3).toString('hex')}`;
    renderAlignment(folder, config, path.join(folder, config.revisionDir));
    verifySources(folder, config);
    writeJson(path.join(folder, 'alignment.json'), config);
    return config;
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

export function alignmentImage(id, file, { root = ALIGNMENTS_ROOT } = {}) {
  const config = loadAlignment(id, { root });
  const allowed = ['reference.png', 'under-mouth.png', 'over-mouth.png', 'normal-mouth.png',
    ...Object.values(config.parts).map((part) => part.asset),
    `${config.revisionDir}/contact-sheet.jpg`,
    ...PARTS.map((part) => `${config.revisionDir}/aligned/${part}.png`),
    ...['normal', 'open', 'smile', 'angry'].map((part) => `${config.revisionDir}/preview/${part}.png`)];
  if (!allowed.includes(file)) throw new Error('画像が見つかりません。');
  return path.join(sessionRoot(id, root), file);
}

export function alignmentCommand(positional, options) {
  const [action, id] = positional;
  if (action === 'init') return createAlignment({ sourceDir: path.resolve(options['source-dir'] || path.join(PROJECT_ROOT, 'PSD')) });
  if (action === 'show' && id) return loadAlignment(id);
  if (action === 'set' && id && PARTS.includes(options.part)) {
    const current = loadAlignment(id);
    const adjustment = { ...current.parts[options.part].adjustment };
    for (const key of ['dx', 'dy', 'scale', 'rotation']) {
      if (options[key] !== undefined) adjustment[key] = Number(options[key]);
    }
    if (options['chin-enabled'] !== undefined && !['true', 'false'].includes(options['chin-enabled'])) throw new Error('--chin-enabled は true/false を指定してください。');
    return saveAlignment(id, { expectedRevision: current.revision, adjustments: { [options.part]: adjustment },
      previewMouth: options['preview-mouth'] || current.previewMouth,
      chinEnabled: options['chin-enabled'] === undefined ? current.chinEnabled : options['chin-enabled'] === 'true' });
  }
  throw new Error('Usage: align-expressions init [--source-dir PSD] | show SESSION | set SESSION --part open|smile|angry|chin [--dx 0 --dy 0 --scale 1 --rotation 0]');
}
