import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { defineConfig } from 'vite';
import { buildPsd, applyPoseOverrides, resolveLimbEffective, resolvePoseContract } from '../src/psd.mjs';
import { normalizeJointEdits } from '../src/poseJoints.mjs';
import { runQa } from '../src/qa.mjs';
import { loadLayerContract, writeJson } from '../src/utils.mjs';
import { localEnvironment } from '../src/local.mjs';
import { alignmentMiddleware } from './alignmentServer.mjs';
import { hopPreviewMiddleware } from './hopPreviewServer.mjs';
import { modelPreviewMiddleware } from './modelPreviewServer.mjs';

// 生成済み PSD の一覧・取得と、レイヤー編集の書き込み API を提供する Vite プラグイン。
// サーバーは localhost 限定の開発/プレビュー専用（外部公開を想定しない）。
const repositoryRoot = path.resolve(import.meta.dirname, '..');
const configuredJobsRoot = process.env.LIVE2D4PSD_JOBS_ROOT;
const jobsRoot = configuredJobsRoot
  ? path.resolve(repositoryRoot, configuredJobsRoot)
  : path.join(repositoryRoot, '.still2rig-psd', 'jobs');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function listGeneratedPsds() {
  if (!fs.existsSync(jobsRoot) || !fs.lstatSync(jobsRoot).isDirectory()) return [];
  const results = [];
  for (const entry of fs.readdirSync(jobsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const jobRoot = path.join(jobsRoot, entry.name);
    const outputRoot = path.join(jobRoot, 'output');
    if (!fs.existsSync(outputRoot) || !fs.lstatSync(outputRoot).isDirectory()) continue;
    const manifest = readJson(path.join(jobRoot, 'job.json'));
    for (const fileName of fs.readdirSync(outputRoot)) {
      if (!/\.psd$/i.test(fileName)) continue;
      const file = path.join(outputRoot, fileName);
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) continue;
      const relativeFile = path.relative(jobsRoot, file);
      const id = Buffer.from(relativeFile).toString('base64url');
      results.push({
        id,
        name: fileName,
        url: `/api/generated-psds/${id}`,
        createdAt: manifest?.createdAt ?? stat.mtime.toISOString(),
        state: manifest?.state ?? 'generated',
        productionReady: manifest?.result?.productionReady ?? null,
        bytes: stat.size,
        file,
      });
    }
  }
  return results.sort((left, right) =>
    String(right.createdAt).localeCompare(String(left.createdAt)),
  );
}

function sendJson(response, value) {
  const body = JSON.stringify(value);
  response.statusCode = 200;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(body);
}

function generatedPsdMiddleware(request, response, next) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return next();
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname === '/api/generated-psds') {
    const publicItems = listGeneratedPsds().map(({ file: _file, ...item }) => item);
    sendJson(response, { items: publicItems });
    return;
  }
  const prefix = '/api/generated-psds/';
  if (!requestUrl.pathname.startsWith(prefix)) return next();
  const id = requestUrl.pathname.slice(prefix.length);
  const item = listGeneratedPsds().find((candidate) => candidate.id === id);
  if (!item) {
    response.statusCode = 404;
    response.end('PSD not found');
    return;
  }
  response.statusCode = 200;
  response.setHeader('Content-Type', 'image/vnd.adobe.photoshop');
  response.setHeader('Content-Length', String(item.bytes));
  response.setHeader('Cache-Control', 'no-store');
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  fs.createReadStream(item.file).pipe(response);
}

function assertJobSegment(value) {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value)) throw new Error('Invalid job id');
  return value;
}

function jobRootFor(jobId) {
  // 書き込み API が jobs/ の外へ触れないようにするパストラバーサル対策。
  // ジョブIDは形式検証し、jobsRoot 直下に収まるパスだけを返す。
  const safe = assertJobSegment(jobId);
  const resolved = path.resolve(jobsRoot, safe);
  if (path.dirname(resolved) !== path.resolve(jobsRoot)) throw new Error('Job path escaped the state directory');
  if (!fs.existsSync(path.join(resolved, 'job.json'))) throw new Error(`Unknown job: ${jobId}`);
  return resolved;
}

function readLayerEdits(jobRoot) {
  // layer-edits.json は WebUI の編集内容（表示/非表示・順序）を保持する。
  // 規約: schemaVersion=1、visibility は target 名→bool、order は target 名の配列。
  const parsed = readJson(path.join(jobRoot, 'processed', 'layer-edits.json'));
  return parsed && parsed.schemaVersion === 1
    ? { schemaVersion: 1, visibility: parsed.visibility ?? {}, order: Array.isArray(parsed.order) ? parsed.order : [] }
    : { schemaVersion: 1, visibility: {}, order: [] };
}

function writeLayerEdits(jobRoot, edits) {
  writeJson(path.join(jobRoot, 'processed', 'layer-edits.json'), edits);
}

function resolveContract() {
  // Live2D 契約に一本化した（旧 Anime2.5 互換契約は削除済み）。
  return loadLayerContract();
}

function sourceCandidates(entry) {
  return Array.isArray(entry.sources) ? entry.sources : [entry.source];
}

function listLayers(jobRoot) {
  const contract = resolveContract();
  const edits = readLayerEdits(jobRoot);
  const layerDir = path.join(jobRoot, 'processed', 'layers');
  // QA が記録した必須レイヤーの不足理由（missing / empty）を UI に渡す。
  // empty = ソースはあるが可視ピクセル 0（例: See-through が mouth.png を
  // 透明で生成）。buildPsd が PSD に入れない空レイヤーは一覧から除外し、
  // レイヤーリストと実際の PSD のズレを防ぐ。
  const qaReport = readJson(path.join(jobRoot, 'reports', 'qa-report.json'));
  const requiredIssues = qaReport?.requiredIssues ?? [];
  const emptyTargets = new Set(requiredIssues
    .filter((issue) => issue.issue === 'empty')
    .map((issue) => issue.target));
  const order = edits.order.length
    ? edits.order
    : [...new Set(contract.layers.map((entry) => entry.target))];
  const layers = [];
  for (const target of order) {
    const entry = contract.layers.find((candidate) => candidate.target === target);
    if (!entry) continue;
    const source = sourceCandidates(entry).find((name) => fs.existsSync(path.join(layerDir, name)));
    if (!source) continue;
    if (emptyTargets.has(target)) continue;
    layers.push({ target, source, visible: edits.visibility?.[target] ?? true });
  }
  return {
    schemaVersion: 1,
    contractName: 'live2d',
    required: [...new Set(contract.layers.filter((entry) => entry.required).map((entry) => entry.target))],
    requiredIssues,
    layers,
  };
}

function rebuildPsd(jobRoot, jobId) {
  const baseContract = resolveContract();
  const edits = readLayerEdits(jobRoot);
  const layerDir = path.join(jobRoot, 'processed', 'layers');
  const output = path.join(jobRoot, 'output', `${jobId}.psd`);
  const reportFile = path.join(jobRoot, 'reports', 'psd-build.json');
  // Pose split: resolve with user overrides so a WebUI rebuild keeps the
  // subdivided layers exactly like the CLI finalize path (shared logic).
  let contract = baseContract;
  const rigManifest = readJson(path.join(jobRoot, 'processed', 'pose', 'rig-manifest.json'));
  if (rigManifest) {
    const overrides = readJson(path.join(jobRoot, 'processed', 'pose', 'pose-overrides.json')) ?? {};
    contract = resolvePoseContract(baseContract, rigManifest, overrides);
  }
  const build = buildPsd({ layerDir, output, reportFile, contract, edits });
  // rebuild 後も CLI finalize/repair と同じ runQa を通し、構造 + 必須
  // （mouth empty 含む）を productionReady に反映する。buildPsd 単体の
  // レポートは productionReady を持たないため、qa-report.json も更新して
  // UI の必須表示と一致させる。
  const qaReportFile = path.join(jobRoot, 'reports', 'qa-report.json');
  const qa = runQa({ psdFile: output, layerDir, buildReportFile: reportFile, reportFile: qaReportFile, contract });
  return {
    psd: output,
    bytes: fs.statSync(output).size,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex'),
    layerOrder: build.layerOrder,
    productionReady: qa.productionReady,
  };
}

// WebUI で手動調整できる DWPose 関節（COCO 名 = character-side。肩/肘/手首/腰/膝/足首）。
// 一覧と検証・正規化は src/poseJoints.mjs に集約（テストと本番で一致させる）。

function readJointEdits(poseRoot) {
  const data = readJson(path.join(poseRoot, 'joint-edits.json'));
  return { schemaVersion: 1, joints: data?.joints ?? {} };
}

function runPoseSplit(jobId, jointsFile) {
  // candidate 再生成。pose_split.py は cv2 / onnxruntime / PIL が必要なため、
  // See-through 用 venv（localEnvironment().python）で実行する。
  const { python } = localEnvironment();
  const args = [path.join(repositoryRoot, 'scripts', 'pose_split.py'), '--job-id', jobId];
  if (jointsFile) args.push('--joints-file', jointsFile);
  const result = spawnSync(python, args, {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'pose_split.py failed').trim());
  }
}

// joint-edits に従って candidate を再生成し、accepted candidate を
// processed/layers へコピーして PSD を再組み立てする（finalize と同じ反映経路）。
function regeneratePosePsd(jobRoot, jobId) {
  const poseRoot = path.join(jobRoot, 'processed', 'pose');
  const editsFile = path.join(poseRoot, 'joint-edits.json');
  const jointEdits = readJson(editsFile);
  if (!jointEdits?.joints || Object.keys(jointEdits.joints).length === 0) {
    throw new Error('先に関節の位置を調整して保存してください');
  }
  runPoseSplit(jobId, editsFile);
  const rig = readJson(path.join(poseRoot, 'rig-manifest.json')) ?? { candidates: [] };
  const layerDir = path.join(jobRoot, 'processed', 'layers');
  for (const candidate of rig.candidates ?? []) {
    if (candidate.quality !== 'accepted') continue;
    const srcCand = path.join(poseRoot, 'candidates', `${candidate.target}.png`);
    if (fs.existsSync(srcCand)) fs.copyFileSync(srcCand, path.join(layerDir, `${candidate.target}.png`));
  }
  const overrides = readJson(path.join(poseRoot, 'pose-overrides.json')) ?? {};
  const build = rebuildPsd(jobRoot, jobId);
  return { rig, overrides, build };
}

function readRequestBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve(null);
      }
    });
  });
}

function layersEditorMiddleware(request, response, next) {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  const parts = requestUrl.pathname.split('/').filter(Boolean);

  if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'jobs' && parts.length === 2) {
    const items = listGeneratedPsds().map(({ file: _file, ...item }) => item);
    sendJson(response, { items });
    return;
  }
  if (parts.length < 4 || parts[0] !== 'api' || parts[1] !== 'jobs') return next();
  const jobId = parts[2];
  let jobRoot;
  try {
    jobRoot = jobRootFor(jobId);
  } catch (error) {
    response.statusCode = 404;
    response.end(error instanceof Error ? error.message : 'Job not found');
    return;
  }

  const resource = parts.slice(3).join('/');
  if (request.method === 'GET' && resource === 'layers') {
    sendJson(response, listLayers(jobRoot));
    return;
  }
  if (request.method === 'GET' && resource === 'source') {
    const inputRoot = path.join(jobRoot, 'input');
    const source = fs.readdirSync(inputRoot).find((name) => /^source\.(png|jpe?g|webp)$/i.test(name));
    if (!source) {
      response.statusCode = 404;
      response.end('Source image not found');
      return;
    }
    const file = path.join(inputRoot, source);
    response.statusCode = 200;
    response.setHeader('Content-Type', /\.png$/i.test(source) ? 'image/png' : /\.jpe?g$/i.test(source) ? 'image/jpeg' : 'image/webp');
    response.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(file).pipe(response);
    return;
  }
  if (request.method === 'GET' && resource === 'pose') {
    const poseRoot = path.join(jobRoot, 'processed', 'pose');
    const rig = readJson(path.join(poseRoot, 'rig-manifest.json'));
    const overrides = readJson(path.join(poseRoot, 'pose-overrides.json')) ?? {};
    // effective（解決済みの Arm/Leg 採用状態）は finalize / rebuild と同じ
    // resolvePoseContract + resolveLimbEffective から算出し、フロントで再実装しない。
    let effective = {};
    const jobManifest = readJson(path.join(jobRoot, 'job.json')) ?? {};
    if (rig && jobManifest?.result?.contract === 'live2d') {
      const layerDir = path.join(jobRoot, 'processed', 'layers');
      const resolved = resolvePoseContract(resolveContract(), rig, overrides);
      effective = resolveLimbEffective(resolved, layerDir);
    }
    sendJson(response, {
      rig,
      landmarks: readJson(path.join(poseRoot, 'pose-landmarks.json')),
      overrides,
      jointEdits: readJointEdits(poseRoot).joints,
      effective,
    });
    return;
  }
  if (request.method === 'GET' && resource === 'pose/joints') {
    sendJson(response, readJointEdits(path.join(jobRoot, 'processed', 'pose')));
    return;
  }
  if (request.method === 'GET' && resource.startsWith('layer-image/')) {
    const encoded = resource.slice('layer-image/'.length);
    const fileName = decodeURIComponent(encoded);
    const layerDir = path.join(jobRoot, 'processed', 'layers');
    const isPng = /\.png$/i.test(fileName);
    const noTraversal = !fileName.includes('..') && !fileName.includes('/') && !fileName.includes('\\');
    const resolved = isPng && noTraversal ? path.resolve(layerDir, fileName) : null;
    const underLayerDir = resolved !== null
      && (resolved === layerDir || resolved.startsWith(layerDir + path.sep));
    if (!resolved || !underLayerDir || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      response.statusCode = 404;
      response.end('Layer image not found');
      return;
    }
    response.statusCode = 200;
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Cache-Control', 'no-store');
    fs.createReadStream(resolved).pipe(response);
    return;
  }
  if (request.method === 'POST' && resource === 'pose/choice') {
    void readRequestBody(request).then((body) => {
      try {
        if (!body || typeof body !== 'object') throw new Error('Expected { ArmL?, ArmR?, LegL?, LegR? }');
        const overrides = {};
        for (const limb of ['ArmL', 'ArmR', 'LegL', 'LegR']) {
          const value = body[limb];
          if (value === undefined || value === null) continue;
          if (value !== 'coarse' && value !== 'subdivided') {
            throw new Error(`${limb} must be "coarse" or "subdivided"`);
          }
          overrides[limb] = value;
        }
        // Server-side validation: "subdivided" is only accepted when the core
        // candidates of that limb are accepted in the rig manifest
        // (Arm: UpperArm/Forearm/Hand 全て / Leg: Thigh+LowerLeg の2つ).
        const rig = readJson(path.join(jobRoot, 'processed', 'pose', 'rig-manifest.json'));
        let refused = [];
        if (rig) {
          const result = applyPoseOverrides(rig, overrides);
          refused = result.refused;
          for (const limb of refused) delete overrides[limb];
        }
        const poseRoot = path.join(jobRoot, 'processed', 'pose');
        fs.mkdirSync(poseRoot, { recursive: true });
        writeJson(path.join(poseRoot, 'pose-overrides.json'), overrides);
        sendJson(response, { overrides, refused });
      } catch (error) {
        response.statusCode = 400;
        response.end(error instanceof Error ? error.message : 'Bad request');
      }
    });
    return;
  }
  if (request.method === 'POST' && resource === 'pose/joints') {
    void readRequestBody(request).then((body) => {
      try {
        if (!body || typeof body !== 'object' || !body.joints || typeof body.joints !== 'object') {
          throw new Error('Expected { joints: { <name>: { x, y } } }');
        }
        // 検証・正規化は src/poseJoints.mjs に集約（テストと本番で一致させる）。
        const joints = normalizeJointEdits(body.joints);
        const poseRoot = path.join(jobRoot, 'processed', 'pose');
        fs.mkdirSync(poseRoot, { recursive: true });
        const editsFile = path.join(poseRoot, 'joint-edits.json');
        if (Object.keys(joints).length === 0) {
          if (fs.existsSync(editsFile)) fs.rmSync(editsFile);
        } else {
          writeJson(editsFile, { schemaVersion: 1, joints });
        }
        sendJson(response, { joints });
      } catch (error) {
        response.statusCode = 400;
        response.end(error instanceof Error ? error.message : 'Bad request');
      }
    });
    return;
  }
  if (request.method === 'POST' && resource === 'pose/regenerate') {
    try {
      sendJson(response, regeneratePosePsd(jobRoot, jobId));
    } catch (error) {
      response.statusCode = 400;
      response.end(error instanceof Error ? error.message : 'Regenerate failed');
    }
    return;
  }
  if (request.method === 'POST' && resource === 'layers/visibility') {
    void readRequestBody(request).then((body) => {
      try {
        if (!body || typeof body.target !== 'string' || typeof body.visible !== 'boolean') {
          throw new Error('Expected { target, visible }');
        }
        const edits = readLayerEdits(jobRoot);
        edits.visibility = { ...edits.visibility, [body.target]: body.visible };
        writeLayerEdits(jobRoot, edits);
        sendJson(response, listLayers(jobRoot));
      } catch (error) {
        response.statusCode = 400;
        response.end(error instanceof Error ? error.message : 'Bad request');
      }
    });
    return;
  }
  if (request.method === 'POST' && resource === 'layers/order') {
    void readRequestBody(request).then((body) => {
      try {
        if (!body || !Array.isArray(body.order)) throw new Error('Expected { order: string[] }');
        const contract = resolveContract();
        const known = new Set(contract.layers.map((entry) => entry.target));
        if (!body.order.every((target) => known.has(target))) throw new Error('Order contains an unknown target layer');
        const edits = readLayerEdits(jobRoot);
        edits.order = body.order;
        writeLayerEdits(jobRoot, edits);
        sendJson(response, listLayers(jobRoot));
      } catch (error) {
        response.statusCode = 400;
        response.end(error instanceof Error ? error.message : 'Bad request');
      }
    });
    return;
  }
  if (request.method === 'POST' && resource === 'rebuild') {
    try {
      sendJson(response, rebuildPsd(jobRoot, jobId));
    } catch (error) {
      response.statusCode = 400;
      response.end(error instanceof Error ? error.message : 'Rebuild failed');
    }
    return;
  }
  return next();
}

function generatedPsdPlugin() {
  return {
    name: 'live2d4psd-generated-psds',
    configureServer(server) {
      server.middlewares.use(modelPreviewMiddleware());
      server.middlewares.use(hopPreviewMiddleware());
      server.middlewares.use(alignmentMiddleware);
      server.middlewares.use(layersEditorMiddleware);
      server.middlewares.use(generatedPsdMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(modelPreviewMiddleware());
      server.middlewares.use(hopPreviewMiddleware());
      server.middlewares.use(alignmentMiddleware);
      server.middlewares.use(layersEditorMiddleware);
      server.middlewares.use(generatedPsdMiddleware);
    },
  };
}

export default defineConfig({
  plugins: [generatedPsdPlugin()],
  build: {
    rollupOptions: {
      input: {
        main: path.join(import.meta.dirname, 'index.html'),
        alignment: path.join(import.meta.dirname, 'alignment.html'),
        hop: path.join(import.meta.dirname, 'hop.html'),
        model: path.join(import.meta.dirname, 'model.html'),
      },
    },
  },
});
