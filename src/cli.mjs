import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { buildPsd, resolvePoseContract, readPngRgba, splitImageLeftRight, writePngRgba } from './psd.mjs';
import { listJobs, loadJob, prepareJob, updateJob } from './job.mjs';
import { runQa } from './qa.mjs';
import { INFERENCE_BACKENDS, resolveInferenceBackend } from './inference.mjs';
import { localEnvironment, localEnvironmentCheck, runLocalInference } from './local.mjs';
import {
  PROJECT_ROOT,
  loadDefaults,
  loadLayerContract,
  parseOptions,
  readJson,
  relativeProjectPath,
  sha256File,
  writeJson,
} from './utils.mjs';

function usage() {
  return `Live2D4PSD 0.1.0

Usage:
  live2d4psd doctor [--json]
  live2d4psd prepare IMAGE [--name JOB]
  live2d4psd run JOB [--backend local] [--group-offload]
  live2d4psd finalize JOB [--from-psd FILE | --from-layers DIR] [--expressions DIR] [--layer-overrides DIR] [--jsonl]
  live2d4psd repair JOB [--from-psd FILE | --from-layers DIR] [--expressions DIR] [--layer-overrides DIR] [--jsonl]
  live2d4psd export JOB --to DIR [--psd-name NAME]
  live2d4psd publish-final [--to DIR] [--psd FILE] [--half-open PNG] [--mouth-dir DIR]
  live2d4psd split-lr JOB --layer NAME.png [--adopt|--reject]
  live2d4psd part ref FILE --out DIR [--layer Topwear]
  live2d4psd part add FILE --name NAME [--png FILE | --placeholder] [--after Topwear] [--scale N] [--offset X,Y] [--out DIR]
  live2d4psd arm-overlap JOB [--side R|L|both] [--completion-px 20] [--joint-preview raw|controlled]
  live2d4psd arm-overlap-psd FILE --pose-job JOB [--side R|L|both] [--completion-px 20] [--joint-preview raw|controlled]
  live2d4psd export-arm-psd JOB --from-run RUN [--source-sha256 HASH]
  live2d4psd rig-prepare FILE [--source-sha256 HASH]
  live2d4psd rig-status [--endpoint http://127.0.0.1:23871/mcp]
  live2d4psd rig-face prepare FILE --half-open PNG [--source-sha256 HASH]
  live2d4psd rig-face inspect|apply|verify RUN [--stage eyes|normal-mouth|emotion-mouth] [--token-stdin]
  live2d4psd rig-face export RUN --approve-normal-mouth [--provisional] [--token-stdin]
  live2d4psd rig-face verify RUN --stage prepared
  live2d4psd rig-face apply RUN --stage normal-mouth [--resume-from eyes]
  live2d4psd align-expressions init|show|set [SESSION] [--source-dir PSD] [--part open|smile|angry|chin]
  live2d4psd verify-psd FILE [--expected-layers 34]
  live2d4psd export-expressions SESSION [--revision NUMBER]
  live2d4psd restore-nose SESSION --from-export EXPORT --references-dir DIR --plan FILE
  live2d4psd expression-variants SESSION --from-nose RUN --references-dir DIR --plan FILE
  live2d4psd revise-mouths SESSION --from-set SET --references-dir DIR --plan FILE
  live2d4psd repair-mouth-lines SESSION --from-revision REVISION --assets-dir DIR [--publish]
  live2d4psd motion catalog FILE --out FILE
  live2d4psd motion build [--out DIR] [--parameters FILE] [--model3 FILE]
  live2d4psd motion validate FILE|DIR... [--parameters FILE]
  live2d4psd motion summary FILE|DIR... [--parameters FILE] [--samples 400]
  live2d4psd status [JOB] [--json]
  live2d4psd models status
  live2d4psd models download [--jsonl]
  live2d4psd self-test

Generated jobs stay under the ignored .still2rig-psd/jobs directory.`;
}

function commandResult(command, args) {
  // GUI アプリから子プロセスを起動するときにコンソールウィンドウが現れないようにする
  // （Windows: windowsHide）。python 等の子プロセス起動がブロックされるのを防ぐ。
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
  return {
    ok: result.status === 0,
    version: (result.stdout || result.stderr || '').trim().split('\n')[0] || null,
  };
}

const PYTHON_COMMAND = process.platform === 'win32' ? 'python' : 'python3';

const OPTIONAL_DOCTOR_CHECKS = new Set(['localSeeThrough']);

function doctor() {
  const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
  const checks = {
    node: {
      ok: nodeMajor > 20 || (nodeMajor === 20 && nodeMinor >= 19),
      version: process.version,
    },
    python: commandResult(PYTHON_COMMAND, ['--version']),
    pillow: commandResult(PYTHON_COMMAND, ['-c', 'import PIL; print(PIL.__version__)']),
    localSeeThrough: localEnvironmentCheck(),
  };
  const optionalFailures = Object.entries(checks)
    .filter(([name, check]) => OPTIONAL_DOCTOR_CHECKS.has(name) && !check.ok)
    .map(([name]) => name);
  const requiredPass = Object.entries(checks)
    .filter(([name]) => !OPTIONAL_DOCTOR_CHECKS.has(name))
    .every(([, check]) => check.ok);
  const fixes = [
    `Install local Python dependency: ${PYTHON_COMMAND} -m pip install -r requirements-local.txt`,
  ];
  if (optionalFailures.includes('localSeeThrough')) {
    fixes.push('The local See-through backend needs the pinned repository and venv under .still2rig-psd/ (see 実装フェーズ.md フェーズ1).');
  }
  return {
    ok: requiredPass,
    checks,
    optionalChecks: [...OPTIONAL_DOCTOR_CHECKS],
    optionalFailures,
    fixes,
  };
}

function runPython(script, args, pythonOverride) {
  // scripts/*.py をプロジェクトルート基準で実行する。
  // PSD 読み込み（psd-tools）が必要な処理は project venv の python を渡す。
  const command = pythonOverride || PYTHON_COMMAND;
  // GUI アプリ（コンソールなし）からの起動でもブロックされないよう windowsHide を指定する。
  const result = spawnSync(command, [path.join(PROJECT_ROOT, 'scripts', script), ...args], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || `${script} failed`).trim());
  return (result.stdout || '').trim();
}

// scripts/*.py を JSONL で実行し、Python の stdout（JSON Lines）を node の stdout へ
// リアルタイムに中継する。デスクトップアプリ（Rust）は node の stdout を1行ずつ読むため、
// spawnSync（完了まで出力をため込む）だと DL 中のイベントが終了まで届かない。
// Python 側が各行を flush=True で出力する前提（model_status.py の emit）。
function runPythonJsonlStream(script, args, python) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, [path.join(PROJECT_ROOT, 'scripts', script), ...args], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stdout.pipe(process.stdout);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `${script} failed (exit code ${code})`));
    });
  });
}

// JSONL モード: 長時間タスクのステージ遷移を機械向け（JSON Lines）で stdout へ出す。
// デスクトップアプリ（desktop-app）が1行ずつ読んで UI に反映する。
// 契約: {"type":"stage","stage":"..."} / {"type":"warning","message":"..."} / {"type":"result","..."}
// 既定出力（JSON 1個）は CLI 利用者向けのまま残し、--jsonl 指定時だけ有効になる。
function emitJsonl(options, event) {
  if (!options['jsonl']) return;
  console.log(JSON.stringify(event));
}

function runInference(jobId, options) {
  const { root, manifest } = loadJob(jobId);
  resolveInferenceBackend(options.backend ?? manifest.inferenceBackend);
  // --group-offload 指定時は、この実行だけ groupOffload を有効化する
  // （configs/default.json は変更せず、実行時スナップショットを上書き）。
  const inference = {
    ...manifest.inference,
    ...(options['group-offload'] ? { groupOffload: true } : {}),
  };
  // See-through 推論の前後でステージを通知する。推論内部の詳細%は
  // Python 側の JSONL イベント追加（将来課題）まで出さない。
  emitJsonl(options, { type: 'stage', stage: 'model_loading' });
  emitJsonl(options, { type: 'stage', stage: 'inference' });
  const result = runLocalInference({ jobId, root, manifest: { ...manifest, inference } });
  emitJsonl(options, { type: 'stage', stage: 'psd_assembly' });
  updateJob(jobId, (job) => ({
    ...job,
    state: 'imported',
    result: {
      ...job.result,
      backend: 'local',
      runManifest: result.runManifest,
    },
  }));
  emitJsonl(options, { type: 'result', jobId, backend: 'local', psd: result.psd, stage: result.stage });
  return result;
}

function assembleArtifacts({ jobId, root, options, outputPsd, layerDir, reportsRoot }) {
  // レイヤー正規化（inspect_layers.py）→ PSD 組み立て（buildPsd）→ QA（runQa）の
  // 一連を実行する共通パイプライン。finalize と repair の両方から呼ばれる。
  const defaults = loadDefaults();
  const inspectionReport = path.join(reportsRoot, 'layer-inspection.json');
  const contactSheet = path.join(reportsRoot, 'layer-contact-sheet.jpg');

  let inputType = 'see-through';
  let inputPath;
  if (options['from-psd']) {
    inputType = 'psd';
    inputPath = path.resolve(options['from-psd']);
  } else if (options['from-layers']) {
    inputType = 'png';
    inputPath = path.resolve(options['from-layers']);
  } else {
    const imported = path.join(root, 'raw', 'imported');
    if (!fs.existsSync(path.join(imported, 'run-manifest.json'))) {
      throw new Error('Run local See-through, or pass --from-psd FILE / --from-layers DIR as the layer source.');
    }
    inputPath = imported;
  }

  const inspectArgs = [
    '--input-type', inputType,
    '--input', inputPath,
    '--output-dir', layerDir,
    '--report', inspectionReport,
    '--contact-sheet', contactSheet,
    '--alpha-threshold', String(defaults.quality.alphaThreshold),
    '--minimum-component-pixels', String(defaults.quality.minimumComponentPixels),
    '--drop-optional-below', String(defaults.quality.dropOptionalBelowPixels),
  ];
  if (options.expressions) inspectArgs.push('--expressions', path.resolve(options.expressions));
  if (options['layer-overrides']) inspectArgs.push('--layer-overrides', path.resolve(options['layer-overrides']));
  // PSD 読み込みには psd-tools が必要なため、project venv の python で実行する。
  emitJsonl(options, { type: 'stage', stage: 'layer_normalize' });
  if (inputType === 'psd') {
    runPython('inspect_layers.py', inspectArgs, localEnvironment().python);
  } else {
    runPython('inspect_layers.py', inspectArgs);
  }

  // DWPose によるポーズ分割（scripts/pose_split.py）→ processed/pose/ へ
  // rig-manifest.json と accepted candidate PNG を生成。accepted な candidate
  // だけを processed/layers/ へコピーし、buildPsd が layer-contract の
  // sources から採用できるようにする。失敗時は candidate なしで続行し、
  // 粗いレイヤー（ArmL/ArmR 等）構成のまま PSD を組み立てる。
  let rigManifest = null;
  try {
    const poseRoot = path.join(root, 'processed', 'pose');
    // 手動修正済みの関節位置（joint-edits.json）があれば candidate 生成に反映する。
    // 保存された編集は、以後の finalize / repair / rebuild でも pose_split 再実行時に
    // 自動的に再利用される（WebUI の「再生成」と同一の反映経路）。
    const poseArgs = ['--job-id', jobId];
    const jointEditsFile = path.join(poseRoot, 'joint-edits.json');
    if (fs.existsSync(jointEditsFile)) poseArgs.push('--joints-file', jointEditsFile);
    runPython('pose_split.py', poseArgs, localEnvironment().python);
    rigManifest = readJson(path.join(poseRoot, 'rig-manifest.json'));
    for (const candidate of rigManifest.candidates || []) {
      if (candidate.quality !== 'accepted') continue;
      const srcCand = path.join(poseRoot, 'candidates', `${candidate.target}.png`);
      if (fs.existsSync(srcCand)) fs.copyFileSync(srcCand, path.join(layerDir, `${candidate.target}.png`));
    }
  } catch (error) {
    console.error(`[pose-split] skipped: ${error.message}`);
    rigManifest = null;
  }
  const buildReportFile = path.join(reportsRoot, 'psd-build.json');
  // 既定契約は Live2D。
  let contract = loadLayerContract();
  // ポーズ分割が成功したら、ArmL/ArmR を accepted な細分化レイヤーへ置換し、
  // 脚（Thigh/LowerLeg/Foot）を Bottomwear の後ろへ追加する。WebUI の
  // rebuild と同じ resolvePoseContract を使い、ユーザー override があれば
  // それを優先する（自動判定 → 粗い Arm fallback の順）。
  if (rigManifest) {
    const poseOverridesFile = path.join(root, 'processed', 'pose', 'pose-overrides.json');
    const overrides = fs.existsSync(poseOverridesFile) ? readJson(poseOverridesFile) : {};
    contract = resolvePoseContract(contract, rigManifest, overrides);
  }
  emitJsonl(options, { type: 'stage', stage: 'psd_build' });
  const build = buildPsd({
    layerDir,
    output: outputPsd,
    reportFile: buildReportFile,
    contract,
  });
  const qaReportFile = path.join(reportsRoot, 'qa-report.json');
  emitJsonl(options, { type: 'stage', stage: 'qa' });
  const qa = runQa({ psdFile: outputPsd, layerDir, buildReportFile, reportFile: qaReportFile, contract });
  return { build, qa, outputPsd, qaReportFile, contactSheet, buildReportFile, inspectionReport, contractName: 'live2d' };
}

function finalize(jobId, options) {
  const { root } = loadJob(jobId);
  const outputPsd = path.join(root, 'output', `${jobId}.psd`);
  // finalize は初回の PSD 生成のみ。既に存在する場合は repair を使わせる
  // （finalize が既存結果を上書きして消さないようにする）。
  if (fs.existsSync(outputPsd)) throw new Error('This job is already finalized. Use repair to preserve the existing result.');
  const assembled = assembleArtifacts({
    jobId,
    root,
    options,
    outputPsd,
    layerDir: path.join(root, 'processed', 'layers'),
    reportsRoot: path.join(root, 'reports'),
  });
  updateJob(jobId, (job) => ({
    ...job,
    updatedAt: new Date().toISOString(),
    state: assembled.qa.productionReady ? 'production-structure-ready' : 'preview-or-repair-required',
    result: {
      ...job.result,
      contract: assembled.contractName,
      psd: relativeProjectPath(outputPsd),
      psdSha256: sha256File(outputPsd),
      qaReport: relativeProjectPath(assembled.qaReportFile),
      contactSheet: relativeProjectPath(assembled.contactSheet),
      productionReady: assembled.qa.productionReady,
      // 外部プロジェクト（Rig Assistant 等）向けの pose 成果物参照。
      ...(assembled.contractName === 'live2d' ? poseArtifactPaths(jobId, root) : {}),
    },
  }));
  emitJsonl(options, { type: 'result', jobId, psd: relativeProjectPath(outputPsd), productionReady: assembled.qa.productionReady });
  return { jobId, build: assembled.build, qa: assembled.qa };
}

function nextRepairId(root) {
  const repairsRoot = path.join(root, 'repairs');
  if (!fs.existsSync(repairsRoot)) return 'repair-001';
  const numbers = fs.readdirSync(repairsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => /^repair-(\d{3})$/.exec(entry.name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  return `repair-${String((numbers.length ? Math.max(...numbers) : 0) + 1).padStart(3, '0')}`;
}

function copyResultArtifact(value, destination) {
  if (!value) return null;
  const source = path.resolve(PROJECT_ROOT, value);
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) return null;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  return destination;
}

// Live2D 契約ジョブの pose 成果物パス。Rig Assistant 等の外部プロジェクトが
// job.json の result だけで PSD / rig-manifest / pose-landmarks / joint-edits へ
// 到達できるようにするための「公開出力」参照。ファイルが無い項目は含めない。
function poseArtifactPaths(jobId, root) {
  const poseRoot = path.join(root, 'processed', 'pose');
  const result = {};
  const entries = [
    ['rigManifest', 'rig-manifest.json'],
    ['poseLandmarks', 'pose-landmarks.json'],
    ['jointEdits', 'joint-edits.json'],
  ];
  for (const [key, name] of entries) {
    const file = path.join(poseRoot, name);
    if (fs.existsSync(file)) result[key] = relativeProjectPath(file);
  }
  return result;
}

function repair(jobId, options) {
  const { root, manifest } = loadJob(jobId);
  if (!manifest.result?.psd) throw new Error('Finalize the job before repairing it.');
  const currentPsd = path.resolve(PROJECT_ROOT, manifest.result.psd);
  if (!fs.existsSync(currentPsd) || !fs.statSync(currentPsd).isFile()) throw new Error('The current PSD is missing.');
  // repair は修正前の PSD・QA レポートを repairs/<id>/before/ へ退避してから
  // 結果を反映する。後から修正前後を比較できるようにするためのスナップショット。
  const repairId = nextRepairId(root);
  const repairRoot = path.join(root, 'repairs', repairId);
  const afterRoot = path.join(repairRoot, 'after');
  const assembled = assembleArtifacts({
    jobId,
    root,
    options,
    outputPsd: path.join(afterRoot, 'output', `${jobId}.psd`),
    layerDir: path.join(afterRoot, 'processed', 'layers'),
    reportsRoot: path.join(afterRoot, 'reports'),
  });

  const beforeRoot = path.join(repairRoot, 'before');
  const beforePsd = path.join(beforeRoot, 'output', path.basename(currentPsd));
  fs.mkdirSync(path.dirname(beforePsd), { recursive: true });
  fs.copyFileSync(currentPsd, beforePsd);
  copyResultArtifact(manifest.result.qaReport, path.join(beforeRoot, 'reports', 'qa-report.json'));
  copyResultArtifact(manifest.result.contactSheet, path.join(beforeRoot, 'reports', 'layer-contact-sheet.jpg'));

  fs.copyFileSync(assembled.outputPsd, currentPsd);
  assembled.build.output = relativeProjectPath(currentPsd);
  assembled.qa.psd = relativeProjectPath(currentPsd);
  writeJson(assembled.buildReportFile, assembled.build);
  writeJson(assembled.qaReportFile, assembled.qa);

  const createdAt = new Date().toISOString();
  const before = {
    psd: relativeProjectPath(beforePsd),
    psdSha256: manifest.result.psdSha256 || sha256File(beforePsd),
  };
  const after = {
    contract: assembled.contractName,
    psd: relativeProjectPath(currentPsd),
    psdSha256: sha256File(currentPsd),
    qaReport: relativeProjectPath(assembled.qaReportFile),
    contactSheet: relativeProjectPath(assembled.contactSheet),
    productionReady: assembled.qa.productionReady,
    // 外部プロジェクト（Rig Assistant 等）向けの pose 成果物参照。
    // repair は pose_split を --job-id で再実行するため、最新の pose 成果物は
    // ジョブ本体の processed/pose に更新されている。
    ...(assembled.contractName === 'live2d' ? poseArtifactPaths(jobId, root) : {}),
  };
  updateJob(jobId, (job) => ({
    ...job,
    updatedAt: createdAt,
    state: assembled.qa.productionReady ? 'production-structure-ready' : 'preview-or-repair-required',
    result: {
      ...job.result,
      ...after,
      repairs: [...(job.result.repairs || []), { repairId, createdAt, before, after }],
    },
  }));
  emitJsonl(options, { type: 'result', jobId, repairId, psd: relativeProjectPath(currentPsd), productionReady: assembled.qa.productionReady });
  return { jobId, repairId, before, build: assembled.build, qa: assembled.qa, result: after };
}

// finalize / repair 済みの成果物（最終PSD / QAレポート / コンタクトシート）を指定ディレクトリへコピーする。
// ジョブ内部（.still2rig-psd/jobs/...）の成果物はそのまま残し（再現性のため）、
// ユーザーが分かりやすい場所（元画像と同じフォルダ等）へのコピーだけを追加する。
function exportJobArtifacts(jobId, options) {
  const { manifest } = loadJob(jobId);
  const to = options['to'] ? path.resolve(options['to']) : '';
  if (!to) throw new Error('Usage: live2d4psd export JOB --to DIR [--psd-name NAME]');
  const result = manifest.result || {};
  if (!result.psd) throw new Error('Finalize the job before exporting.');

  const resolveProject = (value) => (value ? path.resolve(PROJECT_ROOT, value) : null);
  const psdSource = resolveProject(result.psd);
  if (!psdSource || !fs.existsSync(psdSource)) {
    throw new Error(`Final PSD is missing: ${psdSource}`);
  }

  let psdName = options['psd-name'] || path.basename(psdSource);
  if (psdName.includes('/') || psdName.includes('\\')) {
    throw new Error('--psd-name must be a file name (no directories).');
  }
  fs.mkdirSync(to, { recursive: true });

  const files = [];
  const copy = (source, name) => {
    if (!source || !fs.existsSync(source)) return;
    const destination = path.join(to, name);
    fs.copyFileSync(source, destination);
    files.push(destination);
  };
  copy(psdSource, psdName);
  copy(resolveProject(result.qaReport), 'qa-report.json');
  copy(resolveProject(result.contactSheet), 'layer-contact-sheet.jpg');

  return { jobId, dir: to, files };
}

function splitLr(jobId, options) {
  const { root } = loadJob(jobId);
  if (!options['layer']) throw new Error('Usage: live2d4psd split-lr JOB --layer NAME.png [--adopt|--reject]');
  const layerName = options['layer'];
  const layerDir = path.join(root, 'processed', 'layers');
  const source = path.join(layerDir, layerName);
  if (!fs.existsSync(source)) throw new Error(`Layer not found in processed/layers: ${layerName}`);
  const stem = path.parse(layerName).name;
  const splitsRoot = path.join(root, 'processed', 'layer-splits');
  const leftFile = path.join(splitsRoot, `${stem}-l.png`);
  const rightFile = path.join(splitsRoot, `${stem}-r.png`);

  if (options.reject) {
    // 候補と、採用済みの分割レイヤー（layers/ の -l/-r）を削除する。元レイヤーは保持。
    fs.rmSync(leftFile, { force: true });
    fs.rmSync(rightFile, { force: true });
    fs.rmSync(path.join(layerDir, `${stem}-l.png`), { force: true });
    fs.rmSync(path.join(layerDir, `${stem}-r.png`), { force: true });
    return { jobId, layer: layerName, action: 'rejected' };
  }

  const image = readPngRgba(source);
  const split = splitImageLeftRight(image);
  if (!split) throw new Error(`No visible pixels to split in ${layerName}`);
  fs.mkdirSync(splitsRoot, { recursive: true });
  writePngRgba(leftFile, split.left);
  writePngRgba(rightFile, split.right);

  if (options.adopt) {
    // 元レイヤーは保持したまま、分割候補を採用レイヤーとして layers/ へ配置する。
    fs.copyFileSync(leftFile, path.join(layerDir, `${stem}-l.png`));
    fs.copyFileSync(rightFile, path.join(layerDir, `${stem}-r.png`));
    return {
      jobId, layer: layerName, action: 'adopted',
      splitX: split.splitX, leftPixels: split.leftPixels, rightPixels: split.rightPixels, totalPixels: split.totalPixels,
    };
  }

  return {
    jobId, layer: layerName, action: 'candidate',
    splitX: split.splitX, leftPixels: split.leftPixels, rightPixels: split.rightPixels, totalPixels: split.totalPixels,
    left: relativeProjectPath(leftFile), right: relativeProjectPath(rightFile),
  };
}

// See-through モデル（LayerDiff3D / Marigold）の状態確認。
// huggingface_hub が必要なため see-venv の python で実行する。
function modelsStatus() {
  const python = localEnvironment().python;
  if (!fs.existsSync(python)) {
    return { ok: false, error: 'See-through venv is not ready (run doctor to check).', models: [] };
  }
  const stdout = runPython(
    'model_status.py',
    ['--config', path.join(PROJECT_ROOT, 'configs', 'models.json'), '--mode', 'status'],
    python,
  );
  return JSON.parse(stdout);
}

// モデルのダウンロード（不足分のみ）。--jsonl 時は Python の JSONL（stage / model 名 / result）を
// リアルタイムに中継して返す（DL 完了を待って UI へ一括送信しない）。
async function modelsDownload(options) {
  const python = localEnvironment().python;
  if (!fs.existsSync(python)) {
    const message = 'See-through venv is not ready (run doctor to check).';
    emitJsonl(options, { type: 'error', message });
    throw new Error(message);
  }
  const args = ['--config', path.join(PROJECT_ROOT, 'configs', 'models.json'), '--mode', 'download'];
  if (options['jsonl']) {
    args.push('--jsonl');
    await runPythonJsonlStream('model_status.py', args, python);
    return '';
  }
  return runPython('model_status.py', args, python);
}

function selfTest() {
  // 契約（layer-contract.json）のレイヤー順が、
  // レンダラの描画前提（body が顔より後ろ等）を満たすことを自動検証する。
  const live = loadLayerContract();
  const li = (name) => live.layers.map((entry) => entry.target).indexOf(name);
  const checks = {
    liveBodyBeforeFace: ['BackHair', 'Bottomwear', 'Topwear', 'Neck'].every((name) => li(name) < li('Face')),
    liveFacePartsInFront: ['EyeWhiteL', 'EyeL', 'EyeR', 'Mouth'].every((name) => li('Face') < li(name)),
    liveFrontHairLast: ['Face', 'Mouth'].every((name) => li(name) < li('FrontHair')),
    pinnedRevision: /^[0-9a-f]{40}$/.test(loadDefaults().seeThrough.revision),
    inferenceBackendConfigured: INFERENCE_BACKENDS.includes(resolveInferenceBackend()),
    privateStateIgnored: fs.readFileSync(path.join(PROJECT_ROOT, '.gitignore'), 'utf8').split(/\r?\n/).includes('.still2rig-psd/'),
  };
  return { ok: Object.values(checks).every(Boolean), checks };
}

function print(value, json) {
  if (json || typeof value !== 'string') console.log(JSON.stringify(value, null, 2));
  else console.log(value);
}

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  const { positional, options } = parseOptions(argv.slice(1));
  if (!command || ['help', '-h', '--help'].includes(command)) {
    console.log(usage());
    return;
  }
  if (command === 'doctor') {
    const result = doctor();
    print(result, options.json);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'prepare') {
    print(prepareJob(positional[0], options.name), true);
  } else if (command === 'run') {
    if (!positional[0]) throw new Error('Usage: live2d4psd run JOB [--backend local]');
    const result = runInference(positional[0], options);
    if (!options['jsonl']) print(result, options.json);
  } else if (command === 'finalize') {
    const result = finalize(positional[0], options);
    if (!options['jsonl']) print(result, true);
  } else if (command === 'repair') {
    const result = repair(positional[0], options);
    if (!options['jsonl']) print(result, true);
  } else if (command === 'publish-final') {
    const { publishFinal } = await import('./finalAssets.mjs');
    print(publishFinal(options), true);
  } else if (command === 'export') {
    if (!positional[0]) throw new Error('Usage: live2d4psd export JOB --to DIR [--psd-name NAME]');
    print(exportJobArtifacts(positional[0], options), true);
  } else if (command === 'split-lr') {
    print(splitLr(positional[0], options), options.json);
  } else if (command === 'part') {
    // 上に着る服を1枚足すための入口（docs/clothing-layers.md）。
    const { addClothingPart, exportClothingReference } = await import('./clothingParts.mjs');
    if (positional[0] === 'ref') {
      if (!positional[1]) throw new Error('Usage: live2d4psd part ref FILE --out DIR [--layer Topwear]');
      print(exportClothingReference(positional[1], { out: options.out, layer: options.layer }), true);
    } else if (positional[0] === 'add') {
      if (!positional[1] || !options.name) {
        throw new Error('Usage: live2d4psd part add FILE --name NAME [--png FILE | --placeholder] [--after Topwear] [--scale N] [--offset X,Y] [--out DIR]');
      }
      const result = addClothingPart(positional[1], {
        png: options.png,
        name: options.name,
        after: options.after,
        out: options.out,
        placeholder: Boolean(options.placeholder),
        scale: options.scale,
        offset: options.offset,
      });
      print(result, true);
      if (!result.ok) process.exitCode = 1;
    } else {
      throw new Error('Usage: live2d4psd part ref|add ...');
    }
  } else if (command === 'rig-face') {
    const { rigFaceCommand } = await import('./rigFace.mjs');
    print(await rigFaceCommand(positional, options), true);
  } else if (command === 'rig-prepare') {
    const { prepareRigInput } = await import('./rigPreparation.mjs');
    print(prepareRigInput(positional[0], { expectedSourceSha256: options['source-sha256'] }), true);
  } else if (command === 'rig-status') {
    const { inspectPsd2Live } = await import('./psd2liveClient.mjs');
    print(await inspectPsd2Live({ endpoint: options.endpoint }), true);
  } else if (command === 'export-arm-psd') {
    if (!positional[0] || !options['from-run']) throw new Error('Usage: live2d4psd export-arm-psd JOB --from-run RUN');
    const { exportArmPsd } = await import('./armPsd.mjs');
    const result = exportArmPsd(positional[0], { runId: options['from-run'], expectedSourceSha256: options['source-sha256'] });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'arm-overlap-psd') {
    if (!positional[0] || !options['pose-job']) throw new Error('Usage: live2d4psd arm-overlap-psd FILE --pose-job JOB [--side R|L|both] [--completion-px 20]');
    const { armOverlapPsd } = await import('./armOverlap.mjs');
    print(armOverlapPsd(positional[0], options), true);
  } else if (command === 'arm-overlap') {
    if (!positional[0]) throw new Error('Usage: live2d4psd arm-overlap JOB [--side R|L|both] [--completion-px 20]');
    const { armOverlap } = await import('./armOverlap.mjs');
    print(armOverlap(positional[0], options), true);
  } else if (command === 'repair-mouth-lines') {
    if (!positional[0]) throw new Error('Usage: live2d4psd repair-mouth-lines SESSION --from-revision REVISION --assets-dir DIR [--publish]');
    const { repairMouthLines } = await import('./mouthLineRepair.mjs');
    const result = repairMouthLines(positional[0], { revisionId: options['from-revision'], assetsDir: options['assets-dir'] });
    // 完成PSDができた直後に assets/final へ公開する（--publish 指定時のみ）。
    // 公開に失敗しても、補修そのものの結果は失わない。
    let publish = null;
    if (options.publish && result.ok) {
      const { publishFinal } = await import('./finalAssets.mjs');
      try {
        publish = publishFinal({});
      } catch (error) {
        publish = { ok: false, error: error instanceof Error ? error.message : String(error) };
        console.error(`[publish] 完成品を公開できませんでした: ${publish.error}`);
      }
    }
    print({ ...result, ...(publish ? { publish } : {}) }, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'revise-mouths') {
    if (!positional[0]) throw new Error('Usage: live2d4psd revise-mouths SESSION --from-set SET --references-dir DIR --plan FILE');
    const { reviseMouths } = await import('./mouthRevision.mjs');
    const result = reviseMouths(positional[0], { sourceSetId: options['from-set'], referenceDir: options['references-dir'], planFile: options.plan });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'expression-variants') {
    if (!positional[0]) throw new Error('Usage: live2d4psd expression-variants SESSION --from-nose RUN --references-dir DIR --plan FILE');
    const { buildExpressionVariants } = await import('./expressionVariants.mjs');
    const result = buildExpressionVariants(positional[0], { noseRunId: options['from-nose'], referenceDir: options['references-dir'], planFile: options.plan });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'restore-nose') {
    if (!positional[0]) throw new Error('Usage: live2d4psd restore-nose SESSION --from-export EXPORT --references-dir DIR --plan FILE');
    const { restoreNose } = await import('./noseRestore.mjs');
    const result = restoreNose(positional[0], { exportId: options['from-export'], referenceDir: options['references-dir'], planFile: options.plan });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'export-expressions') {
    if (!positional[0]) throw new Error('Usage: live2d4psd export-expressions SESSION [--revision NUMBER]');
    const { exportExpressionPsd } = await import('./expressionPsd.mjs');
    const revision = options.revision === undefined ? undefined : Number(options.revision);
    if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) throw new Error('--revision は0以上の整数で指定してください。');
    const result = exportExpressionPsd(positional[0], { expectedRevision: revision });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'verify-psd') {
    if (!positional[0]) throw new Error('Usage: live2d4psd verify-psd FILE [--expected-layers 34]');
    const { verifyPsdRoundtrip } = await import('./psdRoundtrip.mjs');
    const result = verifyPsdRoundtrip(positional[0], { expectedLayers: Number(options['expected-layers'] || 34) });
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'align-expressions') {
    const { alignmentCommand } = await import('./expressionAlignment.mjs');
    print(alignmentCommand(positional, options), true);
  } else if (command === 'motion') {
    // .motion3.json の生成・検証・数値確認。PSD2Live を起動していなくても動く。
    const { motionCommand, formatMotionSummary } = await import('./motion3.mjs');
    const result = motionCommand(positional, options);
    // summary は目で追える表として出す（--json を付けたときだけ JSON）。
    if (positional[0] === 'summary' && !options.json) print(formatMotionSummary(result));
    else print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else if (command === 'status') {
    print(positional[0] ? loadJob(positional[0]).manifest : listJobs(), options.json);
  } else if (command === 'models') {
    const sub = positional[0];
    if (sub === 'status') {
      print(modelsStatus(), true);
    } else if (sub === 'download') {
      const stdout = await modelsDownload(options);
      // --jsonl 時は runPythonJsonlStream が既に stdout へ中継済み（ここでは何も出さない）。
      if (!options['jsonl'] && stdout) print(JSON.parse(stdout), true);
    } else {
      throw new Error('Usage: live2d4psd models status|download');
    }
  } else if (command === 'self-test') {
    const result = selfTest();
    print(result, true);
    if (!result.ok) process.exitCode = 1;
  } else {
    throw new Error(`Unknown command: ${command}\n\n${usage()}`);
  }
}
