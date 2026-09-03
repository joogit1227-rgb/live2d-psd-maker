import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PROJECT_ROOT,
  loadDefaults,
  relativeProjectPath,
  sha256File,
  writeJson,
} from './utils.mjs';

/**
 * ローカル See-through バックエンド。
 * ピン留めした See-through をローカルで実行し、
 * raw/imported/ ・ run-manifest.json ・ レイヤー成果物を生成する。
 */

export function localEnvironment(defaults = loadDefaults()) {
  const local = defaults.local ?? {};
  return {
    repository: path.resolve(PROJECT_ROOT, local.repository ?? '.still2rig-psd/see-through'),
    python: path.resolve(PROJECT_ROOT, local.python ?? '.still2rig-psd/see-venv/Scripts/python.exe'),
  };
}

export function localEnvironmentCheck(defaults = loadDefaults()) {
  const { repository, python } = localEnvironment(defaults);
  const script = path.join(repository, 'inference', 'scripts', 'inference_psd.py');
  const pythonOk = fs.existsSync(python);
  const repositoryOk = fs.existsSync(script);
  let revision = null;
  let revisionOk = false;
  if (repositoryOk) {
    // ピン留めした See-through リビジョンと実リポジトリの HEAD を照合する。
    // 推論結果は環境依存のため、想定外の変更が混ざると検証済みの結果と
    // 等価でなくなる（doctor / run の前提）。
    const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repository, encoding: 'utf8' });
    revision = (result.stdout || '').trim() || null;
    revisionOk = result.status === 0 && revision === defaults.seeThrough.revision;
  }
  return {
    ok: pythonOk && repositoryOk && revisionOk,
    python: pythonOk ? python : null,
    repository: repositoryOk ? repository : null,
    revision,
    pinnedRevision: defaults.seeThrough.revision,
  };
}

/** See-through の inference_psd.py へ渡す引数構成を返す（スクリプトパスを含む）。 */
export function inferenceCommand({ inputPath, saveDir, inference }) {
  const args = [
    'inference/scripts/inference_psd.py',
    '--srcp', inputPath,
    '--save_dir', saveDir,
    '--seed', String(inference.seed),
    '--resolution', String(inference.resolution),
    '--resolution_depth', String(inference.depthResolution),
    '--inference_steps', String(inference.inferenceSteps),
    '--save_to_psd',
  ];
  if (inference.splitTopBottomLeftRight) args.push('--tblr_split');
  if (inference.groupOffload) args.push('--group_offload');
  return args;
}

/** run-manifest.json 用の成果物ハッシュ一覧を返す。 */
export function collectHashes(root) {
  const rows = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        rows.push({
          file: path.relative(root, full).split(path.sep).join('/'),
          bytes: fs.statSync(full).size,
          sha256: sha256File(full),
        });
      }
    }
  };
  walk(root);
  return rows.sort((a, b) => a.file.localeCompare(b.file));
}

function findFiles(root, predicate) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && predicate(full)) found.push(full);
    }
  };
  walk(root);
  return found.sort();
}

function gpuName() {
  const result = spawnSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'], { encoding: 'utf8' });
  return result.status === 0 ? (result.stdout || '').trim() || null : null;
}

function runtimeInfo(python) {
  const code = [
    'import json',
    'import platform',
    'import torch',
    'print(json.dumps({',
    '"python": platform.python_version(),',
    '"torch": torch.__version__,',
    '"cudaAvailable": bool(torch.cuda.is_available()),',
    '}))',
  ].join('\n');
  const result = spawnSync(python, ['-c', code], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) return { python: null, torch: null, cudaAvailable: null };
  try {
    return JSON.parse((result.stdout || '').trim().split('\n').at(-1));
  } catch {
    return { python: null, torch: null, cudaAvailable: null };
  }
}

export function runLocalInference({ jobId, root, manifest, defaults = loadDefaults() }) {
  const { repository, python } = localEnvironment(defaults);
  const environment = localEnvironmentCheck(defaults);
  if (!environment.ok) {
    const problems = [];
    if (!environment.python) problems.push(`See-through venv python not found: ${python}`);
    if (!environment.repository) problems.push(`See-through repository not found: ${repository}`);
    if (environment.repository && !environment.revisionOk) {
      problems.push(`See-through revision mismatch: ${environment.revision ?? '(none)'} != ${environment.pinnedRevision}`);
    }
    throw new Error(`Local See-through environment is not ready. ${problems.join(' ')}`);
  }

  const inputPath = path.resolve(PROJECT_ROOT, manifest.input.file);
  if (!fs.existsSync(inputPath)) throw new Error(`Job input missing: ${manifest.input.file}`);
  // prepare 時に記録した入力ハッシュと照合する。不一致なら元画像が
  // 差し替えられた可能性が高いため、推論を開始せずに停止する。
  const inputSha256 = sha256File(inputPath);
  if (inputSha256 !== manifest.input.sha256) {
    throw new Error(`input hash mismatch: ${inputSha256} != ${manifest.input.sha256}`);
  }

  const destination = path.join(root, 'raw', 'imported');
  // 既に推論結果があるジョブでは再実行しない。上書きで前の成果物を
  // 失わせず、新しいジョブ名での再作成を促す。
  if (fs.existsSync(destination) && fs.readdirSync(destination).length > 0) {
    throw new Error(`Local result already exists for job ${jobId}; create a new local job id`);
  }
  const outputRoot = path.join(destination, 'layerdiff_output');
  fs.mkdirSync(outputRoot, { recursive: true });

  const args = inferenceCommand({
    inputPath,
    saveDir: outputRoot,
    inference: manifest.inference,
  });
  const started = Date.now() / 1000;
  // GUI アプリ（コンソールなし）から起動された場合、python の子プロセスが
  // 新しいコンソールウィンドウを作ろうとしてブロックされる問題を防ぐため、
  // windowsHide を指定する（doctor と同じ対策）。
  const result = spawnSync(python, args, {
    cwd: repository,
    env: { ...process.env, PYTHONUTF8: '1' },
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`See-through inference exited with status ${result.status}`);
  const finished = Date.now() / 1000;

  const psdPaths = findFiles(outputRoot, (file) => /\.psd$/i.test(file));
  if (!psdPaths.length) throw new Error('See-through completed without a PSD output');

  const runtime = runtimeInfo(python);
  const manifestFile = path.join(destination, 'run-manifest.json');
  // run-manifest.json は See-through 成果物の契約（Colab ワーカー互換）。
  // finalize がこのファイルを起点に raw/imported/ を解釈するため、
  // 入力・実行パラメータ・成果物ハッシュを漏れなく記録する。
  const runManifest = {
    schemaVersion: 1,
    producer: 'Still2Rig PSD local worker 0.1.0',
    jobId,
    input: {
      file: path.basename(inputPath),
      bytes: fs.statSync(inputPath).size,
      sha256: inputSha256,
    },
    seeThrough: {
      repository: manifest.inference.repository,
      revision: environment.revision,
      parameters: {
        resolution: manifest.inference.resolution,
        depthResolution: manifest.inference.depthResolution,
        inferenceSteps: manifest.inference.inferenceSteps,
        seed: manifest.inference.seed,
        splitTopBottomLeftRight: Boolean(manifest.inference.splitTopBottomLeftRight),
        groupOffload: Boolean(manifest.inference.groupOffload),
      },
    },
    runtime: {
      gpu: gpuName(),
      python: runtime.python,
      torch: runtime.torch,
      cudaAvailable: runtime.cudaAvailable,
    },
    timing: {
      startedUnix: Math.round(started),
      finishedUnix: Math.round(finished),
      durationSeconds: Math.round((finished - started) * 1000) / 1000,
    },
    artifacts: collectHashes(outputRoot),
  };
  writeJson(manifestFile, runManifest);

  return {
    jobId,
    backend: 'local',
    stage: 'complete',
    runManifest: relativeProjectPath(manifestFile),
    psd: relativeProjectPath(psdPaths[0]),
    artifacts: runManifest.artifacts.length,
    durationSeconds: runManifest.timing.durationSeconds,
  };
}

