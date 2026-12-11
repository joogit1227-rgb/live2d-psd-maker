import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScene, imagePoint } from '../phase1/desktop/scene.mjs';
import { readRuntime } from './stage-runtime.mjs';

const points = [[0, 0], [4, 6], [8, 8]];
const phase3a = process.argv.includes('--phase3a');
const out = new URL(phase3a ? '../../.still2rig-psd/phase3a-qa/' : '../../.still2rig-psd/phase2a-test/', import.meta.url);
const paths = process.argv.slice(2).filter(arg => arg !== '--phase3a');
assert.ok(paths.length, 'Pass a browser-exported .rigpreview file');

function dartCommand() {
  if (process.platform !== 'win32') return 'dart';
  const found = execFileSync('where.exe', ['dart'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  return found.find(path => path.toLowerCase().endsWith('.exe')) ??
    join(dirname(found[0]), 'cache', 'dart-sdk', 'bin', 'dart.exe');
}

const results = [];
for (const [index, path] of paths.entries()) {
  const { character } = await readRuntime(path);
  const json = new URL('compare-' + index + '.json', out);
  await writeFile(json, JSON.stringify(character));
  const desktop = createScene(character).evaluate().draws;
  const flutter = JSON.parse(execFileSync(dartCommand(), [
    fileURLToPath(new URL('../phase1/flutter/tool/check_placement.dart', import.meta.url)),
    fileURLToPath(json),
  ], { encoding: 'utf8' }));
  assert.deepEqual(desktop.map(part => [part.id, part.opacity]), flutter.map(part => [part.id, part.opacity]));
  let maxDifference = 0;
  desktop.forEach((part, position) => {
    points.forEach((point, pointIndex) => {
      const js = imagePoint(part, ...point);
      const dart = flutter[position].points[pointIndex];
      maxDifference = Math.max(maxDifference, Math.hypot(js[0] - dart[0], js[1] - dart[1]));
    });
  });
  assert.ok(maxDifference <= 0.5);
  results.push({ parts: desktop.length, points: desktop.length * points.length, maxDifference });
}
assert.ok(results.some(result => result.parts > 0));
await writeFile(new URL('placement-result.json', out), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
