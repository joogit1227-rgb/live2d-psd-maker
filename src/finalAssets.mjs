import fs from 'node:fs';
import path from 'node:path';
import { readPsd } from 'ag-psd';
import { writePngRgba } from './psd.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, relativeProjectPath, sha256File, writeJson } from './utils.mjs';

// assets/final は「完成品」、.still2rig-psd は「作業用」。
// このモジュールは作業用ディレクトリから完成品を「コピーするだけ」で、
// 元ファイルの移動・削除・書き換えは行わない（再現性と安全のため）。
export const FINAL_ROOT = path.join(PROJECT_ROOT, 'assets', 'final');
export const FINAL_PSD_NAME = 'character-final.psd';
export const MOUTH_OPEN_LAYER = 'Mouth_Open';
// 公開する口パーツの表示順。画面やマニフェストでこの順に並べる。
export const MOUTH_PART_NAMES = ['Mouth_Normal', 'Mouth_HalfOpen', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Punsuka'];

// レイヤー画像を丸ごと読む（Mouth_Open の抽出用）／名前だけ読む（レイヤー数の確認用）。
const READ_IMAGES = { useImageData: true, skipCompositeImageData: true, skipThumbnail: true };
const READ_NAMES = { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true };

function listDirectories(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function newest(entries) {
  return entries.sort((left, right) => right.modified - left.modified)[0] || null;
}

function layerSummary(file) {
  // 画像を復元せずにレイヤー数だけ読む（19MB超のPSDでもメモリを使わない）。
  return readPsd(fs.readFileSync(file), READ_NAMES).children.length;
}

function sourceEntry(file, note, evidence = {}) {
  if (!file) throw new Error('公開する素材の場所が分かりませんでした。');
  if (!fs.existsSync(file)) throw new Error(`公開する素材が見つかりません: ${relativeProjectPath(file)}`);
  const resolved = path.resolve(file);
  return { file: resolved, sha256: sha256File(resolved), note, evidence };
}

// 口線補修（repair-mouth-lines）の検証済み実行だけを完成PSDの採用候補にする。
// 「最新のファイル」ではなく「検証に通った実行」を基準にするのが重要。
function findRepairRuns(alignmentsRoot) {
  const runs = [];
  for (const session of listDirectories(alignmentsRoot)) {
    const repairsRoot = path.join(alignmentsRoot, session, 'mouth-line-repairs');
    for (const run of listDirectories(repairsRoot)) {
      const folder = path.join(repairsRoot, run);
      const manifestFile = path.join(folder, 'manifest.json');
      if (!fs.existsSync(manifestFile)) continue;
      const manifest = readJson(manifestFile);
      if (manifest.ok !== true || manifest.layerCount !== 45 || !manifest.psd) continue;
      const psdFile = path.join(folder, manifest.psd);
      if (!fs.existsSync(psdFile)) continue;
      // 記録されたハッシュと一致しないファイルは採用しない（破損・差し替えの検出）。
      if (manifest.psdSha256 && sha256File(psdFile) !== manifest.psdSha256) continue;
      runs.push({ session, run, folder, manifest, psdFile, modified: fs.statSync(psdFile).mtimeMs });
    }
  }
  return runs;
}

// 半開き口は selection.json が「どれを採用したか」の唯一の記録。
// 記録が無いものは採用しない（自動採用フラグが false でも、人の選択は尊重する）。
function findHalfOpenSelections(halfOpenRoot) {
  const items = [];
  for (const session of listDirectories(halfOpenRoot)) {
    const folder = path.join(halfOpenRoot, session);
    const selectionFile = path.join(folder, 'selection.json');
    if (!fs.existsSync(selectionFile)) continue;
    const selection = readJson(selectionFile);
    const relative = selection.alignedAsset || selection.asset;
    if (!relative) continue;
    const file = path.join(folder, relative);
    if (!fs.existsSync(file)) continue;
    items.push({
      session,
      folder,
      selection,
      file,
      rawFile: selection.asset ? path.join(folder, selection.asset) : null,
      modified: fs.statSync(file).mtimeMs,
    });
  }
  return items;
}

function findPunsuka(alignmentsRoot, session, revisionId) {
  if (session && revisionId) {
    const exact = path.join(alignmentsRoot, session, 'mouth-adjustments', revisionId, 'aligned', 'Mouth_Punsuka.png');
    if (fs.existsSync(exact)) return exact;
  }
  // 由来情報が欠けている古い実行のために、最新の口調整からも探す。
  const found = [];
  for (const otherSession of listDirectories(alignmentsRoot)) {
    const adjustmentsRoot = path.join(alignmentsRoot, otherSession, 'mouth-adjustments');
    for (const revision of listDirectories(adjustmentsRoot)) {
      const file = path.join(adjustmentsRoot, revision, 'aligned', 'Mouth_Punsuka.png');
      if (fs.existsSync(file)) found.push({ file, modified: fs.statSync(file).mtimeMs });
    }
  }
  const latest = newest(found);
  return latest ? latest.file : null;
}

// 完成品として公開する素材（コピー元）を決める。
// 明示指定（--psd / --half-open / --mouth-dir）が無ければ、検証済みの実行と
// selection.json から自動で決める。採用根拠はそのままマニフェストへ残す。
export function resolveFinalSources({ stateRoot = STATE_ROOT, psdFile, halfOpenFile, mouthDir } = {}) {
  const alignmentsRoot = path.join(stateRoot, 'alignments');
  const warnings = [];
  let psd;
  let repairedDir = null;
  let baseEvidence = { command: 'publish-final' };

  if (psdFile) {
    psd = sourceEntry(psdFile, '指定された完成PSD', baseEvidence);
    repairedDir = path.join(path.dirname(psd.file), 'repaired');
  } else {
    const chosen = newest(findRepairRuns(alignmentsRoot));
    if (!chosen) throw new Error('口の線を補修した完成PSDが見つかりません。先に repair-mouth-lines を実行してください。');
    psd = {
      file: chosen.psdFile,
      sha256: chosen.manifest.psdSha256 || sha256File(chosen.psdFile),
      note: '口線補修済みの完成45層PSD',
      evidence: {
        command: 'repair-mouth-lines',
        session: chosen.session,
        run: chosen.run,
        layerCount: chosen.manifest.layerCount,
      },
    };
    repairedDir = path.join(chosen.folder, 'repaired');
    baseEvidence = { command: 'repair-mouth-lines', session: chosen.session, run: chosen.run };
    if (chosen.manifest.sourceRevisionId) baseEvidence.revision = chosen.manifest.sourceRevisionId;
  }

  const mouth = {};
  if (mouthDir) {
    const folder = path.resolve(mouthDir);
    for (const part of ['Mouth_Normal', 'Mouth_Smile', 'Mouth_Punsuka']) {
      mouth[part] = sourceEntry(path.join(folder, `${part}.png`), '指定された口パーツ', baseEvidence);
    }
    const open = path.join(folder, 'Mouth_Open.png');
    if (fs.existsSync(open)) mouth.Mouth_Open = sourceEntry(open, '指定された口パーツ', baseEvidence);
  } else {
    mouth.Mouth_Normal = sourceEntry(path.join(repairedDir, 'Mouth_Normal.png'), '口線補修済み', baseEvidence);
    mouth.Mouth_Smile = sourceEntry(path.join(repairedDir, 'Mouth_Smile.png'), '口線補修済み', baseEvidence);
    const punsuka = findPunsuka(alignmentsRoot, baseEvidence.session, baseEvidence.revision);
    if (!punsuka) throw new Error('ぷんすか口（Mouth_Punsuka.png）が見つかりません。--mouth-dir で指定してください。');
    mouth.Mouth_Punsuka = sourceEntry(punsuka, '見本に合わせて配置（口調整）', {
      command: 'revise-mouths',
      session: baseEvidence.session || null,
      revision: baseEvidence.revision || null,
    });
  }

  // 開き口は単体ファイルが無いので、完成PSDの Mouth_Open レイヤーから抽出する。
  if (!mouth.Mouth_Open) {
    mouth.Mouth_Open = {
      file: psd.file,
      sha256: psd.sha256,
      layer: MOUTH_OPEN_LAYER,
      note: '完成PSDの Mouth_Open レイヤーから抽出',
      evidence: { ...psd.evidence, layer: MOUTH_OPEN_LAYER },
    };
  }

  let halfOpen = null;
  if (halfOpenFile) {
    halfOpen = { file: path.resolve(halfOpenFile), session: null, selection: null };
  } else {
    halfOpen = newest(findHalfOpenSelections(path.join(stateRoot, 'mouth-half-open')));
  }
  if (!halfOpen) throw new Error('半開き口の採用版が見つかりません。--half-open で指定してください。');
  const halfOpenEntry = sourceEntry(halfOpen.file, '半開き口（selection.json で採用）', {
    command: 'half-open',
    session: halfOpen.session,
  });
  if (halfOpen.rawFile && fs.existsSync(halfOpen.rawFile)) halfOpenEntry.rawSource = relativeProjectPath(halfOpen.rawFile);
  if (halfOpen.selection) {
    halfOpenEntry.selection = {
      selectedReviewDirectory: halfOpen.selection.selectedReviewDirectory || null,
      asset: halfOpen.selection.asset || null,
      alignedAsset: halfOpen.selection.alignedAsset || null,
      automaticallyAdopted: halfOpen.selection.automaticallyAdopted === true,
    };
  }
  mouth.Mouth_HalfOpen = halfOpenEntry;

  const ordered = {};
  for (const part of MOUTH_PART_NAMES) {
    if (!mouth[part]) throw new Error(`口パーツ ${part} が見つかりません。`);
    ordered[part] = mouth[part];
  }
  return { psd, mouth: ordered, warnings };
}

function extractLayerImage(psdFile, layerName) {
  const psd = readPsd(fs.readFileSync(psdFile), READ_IMAGES);
  const matches = psd.children.filter((layer) => layer.name === layerName);
  if (matches.length !== 1) throw new Error(`PSD内に ${layerName} レイヤーが1つだけ必要です（見つかった数: ${matches.length}）。`);
  if (!matches[0].imageData) throw new Error(`${layerName} レイヤーの画像を読み出せませんでした。`);
  return matches[0].imageData;
}

// 完成品を assets/final へコピーし、manifest.json を書き出す。
// コピー後にハッシュを照合するので、途中で壊れたコピーを完成品として残さない。
export function publishFinalAssets({ destRoot = FINAL_ROOT, sources, stateRoot = STATE_ROOT } = {}) {
  const resolvedDest = path.resolve(destRoot);
  // マニフェストに絶対パスを残さないため、プロジェクト内のフォルダだけを受け付ける。
  if (path.relative(PROJECT_ROOT, resolvedDest).startsWith('..')) {
    throw new Error('公開先はプロジェクト内のフォルダを指定してください。');
  }
  const { psd, mouth, warnings = [] } = sources || resolveFinalSources({ stateRoot });

  const mouthDir = path.join(resolvedDest, 'mouth');
  const psdDir = path.join(resolvedDest, 'psd');
  fs.mkdirSync(mouthDir, { recursive: true });
  fs.mkdirSync(psdDir, { recursive: true });

  const published = [];
  for (const part of MOUTH_PART_NAMES) {
    const entry = mouth[part];
    const destination = path.join(mouthDir, `${part}.png`);
    if (entry.layer) {
      // PSD のレイヤー画像を PNG として書き出す（元PSDは変更しない）。
      writePngRgba(destination, extractLayerImage(entry.file, entry.layer));
    } else {
      fs.copyFileSync(entry.file, destination);
      if (sha256File(destination) !== entry.sha256) throw new Error(`${part}.png のコピー内容が一致しません。`);
    }
    published.push({
      part,
      file: relativeProjectPath(destination),
      source: relativeProjectPath(entry.file),
      ...(entry.layer ? { sourceLayer: entry.layer } : {}),
      sourceSha256: entry.sha256,
      // 抽出したPNGは同じ入力・同じ実装なら同じハッシュになる（再現性の記録）。
      ...(entry.layer ? { outputSha256: sha256File(destination) } : {}),
      ...(entry.rawSource ? { rawSource: entry.rawSource } : {}),
      note: entry.note,
      evidence: entry.evidence,
      ...(entry.selection ? { selection: entry.selection } : {}),
    });
  }

  const psdDestination = path.join(psdDir, FINAL_PSD_NAME);
  fs.copyFileSync(psd.file, psdDestination);
  if (sha256File(psdDestination) !== psd.sha256) throw new Error('完成PSDのコピー内容が一致しません。');
  const layerCount = layerSummary(psdDestination);
  if (layerCount !== 45) warnings.push(`完成PSDのレイヤー数が45ではありません（${layerCount}）。`);

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    note: 'assets/final は完成品、.still2rig-psd は作業用です。この公開処理はコピーのみで、元ファイルは変更しません。',
    psd: {
      file: relativeProjectPath(psdDestination),
      source: relativeProjectPath(psd.file),
      sourceSha256: psd.sha256,
      layerCount,
      note: psd.note,
      adoptedFrom: psd.evidence,
    },
    mouth: published,
  };
  const manifestFile = path.join(resolvedDest, 'manifest.json');
  writeJson(manifestFile, manifest);

  return {
    ok: true,
    dir: relativeProjectPath(resolvedDest),
    psd: manifest.psd.file,
    mouth: published.map((entry) => entry.file),
    manifest: relativeProjectPath(manifestFile),
    warnings,
  };
}

// CLI からの入口。--to / --psd / --half-open / --mouth-dir を受ける。
export function publishFinal(options = {}) {
  const destRoot = options.to ? path.resolve(PROJECT_ROOT, options.to) : FINAL_ROOT;
  const sources = resolveFinalSources({
    psdFile: options.psd ? path.resolve(PROJECT_ROOT, options.psd) : undefined,
    halfOpenFile: options['half-open'] ? path.resolve(PROJECT_ROOT, options['half-open']) : undefined,
    mouthDir: options['mouth-dir'] ? path.resolve(PROJECT_ROOT, options['mouth-dir']) : undefined,
  });
  return publishFinalAssets({ destRoot, sources });
}
