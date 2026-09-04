import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyPoseOverrides,
  expandPoseContract,
  resolvePoseContract,
} from '../src/psd.mjs';
import { loadLayerContract } from '../src/utils.mjs';

function makeCandidate(target, quality = 'accepted') {
  const [part, side] = target.split('_');
  return {
    target,
    part,
    parent: null,
    quality,
    characterSide: side,
    imageSide: side,
    pixels: 100,
  };
}

function makeRig(acceptedTargets) {
  return { candidates: acceptedTargets.map((target) => makeCandidate(target)) };
}

const contract = loadLayerContract();
const targetsOf = (layers) => layers.map((entry) => entry.target);

test('expandPoseContract keeps coarse LegL/LegR when leg candidates are not accepted', () => {
  // 腕のみ accepted（脚の細分化候補なし）→ 脚は LegL/LegR（legwear 粗い脚）を維持。
  const rig = makeRig([
    'UpperArm_L', 'Forearm_L', 'Hand_L',
    'UpperArm_R', 'Forearm_R', 'Hand_R',
  ]);
  const { layers } = expandPoseContract(contract, rig);
  const targets = targetsOf(layers);
  assert.ok(targets.includes('LegL'), 'LegL coarse entry kept');
  assert.ok(targets.includes('LegR'), 'LegR coarse entry kept');
  assert.ok(!targets.includes('Thigh_L'), 'no subdivided leg when not accepted');
  // Arm は accepted → 細分化へ置換されていること（従来挙動を維持）。
  assert.ok(targets.includes('UpperArm_L'));
  assert.ok(!targets.includes('ArmL'));
});

test('expandPoseContract substitutes subdivided legs when Thigh+LowerLeg accepted', () => {
  // 脚の細分化は「太もも+すね」accepted で利用可。Foot は無くても良い。
  const rig = makeRig(['Thigh_L', 'LowerLeg_L', 'Thigh_R', 'LowerLeg_R']);
  const { layers } = expandPoseContract(contract, rig);
  const targets = targetsOf(layers);
  assert.ok(targets.includes('Thigh_L') && targets.includes('LowerLeg_L'));
  assert.ok(targets.includes('Thigh_R') && targets.includes('LowerLeg_R'));
  assert.ok(!targets.includes('LegL') && !targets.includes('LegR'));
  assert.ok(!targets.includes('Foot_L'), 'Foot is optional and absent stays absent');
});

test('expandPoseContract adds accepted Foot entries', () => {
  const rig = makeRig(['Thigh_L', 'LowerLeg_L', 'Foot_L']);
  const { layers } = expandPoseContract(contract, rig);
  assert.ok(targetsOf(layers).includes('Foot_L'));
});

test('applyPoseOverrides coarse demotes accepted leg parts', () => {
  const rig = makeRig(['Thigh_L', 'LowerLeg_L', 'Foot_L']);
  const { manifest, refused } = applyPoseOverrides(rig, { LegL: 'coarse' });
  assert.deepEqual(refused, []);
  const quality = (target) => manifest.candidates.find((c) => c.target === target)?.quality;
  assert.equal(quality('Thigh_L'), 'ambiguous');
  assert.equal(quality('LowerLeg_L'), 'ambiguous');
  assert.equal(quality('Foot_L'), 'ambiguous');
});

test('applyPoseOverrides rejects subdivided leg when a core part is missing', () => {
  const rig = makeRig(['Thigh_L']); // LowerLeg 欠落
  const { refused } = applyPoseOverrides(rig, { LegL: 'subdivided' });
  assert.deepEqual(refused, ['LegL']);
});

test('applyPoseOverrides accepts subdivided leg with Thigh+LowerLeg only (Foot optional)', () => {
  const rig = makeRig(['Thigh_L', 'LowerLeg_L']); // Foot なし
  const { refused } = applyPoseOverrides(rig, { LegL: 'subdivided' });
  assert.deepEqual(refused, []);
});

test('resolvePoseContract honours LegL coarse override and keeps the other side subdivided', () => {
  const rig = makeRig(['Thigh_L', 'LowerLeg_L', 'Thigh_R', 'LowerLeg_R']);
  const resolved = resolvePoseContract(contract, rig, { LegL: 'coarse' });
  const targets = targetsOf(resolved.layers);
  assert.ok(targets.includes('LegL'), 'LegL coarse kept after override');
  assert.ok(!targets.includes('Thigh_L'), 'Thigh_L removed after coarse override');
  assert.ok(!targets.includes('LowerLeg_L'), 'LowerLeg_L removed after coarse override');
  assert.ok(targets.includes('Thigh_R'), 'opposite side unaffected');
  assert.ok(!targets.includes('LegR'), 'opposite side stays subdivided');
});

test('expandPoseContract inserts Shoulder/Elbow/Knee when accepted, in chain order', () => {
  const rig = makeRig([
    'Shoulder_L', 'UpperArm_L', 'Elbow_L', 'Forearm_L', 'Hand_L',
    'Thigh_L', 'Knee_L', 'LowerLeg_L', 'Foot_L',
  ]);
  const { layers } = expandPoseContract(contract, rig);
  const targets = targetsOf(layers);
  const idx = (name) => targets.indexOf(name);
  assert.ok(targets.includes('Shoulder_L'), 'Shoulder_L present');
  assert.ok(targets.includes('Elbow_L'), 'Elbow_L present');
  assert.ok(targets.includes('Knee_L'), 'Knee_L present');
  // 腕: Shoulder -> UpperArm -> Elbow -> Forearm -> Hand
  assert.ok(idx('Shoulder_L') >= 0 && idx('Shoulder_L') < idx('UpperArm_L'));
  assert.ok(idx('UpperArm_L') < idx('Elbow_L'));
  assert.ok(idx('Elbow_L') < idx('Forearm_L'));
  assert.ok(idx('Forearm_L') < idx('Hand_L'));
  // 脚: Thigh -> Knee -> LowerLeg -> Foot
  assert.ok(idx('Thigh_L') < idx('Knee_L'));
  assert.ok(idx('Knee_L') < idx('LowerLeg_L'));
  assert.ok(idx('LowerLeg_L') < idx('Foot_L'));
  assert.ok(!targets.includes('ArmL') && !targets.includes('LegL'), 'coarse replaced');
});

test('expandPoseContract falls back to 3-part limb when Shoulder/Elbow/Knee absent', () => {
  const rig = makeRig(['UpperArm_L', 'Forearm_L', 'Hand_L', 'Thigh_L', 'LowerLeg_L', 'Foot_L']);
  const { layers } = expandPoseContract(contract, rig);
  const targets = targetsOf(layers);
  assert.ok(!targets.includes('Shoulder_L'), 'no Shoulder when not accepted');
  assert.ok(!targets.includes('Elbow_L'), 'no Elbow when not accepted');
  assert.ok(!targets.includes('Knee_L'), 'no Knee when not accepted');
  assert.ok(targets.includes('UpperArm_L') && targets.includes('Forearm_L') && targets.includes('Hand_L'));
  assert.ok(targets.includes('Thigh_L') && targets.includes('LowerLeg_L') && targets.includes('Foot_L'));
});
