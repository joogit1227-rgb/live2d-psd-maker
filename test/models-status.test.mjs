import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { PROJECT_ROOT } from '../src/utils.mjs';
import { pythonCommand } from './helpers.mjs';

// model_status.build_status の単体テスト（test/model-status.test.py）を Python で実行する。
test('model_status.build_status: commit-hash download cache (refs-less) is ok when snapshot matches', () => {
  const script = path.join(PROJECT_ROOT, 'test', 'model-status.test.py');
  const result = spawnSync(pythonCommand(), [script], { encoding: 'utf8' });
  assert.equal(result.status, 0, `python unit test failed\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
  assert.match(result.stdout, /model-status unit test: ok/);
});
