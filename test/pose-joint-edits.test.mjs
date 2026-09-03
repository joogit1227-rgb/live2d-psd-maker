import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EDITABLE_JOINTS,
  applyJointEdits,
  diffJointEdits,
  normalizeJointEdits,
} from '../src/poseJoints.mjs';

function makeLandmarks() {
  return {
    l_shoulder: { x: 100.0, y: 200.0, confidence: 0.8 },
    r_shoulder: { x: 300.0, y: 205.0, confidence: 0.7 },
    l_elbow: { x: 90.0, y: 350.0, confidence: 0.6 },
    r_elbow: { x: 310.0, y: 355.0, confidence: 0.9 },
    l_wrist: { x: 80.0, y: 500.0, confidence: 0.55 },
    r_wrist: { x: 320.0, y: 505.0, confidence: 0.85 },
    l_hip: { x: 150.0, y: 700.0, confidence: 0.9 },
    r_hip: { x: 250.0, y: 700.0, confidence: 0.9 },
    l_knee: { x: 160.0, y: 900.0, confidence: 0.8 },
    r_knee: { x: 240.0, y: 905.0, confidence: 0.8 },
    l_ankle: { x: 170.0, y: 1100.0, confidence: 0.7 },
    r_ankle: { x: 230.0, y: 1100.0, confidence: 0.75 },
  };
}

test('EDITABLE_JOINTS lists the 12 shoulder/elbow/wrist/hip/knee/ankle joints', () => {
  assert.equal(EDITABLE_JOINTS.length, 12);
  for (const side of ['l_', 'r_']) {
    for (const part of ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle']) {
      assert.ok(EDITABLE_JOINTS.includes(`${side}${part}`), `${side}${part}`);
    }
  }
});

test('normalizeJointEdits accepts editable joints and rounds to 0.1', () => {
  const normalized = normalizeJointEdits({
    r_elbow: { x: 500.04, y: 471.19 },
    l_knee: { x: '161.05', y: '900.0' },
  });
  assert.deepEqual(normalized, {
    r_elbow: { x: 500, y: 471.2 },
    l_knee: { x: 161.1, y: 900 },
  });
});

test('normalizeJointEdits rejects non-editable joint names', () => {
  assert.throws(() => normalizeJointEdits({ nose: { x: 1, y: 2 } }), /Unknown joint: nose/);
  assert.throws(() => normalizeJointEdits({ l_foot: { x: 1, y: 2 } }), /Unknown joint: l_foot/);
});

test('normalizeJointEdits rejects non-numeric coordinates', () => {
  assert.throws(() => normalizeJointEdits({ r_elbow: { x: 'abc', y: 1 } }), /r_elbow needs numeric x\/y/);
  assert.throws(() => normalizeJointEdits({ r_elbow: { x: NaN, y: 1 } }), /r_elbow needs numeric x\/y/);
  assert.throws(() => normalizeJointEdits({ r_elbow: {} }), /r_elbow needs numeric x\/y/);
});

test('diffJointEdits returns only joints whose edit differs from landmarks', () => {
  const landmarks = makeLandmarks();
  const edits = {
    r_elbow: { x: 500, y: 355 }, // changed
    l_hip: { x: 150, y: 700 }, // same as landmarks -> excluded
  };
  assert.deepEqual(diffJointEdits(landmarks, edits), { r_elbow: { x: 500, y: 355 } });
});

test('diffJointEdits keeps edits for joints absent from landmarks', () => {
  const diff = diffJointEdits({ r_elbow: { x: 310, y: 355 } }, { r_knee: { x: 240, y: 905 } });
  assert.deepEqual(diff, { r_knee: { x: 240, y: 905 } });
});

test('diffJointEdits with empty edits returns an empty diff', () => {
  assert.deepEqual(diffJointEdits(makeLandmarks(), {}), {});
});

test('applyJointEdits overrides edited joints with confidence 1.0 and keeps others', () => {
  const landmarks = makeLandmarks();
  const merged = applyJointEdits(landmarks, {
    r_elbow: { x: 500, y: 355 },
    l_knee: { x: 200, y: 920 },
  });
  assert.equal(merged.r_elbow.x, 500);
  assert.equal(merged.r_elbow.y, 355);
  assert.equal(merged.r_elbow.confidence, 1.0, 'edited joint is manually confirmed');
  assert.equal(merged.l_knee.confidence, 1.0);
  // 編集していない関節は元の値・confidence を保持。
  assert.equal(merged.r_wrist.confidence, 0.85);
  assert.equal(merged.l_shoulder.x, 100);
  assert.equal(merged.r_knee.confidence, 0.8, 'untouched joint keeps its confidence');
  // 入力は変更しない（イミュータブル）。
  assert.equal(landmarks.r_elbow.x, 310);
});

test('applyJointEdits adds edited joints that are missing from landmarks', () => {
  const merged = applyJointEdits({ l_elbow: { x: 90, y: 350, confidence: 0.6 } }, {
    l_shoulder: { x: 100, y: 200 },
  });
  assert.deepEqual(merged.l_shoulder, { x: 100, y: 200, confidence: 1.0 });
});
