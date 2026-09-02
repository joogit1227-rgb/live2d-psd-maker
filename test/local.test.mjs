import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { collectHashes, inferenceCommand, localEnvironment } from '../src/local.mjs';

const roots = [];

function tempRoot(name) {
  const root = fs.mkdtempSync(path.join(process.cwd(), `.local-test-${name}-`));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

const inference = {
  resolution: 1280,
  depthResolution: 768,
  inferenceSteps: 30,
  seed: 42,
  splitTopBottomLeftRight: true,
  groupOffload: false,
};

test('inferenceCommand mirrors the local worker argument list', () => {
  const args = inferenceCommand({ inputPath: '/tmp/source.png', saveDir: '/tmp/out', inference });
  assert.equal(args[0], 'inference/scripts/inference_psd.py');
  assert.deepEqual(args, [
    'inference/scripts/inference_psd.py',
    '--srcp', '/tmp/source.png',
    '--save_dir', '/tmp/out',
    '--seed', '42',
    '--resolution', '1280',
    '--resolution_depth', '768',
    '--inference_steps', '30',
    '--save_to_psd',
    '--tblr_split',
  ]);
});

test('inferenceCommand omits optional flags when disabled', () => {
  const args = inferenceCommand({
    inputPath: '/tmp/source.png',
    saveDir: '/tmp/out',
    inference: { ...inference, splitTopBottomLeftRight: false, groupOffload: true },
  });
  assert.equal(args.includes('--tblr_split'), false);
  assert.equal(args.includes('--group_offload'), true);
});

test('collectHashes returns sorted artifacts relative to the given root', () => {
  const root = tempRoot('hashes');
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(root, 'b.png'), Buffer.from([1, 2, 3]));
  fs.writeFileSync(path.join(root, 'a.png'), Buffer.from([4, 5]));
  fs.writeFileSync(path.join(root, 'nested', 'c.png'), Buffer.from([6]));
  const rows = collectHashes(root);
  assert.deepEqual(rows.map((row) => row.file), ['a.png', 'b.png', 'nested/c.png']);
  assert.equal(rows[0].bytes, 2);
  assert.equal(rows[0].sha256, '2fa1b377bf67309f65e5e7bc9d924345ca648dec4e601a398a9cb497dcba3765');
});

test('localEnvironment resolves defaults relative to the project root', () => {
  const env = localEnvironment({
    local: {
      repository: '.still2rig-psd/see-through',
      python: '.still2rig-psd/see-venv/Scripts/python.exe',
    },
  });
  assert.equal(path.basename(env.repository), 'see-through');
  assert.match(env.python, /python\.exe$/);
});
