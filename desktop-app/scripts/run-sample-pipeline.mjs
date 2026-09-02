#!/usr/bin/env node
// サンプル PSD 生成を JSONL イベント付きで実行する（desktop-app 用）。
// 既存 CLI を --jsonl で呼び、その stdout（JSON Lines）をそのまま中継する。
// 出力契約: {"type":"stage","stage":"..."} / {"type":"result","jobId":"...","psd":"..."}
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function runNode(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || `${script} failed`);
    process.exit(result.status ?? 1);
  }
  return result;
}

function runCli(args, passthrough = false) {
  const script = path.join(ROOT, 'bin', 'still2rig-psd.mjs');
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || 'CLI failed');
    process.exit(result.status ?? 1);
  }
  // --jsonl 指定時の CLI stdout は JSONL なので、そのまま中継する。
  // prepare など JSONL 以外の出力は中継しない（JSONL 契約を汚さない）。
  if (passthrough && result.stdout) process.stdout.write(result.stdout);
  return result;
}

function main() {
  const jobId = `desktop-sample-${Date.now()}`;
  const work = path.join(ROOT, '.still2rig-psd', 'desktop-sample', jobId);
  const layersDir = path.join(work, 'layers');
  const inputPng = path.join(work, 'input.png');
  fs.mkdirSync(layersDir, { recursive: true });

  // 1. サンプルレイヤー生成（GPU 推論は使わない）
  emit({ type: 'stage', stage: 'layer_generate' });
  runNode(path.join(ROOT, 'desktop-app', 'scripts', 'generate-sample-layers.mjs'), [
    `--output-dir=${layersDir}`,
    `--input=${inputPng}`,
  ]);

  // 2. 入力準備（prepare）と PSD 組み立て（finalize）
  emit({ type: 'stage', stage: 'prepare' });
  runCli(['prepare', inputPng, '--name', jobId]);
  emit({ type: 'stage', stage: 'finalize' });
  runCli(['finalize', jobId, '--from-layers', layersDir, '--jsonl'], true);

  // 3. 完了
  const psd = path.join(ROOT, '.still2rig-psd', 'jobs', jobId, 'output', `${jobId}.psd`);
  emit({
    type: 'result',
    jobId,
    psd: psd.split(path.sep).join('/'),
    ok: fs.existsSync(psd),
  });
}

main();
