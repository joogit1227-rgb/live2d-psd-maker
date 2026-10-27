import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadJob } from './job.mjs';
import { localEnvironment } from './local.mjs';
import { PROJECT_ROOT } from './utils.mjs';

// PSD 採用・job.json 更新を行わない、評価専用の独立コマンド。
export function armOverlap(jobId, options = {}) {
  const { root } = loadJob(jobId);
  const side = options.side ?? 'R';
  if (!['R', 'L', 'both'].includes(side)) throw new Error('--side must be R, L, or both');
  const completionPx = Number(options['completion-px'] ?? 20);
  const jointPreview = options['joint-preview'] ?? 'raw';
  if (!['raw', 'controlled'].includes(jointPreview)) throw new Error('--joint-preview must be raw or controlled');
  if (!Number.isInteger(completionPx) || completionPx < 0 || completionPx > 256) {
    throw new Error('--completion-px must be an integer from 0 to 256');
  }
  const { python } = localEnvironment();
  if (!fs.existsSync(python)) throw new Error('画像処理用のローカルPython環境が見つかりません。doctor で確認してください。');
  const result = spawnSync(python, [
    '-B', path.join(PROJECT_ROOT, 'scripts', 'arm_overlap.py'),
    '--job-root', root, '--side', side, '--completion-px', String(completionPx),
    '--joint-preview', jointPreview,
  ], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || '腕の補完に失敗しました。').trim());
  return JSON.parse(result.stdout);
}

// PSD の内容とポーズ元の可視画素を照合し、新規の評価用フォルダにだけ出力する。
export function armOverlapPsd(sourceFile, options = {}) {
  const source = path.resolve(sourceFile);
  const { root } = loadJob(options['pose-job']);
  const side = options.side ?? 'R';
  const completionPx = Number(options['completion-px'] ?? 20);
  const jointPreview = options['joint-preview'] ?? 'raw';
  if (!['raw', 'controlled'].includes(jointPreview)) throw new Error('--joint-preview must be raw or controlled');
  if (!['R', 'L', 'both'].includes(side)) throw new Error('--side must be R, L, or both');
  if (!Number.isInteger(completionPx) || completionPx < 0 || completionPx > 256) {
    throw new Error('--completion-px must be an integer from 0 to 256');
  }
  if (!fs.statSync(source).isFile()) throw new Error('PSDファイルを指定してください。');
  const { python } = localEnvironment();
  if (!fs.existsSync(python)) throw new Error('画像処理用のローカルPython環境が見つかりません。');
  const result = spawnSync(python, [
    '-B', path.join(PROJECT_ROOT, 'scripts', 'arm_overlap_psd.py'),
    '--source', source, '--pose-job-root', root, '--side', side,
    '--completion-px', String(completionPx),
    '--joint-preview', jointPreview,
  ], {
    cwd: PROJECT_ROOT, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' },
    maxBuffer: 10 * 1024 * 1024, windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error((result.stderr || result.stdout || 'PSDからの腕補完に失敗しました。').trim());
  return JSON.parse(result.stdout);
}
