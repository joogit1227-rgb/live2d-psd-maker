import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { writePsdBuffer } from 'ag-psd';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { MOUTH_PART_NAMES, publishFinalAssets, resolveFinalSources } from '../src/finalAssets.mjs';
import { PROJECT_ROOT, STATE_ROOT, readJson, relativeProjectPath, sha256File, writeJson } from '../src/utils.mjs';

function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set(color, index);
  return { width, height, data };
}

// 検証済みの口線補修実行を1つ作る（45レイヤー・repaired口・口調整のぷんすか口）。
function addRepairRun(root, { session, run, revision, mouthOpen = [12, 34, 56, 255], normal = [200, 10, 10, 255], smile = [10, 200, 10, 255] }) {
  const alignments = path.join(root, 'alignments');
  const folder = path.join(alignments, session, 'mouth-line-repairs', run);
  fs.mkdirSync(path.join(folder, 'repaired'), { recursive: true });
  const layers = [];
  for (let index = 0; index < 44; index += 1) {
    layers.push({ name: `Layer_${index}`, left: 0, top: 0, imageData: pixels(2, 2, [0, 0, 0, 0]) });
  }
  layers.push({ name: 'Mouth_Open', left: 0, top: 0, imageData: pixels(4, 4, mouthOpen) });
  const psdFile = path.join(folder, `character-${run}.psd`);
  fs.writeFileSync(psdFile, writePsdBuffer(
    { width: 4, height: 4, children: layers, imageData: pixels(4, 4, [0, 0, 0, 0]) },
    { generateThumbnail: false, trimImageData: false },
  ));
  writeJson(path.join(folder, 'manifest.json'), {
    schemaVersion: 1,
    id: run,
    sessionId: session,
    sourceRevisionId: revision,
    ok: true,
    layerCount: 45,
    psd: path.basename(psdFile),
    psdSha256: sha256File(psdFile),
  });
  writePngRgba(path.join(folder, 'repaired', 'Mouth_Normal.png'), pixels(6, 6, normal));
  writePngRgba(path.join(folder, 'repaired', 'Mouth_Smile.png'), pixels(6, 6, smile));
  const punsukaFile = path.join(alignments, session, 'mouth-adjustments', revision, 'aligned', 'Mouth_Punsuka.png');
  writePngRgba(punsukaFile, pixels(6, 6, [10, 10, 200, 255]));
  return { folder, psdFile, punsukaFile };
}

function addHalfOpen(root, { session, aligned = [91, 92, 93, 255] }) {
  const folder = path.join(root, 'mouth-half-open', session);
  fs.mkdirSync(path.join(folder, 'final-v2'), { recursive: true });
  const raw = path.join(folder, 'final-v2', 'Mouth_HalfOpen.png');
  const alignedFile = path.join(folder, 'final-v2', 'Mouth_HalfOpen-aligned.png');
  writePngRgba(raw, pixels(3, 2, [90, 90, 90, 255]));
  writePngRgba(alignedFile, pixels(5, 5, aligned));
  writeJson(path.join(folder, 'selection.json'), {
    selectedReviewDirectory: 'final-v2',
    asset: 'final-v2/Mouth_HalfOpen.png',
    alignedAsset: 'final-v2/Mouth_HalfOpen-aligned.png',
    automaticallyAdopted: false,
  });
  return { folder, raw, alignedFile };
}

// `part add`（服の層を足す）の出力を作る。report.json の source が「元になったPSD」。
function addClothingRun(root, { folder = 'step1-sleeve', name = 'OverShirtSleeveL', source, layerCount = 46 }) {
  const dir = path.join(root, 'clothing', folder);
  fs.mkdirSync(dir, { recursive: true });
  const layers = [];
  for (let index = 0; index < layerCount - 1; index += 1) {
    layers.push({ name: `Layer_${index}`, left: 0, top: 0, imageData: pixels(2, 2, [0, 0, 0, 0]) });
  }
  layers.push({ name: 'Mouth_Open', left: 0, top: 0, imageData: pixels(4, 4, [12, 34, 56, 255]) });
  const psdFile = path.join(dir, `character-${name.toLowerCase()}.psd`);
  fs.writeFileSync(psdFile, writePsdBuffer(
    { width: 4, height: 4, children: layers, imageData: pixels(4, 4, [0, 0, 0, 0]) },
    { generateThumbnail: false, trimImageData: false },
  ));
  writeJson(path.join(dir, 'report.json'), {
    ok: true,
    name,
    after: 'Topwear',
    source: relativeProjectPath(source),
    psd: relativeProjectPath(psdFile),
    layerCount,
    checks: { layerCountExact: true, originalLayersExact: true, addedOnce: true },
    structuralQa: { structuralPass: true, checks: {} },
    overlapsFacePixels: 0,
  });
  return { folder: dir, psdFile };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(STATE_ROOT, 'test-final-assets-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(STATE_ROOT));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const repair = addRepairRun(root, { session: 'session-fixture', run: 'run-fixture', revision: 'revision-fixture' });
  const halfOpen = addHalfOpen(root, { session: 'half-fixture' });
  return { root, repair, halfOpen, destRoot: path.join(root, 'assets', 'final') };
}

test('publishes the adopted PSD and five mouth parts without changing the working files', (t) => {
  const data = fixture(t);
  const before = { psd: sha256File(data.repair.psdFile), halfOpen: sha256File(data.halfOpen.alignedFile) };
  const dest = relativeProjectPath(data.destRoot);
  const result = publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot });

  assert.equal(result.ok, true);
  assert.equal(result.psd, `${dest}/psd/character-final.psd`);
  assert.deepEqual(result.mouth, MOUTH_PART_NAMES.map((part) => `${dest}/mouth/${part}.png`));
  assert.equal(result.manifest, `${dest}/manifest.json`);

  // 作業用ファイルは一切変更されない（コピーのみ）。
  assert.equal(sha256File(data.repair.psdFile), before.psd);
  assert.equal(sha256File(data.halfOpen.alignedFile), before.halfOpen);
  assert.equal(sha256File(path.join(data.destRoot, 'psd', 'character-final.psd')), before.psd);
  assert.equal(sha256File(path.join(data.destRoot, 'mouth', 'Mouth_HalfOpen.png')), before.halfOpen);

  const manifest = readJson(path.join(data.destRoot, 'manifest.json'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.psd.layerCount, 45);
  assert.equal(manifest.psd.sourceSha256, before.psd);
  assert.deepEqual(manifest.psd.adoptedFrom, {
    command: 'repair-mouth-lines',
    session: 'session-fixture',
    run: 'run-fixture',
    layerCount: 45,
  });
  assert.deepEqual(manifest.mouth.map((entry) => entry.part), MOUTH_PART_NAMES);

  const open = manifest.mouth.find((entry) => entry.part === 'Mouth_Open');
  assert.equal(open.sourceLayer, 'Mouth_Open');
  assert.equal(open.source, relativeProjectPath(data.repair.psdFile));
  const half = manifest.mouth.find((entry) => entry.part === 'Mouth_HalfOpen');
  assert.equal(half.selection.selectedReviewDirectory, 'final-v2');
  assert.equal(half.rawSource, relativeProjectPath(data.halfOpen.raw));

  // マニフェストにはローカル絶対パスを残さない。
  const text = fs.readFileSync(path.join(data.destRoot, 'manifest.json'), 'utf8');
  assert.equal(text.includes(PROJECT_ROOT), false);
  assert.equal(/[A-Za-z]:[\\/]/.test(text), false);

  // 開き口は完成PSDのレイヤーから抽出される。
  const extracted = readPngRgba(path.join(data.destRoot, 'mouth', 'Mouth_Open.png'));
  assert.equal(extracted.width, 4);
  assert.equal(extracted.height, 4);
  assert.deepEqual([...extracted.data.subarray(0, 4)], [12, 34, 56, 255]);
});

test('the newest verified repair run becomes the published PSD', (t) => {
  const data = fixture(t);
  const older = addRepairRun(data.root, { session: 'session-fixture', run: 'run-older', revision: 'revision-older' });
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(older.psdFile, past, past);
  publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot });
  const manifest = readJson(path.join(data.destRoot, 'manifest.json'));
  assert.equal(manifest.psd.adoptedFrom.run, 'run-fixture');
  assert.equal(sha256File(path.join(data.destRoot, 'psd', 'character-final.psd')), sha256File(data.repair.psdFile));
});

test('publishing stops before writing anything when an adopted mouth part is missing', (t) => {
  const data = fixture(t);
  fs.rmSync(path.join(data.repair.folder, 'repaired', 'Mouth_Smile.png'));
  assert.throws(() => publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot }), /Mouth_Smile/);
  assert.equal(fs.existsSync(data.destRoot), false);
});

test('the publishing destination must stay inside the project', () => {
  const outside = path.join(PROJECT_ROOT, '..', 'outside-final-assets');
  assert.throws(
    () => publishFinalAssets({ sources: { psd: {}, mouth: {} }, destRoot: outside }),
    /プロジェクト内/,
  );
});

test('mouth parts can be overridden with an explicit folder', (t) => {
  const data = fixture(t);
  const folder = path.join(data.root, 'override-mouth');
  fs.mkdirSync(folder);
  for (const part of ['Mouth_Normal', 'Mouth_Open', 'Mouth_Smile', 'Mouth_Punsuka']) {
    writePngRgba(path.join(folder, `${part}.png`), pixels(6, 6, [7, 7, 7, 255]));
  }
  const sources = resolveFinalSources({ stateRoot: data.root, mouthDir: folder });
  const result = publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot, sources });
  assert.equal(result.ok, true);
  assert.equal(
    sha256File(path.join(data.destRoot, 'mouth', 'Mouth_Open.png')),
    sha256File(path.join(folder, 'Mouth_Open.png')),
  );
  assert.equal(result.warnings.length, 0);
});
test('a verified clothing part becomes the published PSD instead of the 45-layer base', (t) => {
  const data = fixture(t);
  const clothing = addClothingRun(data.root, { source: data.repair.psdFile });
  const result = publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot });

  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 0);
  assert.equal(
    sha256File(path.join(data.destRoot, 'psd', 'character-final.psd')),
    sha256File(clothing.psdFile),
  );
  const manifest = readJson(path.join(data.destRoot, 'manifest.json'));
  assert.equal(manifest.psd.layerCount, 46);
  assert.equal(manifest.psd.adoptedFrom.command, 'part add');
  assert.equal(manifest.psd.adoptedFrom.part, 'OverShirtSleeveL');
  assert.deepEqual(manifest.psd.adoptedFrom.addedParts, ['OverShirtSleeveL']);
  assert.equal(manifest.psd.adoptedFrom.originalLayersExact, true);
  assert.equal(manifest.psd.adoptedFrom.structuralPass, true);
  assert.deepEqual(manifest.psd.adoptedFrom.base, {
    command: 'repair-mouth-lines',
    session: 'session-fixture',
    run: 'run-fixture',
    layerCount: 45,
  });
  // 口パーツは口線補修の出力のまま（服を足しても口の画素は変わらない）。
  const normal = manifest.mouth.find((entry) => entry.part === 'Mouth_Normal');
  assert.equal(normal.source, relativeProjectPath(path.join(data.repair.folder, 'repaired', 'Mouth_Normal.png')));
  const open = manifest.mouth.find((entry) => entry.part === 'Mouth_Open');
  assert.equal(open.source, relativeProjectPath(clothing.psdFile));
  assert.equal(open.sourceLayer, 'Mouth_Open');
});

test('clothing parts built on a different PSD are not adopted automatically', (t) => {
  const data = fixture(t);
  const stranger = path.join(data.root, 'elsewhere', 'character-other.psd');
  fs.mkdirSync(path.dirname(stranger), { recursive: true });
  fs.copyFileSync(data.repair.psdFile, stranger);
  addClothingRun(data.root, { source: stranger });

  publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot });
  const manifest = readJson(path.join(data.destRoot, 'manifest.json'));
  assert.equal(manifest.psd.layerCount, 45);
  assert.equal(manifest.psd.adoptedFrom.command, 'repair-mouth-lines');
});

test('an explicitly chosen clothing PSD borrows the newest mouth parts and says so', (t) => {
  const data = fixture(t);
  const clothing = addClothingRun(data.root, { source: data.repair.psdFile });
  const sources = resolveFinalSources({ stateRoot: data.root, psdFile: clothing.psdFile });
  const result = publishFinalAssets({ stateRoot: data.root, destRoot: data.destRoot, sources });

  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /口パーツ/);
  assert.equal(
    sha256File(path.join(data.destRoot, 'psd', 'character-final.psd')),
    sha256File(clothing.psdFile),
  );
  const manifest = readJson(path.join(data.destRoot, 'manifest.json'));
  assert.equal(manifest.psd.layerCount, 46);
  assert.equal(manifest.psd.adoptedFrom.command, 'publish-final');
  assert.equal(manifest.psd.adoptedFrom.part, 'OverShirtSleeveL');
  assert.equal(manifest.psd.adoptedFrom.report, relativeProjectPath(path.join(clothing.folder, 'report.json')));
});
