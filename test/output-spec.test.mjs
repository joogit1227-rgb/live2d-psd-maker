import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { PROJECT_ROOT } from '../src/utils.mjs';
import { validateInstance } from './schema-validator.mjs';

const schemaPath = (name) => path.join(PROJECT_ROOT, 'configs', 'schemas', name);
const readSchema = (name) => JSON.parse(fs.readFileSync(schemaPath(name), 'utf8'));

const rigSchema = readSchema('rig-manifest.schema.json');
const landmarksSchema = readSchema('pose-landmarks.schema.json');
const jointEditsSchema = readSchema('joint-edits.schema.json');

// ---- 本番出力を模した合成フィクスチャ ----

const PARENT_OF = {
  UpperArm: null, Forearm: 'UpperArm', Hand: 'Forearm',
  Thigh: null, LowerLeg: 'Thigh', Foot: 'LowerLeg',
};

function candidate(part, charSide, quality, pixels, sourceLayer) {
  const parentPart = PARENT_OF[part];
  return {
    target: `${part}_${charSide}`,
    part,
    parent: parentPart ? `${parentPart}_${charSide}` : null,
    sourceLayer,
    characterSide: charSide,
    imageSide: charSide === 'L' ? 'R' : 'L',
    quality,
    pixels,
  };
}

function fixtureRig() {
  const acceptedArm = ['UpperArm', 'Forearm', 'Hand'].map((part, index) =>
    candidate(part, 'R', 'accepted', 12000 - index * 3000, 'handwear.png'));
  const ambiguousArm = ['UpperArm', 'Forearm', 'Hand'].map((part) =>
    candidate(part, 'L', 'ambiguous', 0, 'handwear.png'));
  const legs = [
    candidate('Thigh', 'R', 'accepted', 19000, 'legwear.png'),
    candidate('LowerLeg', 'R', 'accepted', 16000, 'legwear.png'),
    candidate('Thigh', 'L', 'accepted', 18500, 'legwear.png'),
    candidate('LowerLeg', 'L', 'accepted', 15500, 'legwear.png'),
  ];
  const feet = [
    candidate('Foot', 'R', 'unavailable', 0, 'footwear.png'),
    candidate('Foot', 'L', 'accepted', 4000, 'footwear.png'),
  ];
  return {
    schemaVersion: 1,
    jobId: 'synthetic-job',
    poseModel: 'dw-ll_ucoco_384.onnx',
    conf_threshold: 0.5,
    overlap_px: 40,
    characterFacing: 'front',
    leftAsCharacterLeft: true,
    candidates: [...acceptedArm, ...ambiguousArm, ...legs, ...feet],
  };
}

function fixtureLandmarks() {
  const names = [
    'nose', 'l_eye', 'r_eye', 'l_ear', 'r_ear',
    'l_shoulder', 'r_shoulder', 'l_elbow', 'r_elbow', 'l_wrist', 'r_wrist',
    'l_hip', 'r_hip', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle',
  ];
  const joints = {};
  names.forEach((name, index) => {
    // 編集済み（confidence=1.0）関節を1つ含む本番状態を模す。
    const edited = name === 'r_elbow';
    joints[name] = { x: 500 + index, y: 300 + index, confidence: edited ? 1.0 : 0.6 + (index % 4) * 0.1 };
  });
  return { schemaVersion: 1, model: 'dw-ll_ucoco_384.onnx', imageWidth: 1280, joints };
}

function fixtureJointEdits() {
  return { schemaVersion: 1, joints: { r_elbow: { x: 500, y: 471.1 } } };
}

const noErrors = (fixture, schema) => assert.deepEqual(validateInstance(fixture, schema), []);

test('rig-manifest fixture (parent chain + mixed qualities) conforms to schema', () => {
  noErrors(fixtureRig(), rigSchema);
});

test('pose-landmarks fixture (all COCO joints + edited confidence=1.0) conforms to schema', () => {
  noErrors(fixtureLandmarks(), landmarksSchema);
});

test('joint-edits fixture conforms to schema', () => {
  noErrors(fixtureJointEdits(), jointEditsSchema);
});

test('rig-manifest schema rejects an unknown quality value', () => {
  const rig = fixtureRig();
  rig.candidates[0].quality = 'maybe';
  const errors = validateInstance(rig, rigSchema);
  assert.ok(errors.some((error) => error.includes('quality') && error.includes('enum')), errors.join('\n'));
});

test('rig-manifest schema rejects unknown candidate fields and bad target names', () => {
  const rig = fixtureRig();
  rig.candidates[0].unexpectedField = true;
  assert.ok(validateInstance(rig, rigSchema).some((error) => error.includes('unexpected property "unexpectedField"')));

  const rig2 = fixtureRig();
  rig2.candidates[0].target = 'Wrist_R';
  assert.ok(validateInstance(rig2, rigSchema).some((error) => error.includes('does not match')));
});

test('pose-landmarks schema rejects an unknown joint name and a missing y', () => {
  const landmarks = fixtureLandmarks();
  landmarks.joints.l_finger = { x: 1, y: 2 };
  const nameErrors = validateInstance(landmarks, landmarksSchema);
  assert.ok(nameErrors.some((error) => error.includes('does not match')), nameErrors.join('\n'));

  const landmarks2 = fixtureLandmarks();
  delete landmarks2.joints.r_hip.y;
  const missingY = validateInstance(landmarks2, landmarksSchema);
  assert.ok(missingY.some((error) => error.includes('missing required property "y"')), missingY.join('\n'));
});

test('joint-edits schema rejects a non-editable joint and extra fields', () => {
  const edits = fixtureJointEdits();
  edits.joints.nose = { x: 1, y: 2 };
  const nameErrors = validateInstance(edits, jointEditsSchema);
  assert.ok(nameErrors.some((error) => error.includes('does not match')), nameErrors.join('\n'));

  const edits2 = fixtureJointEdits();
  edits2.joints.r_elbow.confidence = 1.0; // joint-edits は位置のみ（confidence を持たない）
  assert.ok(validateInstance(edits2, jointEditsSchema).some((error) => error.includes('unexpected property "confidence"')));
});

test('real configs/schemas stay within the supported keyword subset', () => {
  // validateInstance は未対応キーワードを含むスキーマで throw する。
  // 正しいフィクスチャが空エラーになることでも「実スキーマとテストの非対応」を担保する。
  assert.deepEqual(validateInstance(fixtureRig(), rigSchema), []);
  assert.deepEqual(validateInstance(fixtureLandmarks(), landmarksSchema), []);
  assert.deepEqual(validateInstance(fixtureJointEdits(), jointEditsSchema), []);
});
