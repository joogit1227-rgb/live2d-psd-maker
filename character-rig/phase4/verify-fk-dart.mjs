import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createScene, imagePoint } from '../phase1/desktop/scene.mjs';
import { validateInstance } from '../../shared/jsonSchemaSubset.mjs';
import { readRuntime } from '../phase2a/stage-runtime.mjs';
import { mapPoint } from './rig.mjs';

const out = new URL('../../.still2rig-psd/phase4-qa/', import.meta.url);
await mkdir(out, { recursive: true });
const paths = process.argv.slice(2);
assert.ok(paths.length, 'Pass the exported FK fixtures');
const previous = '75912667a14c1ea420963a024cc97138fcdf2860';
const oldSchema = JSON.parse(execFileSync('git', ['show', previous + ':character-rig/contract/character.schema.json'], { encoding: 'utf8' }));

function dartCommand() {
  if (process.platform !== 'win32') return 'dart';
  const lines = execFileSync('where.exe', ['dart'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  return lines.find(line => line.toLowerCase().endsWith('.exe')) ??
    join(dirname(lines[0]), 'cache', 'dart-sdk', 'bin', 'dart.exe');
}

const oldScenePath = new URL('old-scene.dart', out);
await writeFile(oldScenePath, execFileSync('git', ['show', previous + ':character-rig/phase1/flutter/lib/scene.dart']));
const oldProbe = new URL('old-probe.dart', out);
await writeFile(oldProbe, [
  "import 'dart:convert';", "import 'dart:io';", "import 'old-scene.dart';",
  'void main(List<String> args) {',
  '  final json = jsonDecode(File(args.single).readAsStringSync()) as Json;',
  '  try { Scene(json); } on FormatException { return; }',
  "  throw StateError('Missing legacy feature rejection');", '}',
].join('\n'));

const stats = [];
for (const [index, path] of paths.entries()) {
  const { character, images } = await readRuntime(path);
  assert.ok(validateInstance(character, oldSchema).some(error => error.includes('rigidFk')));
  const file = new URL('fk-' + index + '.json', out);
  await writeFile(file, JSON.stringify(character));
  const filename = fileURLToPath(file);
  execFileSync(dartCommand(), [fileURLToPath(oldProbe), filename]);
  const sizes = Object.fromEntries(character.assets.map(asset => {
    const bytes = Buffer.from(images.get(asset.path));
    return [asset.id, [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]];
  }));
  const probeData = new URL('fk-check-' + index + '.json', out);
  await writeFile(probeData, JSON.stringify({ character, sizes }));
  const dart = JSON.parse(execFileSync(dartCommand(), [
    fileURLToPath(new URL('../phase1/flutter/tool/check_fk.dart', import.meta.url)), fileURLToPath(probeData),
  ], { encoding: 'utf8' }));
  const scene = createScene(character);
  let points = 0, maxDifference = 0;
  const near = (a, b) => {
    points++;
    maxDifference = Math.max(maxDifference, Math.hypot(a[0] - b[0], a[1] - b[1]));
  };
  for (const [i, pose] of [[], character.trialPose].entries()) {
    const frame = scene.evaluate({ pose });
    character.bones.forEach((bone, j) => {
      const [id, start, end] = dart[i].bones[j];
      assert.equal(id, bone.id);
      near(mapPoint(frame.world.get(bone.id), 0, 0), start);
      near(mapPoint(frame.world.get(bone.id), bone.length, 0), end);
    });
    frame.draws.forEach((part, j) => {
      const [id, opacity, ...vectors] = dart[i].parts[j];
      assert.equal(id, part.id);
      assert.equal(opacity, part.opacity);
      const owner = character.parts.find(item => item.id === part.id);
      const [width, height] = sizes[part.assetId];
      [[0, 0], [width, 0], [width, height], [0, height], [owner.pivotX, owner.pivotY]]
        .forEach((point, k) => near(imagePoint(part, ...point), vectors[k]));
    });
  }
  assert.ok(maxDifference <= 0.5);
  stats.push({ bones: character.bones.length, parts: character.parts.length, points, maxDifference,
    legacyRejection: true });
}
await writeFile(new URL('dart-comparison.json', out), JSON.stringify(stats, null, 2));
console.log(JSON.stringify(stats));
