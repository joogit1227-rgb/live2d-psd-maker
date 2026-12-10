import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCharacter } from '../../contract/validateCharacter.mjs';
import { createScene } from '../desktop/scene.mjs';

const fixture = new URL('../../fixtures/phase1/', import.meta.url);
const shared = JSON.parse(readFileSync(new URL('character.json', fixture), 'utf8'));
const vectors = JSON.parse(readFileSync(new URL('vectors.json', fixture), 'utf8'));
const foldingFixture = JSON.parse(readFileSync(new URL('mesh-folding.json', fixture), 'utf8'));
const selection = JSON.parse(readFileSync(new URL('expression-selection.json', fixture), 'utf8'));
const out = new URL('../../../.still2rig-psd/phase1-final/', import.meta.url);
mkdirSync(out, { recursive: true });

function input(rotationDeg, variantId = 'open', boneId = 'hinge') {
  return { boneId, rotationDeg, expressionId: 'blink', variantId };
}

function evaluate(character, controls) {
  const pose = value => [value.x, value.y, value.angle];
  const { world, draws } = createScene(character).evaluate(controls);
  return {
    bones: Object.fromEntries([...world].filter(([id]) => id !== null).map(([id, value]) => [id, pose(value)])),
    draws: draws.map(draw => ({
      id: draw.id, asset: draw.assetId, opacity: draw.opacity, pose: pose(draw.pose),
      ...(draw.mesh ? { mesh: draw.mesh } : {}),
    })),
  };
}

function area([a, b, c]) {
  return ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
}

// Closed-form coordinates derived from (8,0) and (0,8) rotating around (44,24).
// The third vertex averages its unchanged and rotated positions. This oracle
// does not call the implementation's hierarchy, transforms, or skinning.
function analytic(theta) {
  const cos = Math.cos(theta), sin = Math.sin(theta);
  return [[44, 24], [44 + 8 * cos, 24 + 8 * sin], [44 - 4 * sin, 28 + 4 * cos]];
}

const nested = structuredClone(shared);
nested.bones = [
  { id: 'tip', parentId: 'mid', x: 3, y: 0, rotationDeg: 90 },
  { id: 'root', parentId: null, x: 10, y: 20, rotationDeg: 90 },
  { id: 'mid', parentId: 'root', x: 4, y: 0, rotationDeg: -90 },
];
Object.assign(nested.parts.find(part => part.id === 'limb'), { boneId: 'tip', x: 3, y: 2, pivotX: 1, pivotY: 4, opacity: 0.5 });
Object.assign(nested.parts.find(part => part.id === 'eye'), { drawOrder: 10 });
nested.meshes[0].vertices[0].weights = [{ boneId: 'mid', value: 1 }];
nested.meshes[0].vertices[1].weights = [{ boneId: 'tip', value: 1 }];
nested.meshes[0].vertices[2].weights = [{ boneId: 'root', value: 0.25 }, { boneId: 'tip', value: 0.75 }];
nested.parts.push({ ...nested.parts[0], id: 'hidden', visible: false });
nested.parts.push({ ...nested.parts[0], id: 'zero', opacity: 0 });

const folding = JSON.parse(readFileSync(new URL(foldingFixture.baseFixture, fixture), 'utf8'));
const foldingMesh = folding.meshes.find(mesh => mesh.id === foldingFixture.meshId);
foldingMesh.vertices[foldingFixture.vertexIndex] = foldingFixture.vertex;
const expressionCharacter = structuredClone(shared);
expressionCharacter.expressions.find(expression => expression.id === selection.expressionId)
  .defaultVariantId = selection.defaultVariantId;
for (const document of [shared, nested, folding, expressionCharacter]) {
  assert.deepEqual(validateCharacter(document), []);
}
const cases = [];
const record = (character, controls) => (cases.push({ character, input: controls }), cases.length - 1);
const sweep = Array.from({ length: 91 }, (_, angle) => record(shared, input(angle, angle >= 45 ? 'closed' : 'open')));
const bind = record(nested, input(-90, 'open', 'mid'));
const moved = record(nested, input(0, 'closed', 'mid'));
const foldingSamples = foldingFixture.poses.map(({ rotationDeg, areaSign }) => ({
  index: record(folding, input(rotationDeg, 'open', foldingFixture.boneId)),
  rotationDeg, areaSign,
}));
const expressionSamples = selection.cases.map(({ label, selection: expressionInput, assetId }) => ({
  index: record(expressionCharacter, expressionInput === null
    ? null
    : { boneId: 'hinge', rotationDeg: 0, ...expressionInput }),
  label, assetId,
}));
const casePath = fileURLToPath(new URL('math-cases.json', out));
writeFileSync(casePath, JSON.stringify(cases));
function dartCommand() {
  if (process.platform !== 'win32') return 'dart';
  const entries = execFileSync('where.exe', ['dart'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  const executable = entries.find(path => path.toLowerCase().endsWith('.exe'));
  if (executable) return executable;
  const bundled = join(dirname(entries[0]), 'cache', 'dart-sdk', 'bin', 'dart.exe');
  assert.ok(existsSync(bundled), 'Dart executable was not found');
  return bundled;
}
const dart = JSON.parse(execFileSync(dartCommand(), [fileURLToPath(new URL('evaluate-on-dart.dart', import.meta.url)), casePath],
  { encoding: 'utf8', maxBuffer: 12 * 1024 * 1024 }));
const js = cases.map(({ character, input: controls }) => evaluate(character, controls));

const metrics = {};
function compare(actual, expected, category, tolerance = 1e-9) {
  if (typeof expected === 'number') {
    const error = Math.abs(actual - expected);
    metrics[category] = Math.max(metrics[category] ?? 0, error);
    assert.ok(error <= tolerance, category + ': ' + actual + ' differs from ' + expected);
  } else if (Array.isArray(expected)) {
    assert.equal(actual.length, expected.length);
    expected.forEach((value, index) => compare(actual[index], value, category, tolerance));
  } else if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort());
    for (const key in expected) compare(actual[key], expected[key], category, tolerance);
  } else {
    assert.equal(actual, expected, category);
  }
}
function limb(frame) { return frame.draws.find(draw => draw.id === 'limb'); }

let minimumArea = Infinity;
let maximumArea = 0;
for (const sample of vectors.samples) {
  const angle = sample.input.rotationDeg * Math.PI / 180;
  compare(sample.expected.boneOrigin, [44, 24], 'existingOracle');
  compare(sample.expected.rigidPoint, analytic(angle)[1], 'existingOracle');
  compare(sample.expected.meshVertices, analytic(angle), 'existingOracle');
  compare(sample.expected.expressionAssetId, angle === 0 ? 'eye-open' : 'eye-closed', 'existingOracle');
}
for (const [angle, index] of sweep.entries()) {
  const radians = angle * Math.PI / 180;
  const expected = analytic(radians);
  compare(js[index], dart[index], 'jsVersusDart');
  for (const frame of [js[index], dart[index]]) {
    compare(frame.bones, { root: [32, 24, 0], hinge: [44, 24, radians] }, 'bone');
    compare(limb(frame).pose, [44, 24, radians], 'rigidPose');
    compare(limb(frame).mesh.positions, expected, 'vertex');
    compare(limb(frame).mesh.uvs, [[0, 0], [1, 0], [0, 1]], 'uv');
    compare(limb(frame).mesh.indices, [0, 1, 2], 'index');
    compare(frame.draws.map(draw => draw.id), ['torso', 'limb', 'eye'], 'order');
    compare(frame.draws.at(-1).asset, angle >= 45 ? 'eye-closed' : 'eye-open', 'expression');
    compare(area(limb(frame).mesh.positions), 16 * (1 + Math.cos(radians)), 'area');
  }
  minimumArea = Math.min(minimumArea, area(limb(js[index]).mesh.positions));
  maximumArea = Math.max(maximumArea, area(limb(js[index]).mesh.positions));
}
for (const [index, poses, positions, image] of [
  [bind, { root: [10, 20, Math.PI / 2], mid: [10, 24, 0], tip: [13, 24, Math.PI / 2] },
    [[15, 26], [15, 34], [7, 26]], [15, 26, Math.PI / 2]],
  [moved, { root: [10, 20, Math.PI / 2], mid: [10, 24, Math.PI / 2], tip: [10, 27, Math.PI] },
    [[8, 29], [0, 29], [7.75, 22.25]], [8, 29, Math.PI]],
]) {
  compare(js[index], dart[index], 'jsVersusDart');
  for (const frame of [js[index], dart[index]]) {
    compare(frame.bones, poses, 'nestedBone');
    compare(limb(frame).mesh.positions, positions, 'bindAndSkin');
    compare(limb(frame).pose, image, 'localPivot');
    compare(limb(frame).opacity, 0.5, 'opacity');
    compare(frame.draws.map(draw => draw.id), ['torso', 'limb', 'eye'], 'equalOrderAndHidden');
  }
}
const foldAreas = foldingSamples.map(({ index, rotationDeg: angle, areaSign }) => {
  compare(js[index], dart[index], 'jsVersusDart');
  const radians = angle * Math.PI / 180;
  const observed = area(limb(js[index]).mesh.positions);
  compare(observed, 32 * Math.cos(radians) - 12 * Math.sin(radians), 'foldOracle');
  assert.equal(Math.sign(observed), areaSign);
  return { angle, observed };
});
const foldCrossingDeg = Math.atan2(32, 12) * 180 / Math.PI;
compare(foldCrossingDeg, foldingFixture.crossingDeg, 'foldCrossing');
const expressionCases = expressionSamples.map(({ index, label, assetId }) => {
  compare(js[index], dart[index], 'jsVersusDart');
  for (const frame of [js[index], dart[index]]) {
    compare(frame.draws.find(draw => draw.id === selection.partId).asset, assetId, label);
    compare(frame.draws.find(draw => draw.id === 'torso').asset, 'torso', label);
  }
  return { label, assetId };
});
const result = {
  testedFrames: sweep.length + 2 + foldingSamples.length,
  maxAbsoluteComponentError: metrics,
  sweepArea: { minimumArea, maximumArea },
  foldAreas, foldCrossingDeg, expressionCases,
};
writeFileSync(new URL('math-results.json', out), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
