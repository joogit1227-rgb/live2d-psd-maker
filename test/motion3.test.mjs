import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import {
  buildMotion,
  catalogFromStructureSummary,
  collectMotionFiles,
  formatMotionSummary,
  motionCommand,
  normalizeParameters,
  parseCurve,
  registerMotions,
  sampleCurve,
  summarizeMotion,
  validateMotion,
  writeMotionFiles,
} from '../src/motion3.mjs';
import { MOTION_DEFINITIONS } from '../src/motionDefinitions.mjs';
import { PROJECT_ROOT, readJson } from '../src/utils.mjs';

// テスト用の最小カタログ（実モデルの20パラメータから4つだけ抜粋）。
const PARAMETERS = [
  { id: 'ParamAngleX', min: -45, max: 45, default: 0 },
  { id: 'ParamAngleY', min: -30, max: 30, default: 0 },
  { id: 'ParamEyeLOpen', min: 0, max: 1, default: 1 },
  { id: 'ParamBreath', min: 0, max: 1, default: 0 },
];

const roots = [];

function tempDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'motion3-test-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true });
});

test('builds Meta counts and bezier/linear segment encoding', () => {
  const motion = buildMotion({
    duration: 1,
    curves: [
      { id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] },
      { id: 'ParamAngleY', keys: [[0, 0], [1, 0]], interpolation: 'linear' },
    ],
  });
  assert.equal(motion.Version, 3);
  assert.equal(motion.Meta.CurveCount, 2);
  assert.equal(motion.Meta.TotalSegmentCount, 3);
  // bezier(3点) = 1 + 3*2 = 7、linear(2点) = 2。
  assert.equal(motion.Meta.TotalPointCount, 9);
  assert.deepEqual(motion.Curves[0].Segments.slice(0, 2), [0, 0]);
  assert.equal(motion.Curves[0].Segments[2], 1);
  assert.equal(motion.Curves[1].Segments[2], 0);
  assert.deepEqual(parseCurve(motion.Curves[0]), {
    points: [[0, 0], [0.5, 10], [1, 0]],
    segmentCount: 2,
    pointCount: 7,
    controlErrors: [],
  });
});

test('accepts a well-formed one-shot motion', () => {
  const result = validateMotion(buildMotion({
    duration: 1,
    curves: [{ id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] }],
  }), { parameters: PARAMETERS });
  assert.equal(result.ok, true, result.errors.join('\n'));
});

test('rejects a parameter that the model does not have', () => {
  const result = validateMotion(buildMotion({
    duration: 1,
    curves: [{ id: 'ParamArmLRotation', keys: [[0, 0], [0.5, 10], [1, 0]] }],
  }), { parameters: PARAMETERS });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /存在しないパラメータ/);
});

test('rejects a key value outside the parameter range', () => {
  const result = validateMotion(buildMotion({
    duration: 1,
    curves: [{ id: 'ParamEyeLOpen', keys: [[0, 1], [0.5, 1.5], [1, 1]] }],
  }), { parameters: PARAMETERS });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /範囲 \[0, 1\] の外/);
});

test('rejects a one-shot motion that does not return to the default', () => {
  const result = validateMotion(buildMotion({
    duration: 1,
    curves: [{ id: 'ParamAngleX', keys: [[0, 0], [1, 10]] }],
  }), { parameters: PARAMETERS });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /最後の値（10）が既定値（0）/);
});

test('rejects a loop whose seam values differ', () => {
  const result = validateMotion(buildMotion({
    duration: 1,
    loop: true,
    curves: [{ id: 'ParamBreath', keys: [[0, 0], [0.5, 1], [1, 0.5]] }],
  }), { parameters: PARAMETERS });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /ループの継ぎ目/);
});

test('detects Meta counts that do not match the curves', () => {
  const motion = buildMotion({
    duration: 1,
    curves: [{ id: 'ParamAngleX', keys: [[0, 0], [1, 0]] }],
  });
  motion.Meta.TotalSegmentCount = 7;
  const result = validateMotion(motion, { parameters: PARAMETERS });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /Meta\.TotalSegmentCount=7/);
});

test('samples the bezier between keys without leaving the range', () => {
  const motion = buildMotion({
    duration: 1,
    curves: [{ id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] }],
  });
  assert.ok(Math.abs(sampleCurve(motion.Curves[0], 0) - 0) < 1e-9);
  assert.ok(Math.abs(sampleCurve(motion.Curves[0], 0.5) - 10) < 1e-9);
  assert.ok(Math.abs(sampleCurve(motion.Curves[0], 1) - 0) < 1e-9);
  const middle = sampleCurve(motion.Curves[0], 0.25);
  assert.ok(middle > 0 && middle < 10, `middle=${middle}`);
});

test('builds a parameter catalog from a PSD2Live structure summary', () => {
  const catalog = catalogFromStructureSummary({
    parameters: [
      { id: 'ParamAngleX', name: '角度 X', min: -45, max: 45, default: 0, consumers: [] },
      { id: 'ParamBreath', name: '呼吸', min: 0, max: 1, default: 0, consumers: [] },
    ],
  });
  assert.deepEqual(catalog, {
    schemaVersion: 1,
    parameters: [
      { id: 'ParamAngleX', min: -45, max: 45, default: 0 },
      { id: 'ParamBreath', min: 0, max: 1, default: 0 },
    ],
  });
});

test('rejects a catalog whose default is outside min/max', () => {
  assert.throws(
    () => normalizeParameters({ parameters: [{ id: 'ParamX', min: 0, max: 1, default: 2 }] }),
    /min <= default <= max/,
  );
});

test('shipped definitions validate against the bundled catalog', () => {
  const catalog = readJson(path.join(PROJECT_ROOT, 'configs', 'live2d-parameters.json'));
  assert.equal(normalizeParameters(catalog).length, 20);
  for (const definition of MOTION_DEFINITIONS) {
    const motion = buildMotion({
      duration: definition.duration,
      curves: definition.curves,
      loop: definition.loop === true,
    });
    const result = validateMotion(motion, { parameters: catalog });
    assert.equal(result.ok, true, `${definition.name}: ${result.errors.join(' / ')}`);
  }
});

test('registers motions into model3.json without dropping other groups', () => {
  const model3 = {
    Version: 3,
    FileReferences: {
      Moc: 'character.moc3',
      Motions: { Idle: [{ File: 'idle.motion3.json', Name: 'idle', FadeInTime: 1, FadeOutTime: 1 }] },
    },
  };
  const next = registerMotions(model3, [
    { File: 'nod.motion3.json', Name: 'うなずき', FadeInTime: 0.4, FadeOutTime: 0.5 },
  ]);
  assert.deepEqual(next.FileReferences.Motions.Action, [
    { File: 'nod.motion3.json', Name: 'うなずき', FadeInTime: 0.4, FadeOutTime: 0.5 },
  ]);
  assert.equal(next.FileReferences.Motions.Idle.length, 1);
  assert.equal(next.FileReferences.Moc, 'character.moc3');
  // 入力は変更しない（呼び出し側のデータを壊さない）。
  assert.equal(model3.FileReferences.Motions.Action, undefined);
});

test('writes motion files and a manifest, and only registers valid motions', () => {
  const outDir = path.join(tempDir(), 'motions');
  const report = writeMotionFiles({
    outDir,
    parameters: PARAMETERS,
    definitions: [
      { name: 'ok', label: 'OK', duration: 1, curves: [{ id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] }] },
      { name: 'bad', label: 'BAD', duration: 1, curves: [{ id: 'ParamAngleX', keys: [[0, 0], [1, 10]] }] },
    ],
  });
  assert.equal(report.ok, false);
  assert.equal(report.validCount, 1);
  assert.equal(report.motionCount, 2);
  assert.equal(report.registration.length, 1);
  assert.equal(report.registration[0].File, 'ok.motion3.json');
  assert.ok(fs.existsSync(path.join(outDir, 'ok.motion3.json')));
  assert.ok(fs.existsSync(path.join(outDir, 'bad.motion3.json')));
  const manifest = readJson(path.join(outDir, 'manifest.json'));
  assert.equal(manifest.motions.find((motion) => motion.name === 'bad').ok, false);
  assert.equal(manifest.model3, null);
});

test('summarizes start/end values and the sampled range per curve', () => {
  const motion = buildMotion({
    duration: 1,
    curves: [{ id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] }],
  });
  const summary = summarizeMotion(motion, { parameters: PARAMETERS, samples: 200 });
  assert.equal(summary.ok, true);
  assert.equal(summary.curveCount, 1);
  assert.equal(summary.duration, 1);
  const [curve] = summary.curves;
  assert.equal(curve.id, 'ParamAngleX');
  assert.equal(curve.keys, 3);
  assert.equal(curve.start, 0);
  assert.equal(curve.end, 0);
  assert.equal(curve.sampledMax, 10);
  assert.equal(curve.min, -45);
  assert.equal(curve.max, 45);
  assert.equal(curve.withinRange, true);
});

test('expands a directory into its motion files only', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'a.motion3.json'), '{}\n');
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{}\n');
  const files = collectMotionFiles([dir]);
  assert.deepEqual(files.map((file) => path.basename(file)), ['a.motion3.json']);
  assert.throws(() => collectMotionFiles([path.join(dir, 'missing')]), /ファイルが見つかりません/);
});

test('motion summary reads a directory and prints a text table', () => {
  const dir = tempDir();
  writeMotionFiles({
    outDir: dir,
    parameters: PARAMETERS,
    definitions: [
      { name: 'ok', duration: 1, curves: [{ id: 'ParamAngleX', keys: [[0, 0], [0.5, 10], [1, 0]] }] },
    ],
  });
  const result = motionCommand(['summary', dir], {});
  assert.equal(result.ok, true);
  assert.equal(result.files.length, 1);
  const text = formatMotionSummary(result);
  assert.match(text, /ok\.motion3\.json/);
  assert.match(text, /ParamAngleX/);
  assert.match(text, /keys= 3/);
  assert.match(text, /range=\[-45, 45\]/);
});

