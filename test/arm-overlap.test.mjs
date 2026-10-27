import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { localEnvironment } from '../src/local.mjs';
import { PROJECT_ROOT, JOBS_ROOT } from '../src/utils.mjs';

const { python } = localEnvironment();

test('controlled joint previews hide dangling ends without editing textures and preserve neutral/OFF rendering', {
  skip: !fs.existsSync(python) ? 'Local image-processing Python environment is not installed' : false,
}, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test', 'arm-joint-preview.test.py')], {
    cwd: PROJECT_ROOT, encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' },
    windowsHide: true, timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stderr, /Ran 6 tests/);
});

test('arm completion preserves pixels, limits width, saves comparisons and rotation, and leaves the pipeline unchanged', {
  skip: !fs.existsSync(python) ? 'Local image-processing Python environment is not installed' : false,
}, () => {
  const result = spawnSync(python, ['-B', path.join(PROJECT_ROOT, 'test', 'arm-overlap.test.py')], {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    env: { ...process.env, PYTHONUTF8: '1' },
    windowsHide: true,
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stderr, /Ran 11 tests/);
});

test('arm-overlap public CLI rejects invalid arguments before writing output', (t) => {
  const jobId = `arm-cli-${process.pid}-${Date.now()}`;
  const root = path.join(JOBS_ROOT, jobId);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'job.json'), '{}');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [args, message] of [
    [[], /Usage:/], [['../outside'], /Invalid job id/],
    [[jobId, '--completion-px', '-1'], /--completion-px must/],
    [[jobId, '--completion-px', 'NaN'], /--completion-px must/],
    [[jobId, '--side', 'unknown'], /--side must/],
    [[jobId, '--joint-preview', 'unknown'], /--joint-preview must/],
  ]) {
    const result = spawnSync(process.execPath, [
      path.join(PROJECT_ROOT, 'bin', 'live2d4psd.mjs'), 'arm-overlap', ...args,
    ], { cwd: PROJECT_ROOT, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  assert.deepEqual(fs.readdirSync(root), ['job.json']);
});
