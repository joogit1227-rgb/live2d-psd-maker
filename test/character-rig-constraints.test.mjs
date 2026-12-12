import assert from 'node:assert/strict';
import test from 'node:test';
import { closestLimitedPose, limitedRotation, validLimit, withinLimit } from '../character-rig/phase5/poseConstraints.mjs';
import { solveTwoBone } from '../character-rig/phase5/ik.mjs';
import { chainPoints, ikChains } from '../character-rig/phase5/ik.mjs';
import { changeTrialPose, distalBone, pelvisControl, poseWorld, resolvePose } from '../character-rig/phase5/posePins.mjs';
import { humanTemplate, makeBone, restGeometry } from '../character-rig/phase4/rig.mjs';
import { editProject, newProject, parseProject, serializeProject, runtimeCharacter, undo } from '../character-rig/phase2a/project.mjs';

const limit = (minDeg, maxDeg) => ({ enabled: true, minDeg, maxDeg });
const rad = Math.PI / 180;
const close = (a, b, epsilon = 1e-7) => assert.ok(Math.abs(a - b) <= epsilon, a + ' != ' + b);
const endpoint = (input, x, y) => {
  const a = (input.firstWorldRest + x) * rad;
  const b = a + (input.secondRest + y) * rad;
  return [input.base[0] + input.lengths[0] * Math.cos(a) + input.lengths[1] * Math.cos(b),
    input.base[1] + input.lengths[0] * Math.sin(a) + input.lengths[1] * Math.sin(b)];
};
const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

test('rotation ranges cross the canonical angle boundary and retain imported angles', () => {
  assert.equal(validLimit(limit(170, 190)), true);
  assert.equal(validLimit(limit(170, 169)), false);
  assert.equal(validLimit(limit(-181, 10)), false);
  assert.equal(validLimit(limit(0, Infinity)), false);
  assert.equal(withinLimit(-175, limit(170, 190)), true);
  assert.equal(limitedRotation(-175, limit(170, 190)), 185);
  assert.equal(limitedRotation(-165, limit(170, 190)), 190);
});

function poseFixture() {
  const canvas = { width: 550, height: 640 };
  const bones = [...humanTemplate(canvas), makeBone(canvas, { start: [3, 3], end: [18, 3] })];
  const rightShin = bones.find(bone => bone.roleId === 'shin.right');
  const rightToe = bones.find(bone => bone.roleId === 'toe.right');
  rightShin.length += 9;
  rightToe.x += 9;
  const project = editProject(newProject(), state => Object.assign(state, { canvas, bones, trialPose: [] }));
  const geometry = restGeometry(project.present), all = ikChains(geometry);
  const root = pelvisControl(geometry.graph, geometry.world).root;
  return { project, geometry, all, root };
}

function pinnedProject(fixture, choose) {
  const { project, geometry, all } = fixture;
  return editProject(project, state => {
    state.ikPins = Object.fromEntries(all.filter(choose).map(chain => {
      const distal = distalBone(chain, geometry);
      return [chain.key, { upperId: chain.a.id, lowerId: chain.b.id,
        point: chainPoints(chain, geometry.world).end,
        angle: { boneId: distal.id, worldDeg: geometry.world.get(distal.id).angle / rad } }];
    }));
  });
}

test('asymmetric limbs hold their pins during repeated root movements and leave a second root alone', () => {
  const fixture = poseFixture();
  const { geometry, all, root } = fixture;
  for (const choose of [chain => chain.key === 'rightLeg', chain => chain.key.endsWith('Leg'), () => true]) {
    const { present } = pinnedProject(fixture, choose);
    let state = present, before = geometry.world;
    for (let i = 0; i < 20; i++) {
      const trialPose = changeTrialPose(state, root.id, { dx: 6 * Math.sin(i), dy: 22 + i % 4 });
      const result = resolvePose({ ...state, trialPose }, geometry, all, before);
      for (const chain of all.filter(choose)) {
        const pin = present.ikPins[chain.key];
        close(distance(chainPoints(chain, result.world).end, pin.point), 0, 1e-6);
        const pose = result.world.get(pin.angle.boneId);
        close(Math.sin(pose.angle - pin.angle.worldDeg * rad), 0, 1e-8);
        close(Math.cos(pose.angle - pin.angle.worldDeg * rad), 1, 1e-8);
      }
      const independent = present.bones.at(-1).id;
      assert.deepEqual(result.world.get(independent), geometry.world.get(independent));
      before = result.world;
      state = { ...state, trialPose: result.trialPose, ikBends: result.ikBends };
    }
    const beyond = { ...state, trialPose: changeTrialPose(state, root.id, { dx: 5000 }) };
    assert.throws(() => resolvePose(beyond, geometry, all, before), /位置を保てません/);
    assert.deepEqual(state.ikPins, present.ikPins);
  }
});

test('pins reject a conflicting direct FK angle, survive v3 and are released with undo when the rig changes', async () => {
  const fixture = poseFixture();
  const { geometry, all } = fixture;
  const project = pinnedProject(fixture, chain => chain.key.endsWith('Leg'));
  const left = all.find(chain => chain.key === 'leftLeg');
  const { present } = project;
  const fk = { ...present, trialPose: changeTrialPose(present, left.a.id, { rotationDeg: 60 }) };
  assert.throws(() => resolvePose(fk, geometry, all, geometry.world, { fkId: left.a.id }), /位置を保てません|角度/);
  assert.deepEqual(await parseProject(serializeProject(project)), project);
  assert.equal(Object.hasOwn(runtimeCharacter(project, []), 'ikPins'), false);
  const changed = editProject(project, state => { delete state.bones.find(bone => bone.id === left.a.id).roleId; });
  assert.equal(changed.present.ikPins.leftLeg, undefined);
  assert.deepEqual(changed.present.ikPins.rightLeg, present.ikPins.rightLeg);
  assert.deepEqual(undo(changed).present.ikPins, present.ikPins);
  const angleOnly = structuredClone(present);
  delete angleOnly.ikPins.leftLeg.point;
  const trialPose = changeTrialPose(angleOnly, left.a.id, { rotationDeg: 12 });
  const world = poseWorld({ ...angleOnly, trialPose }, geometry.graph);
  const distal = distalBone(left, geometry);
  const result = resolvePose({ ...angleOnly, trialPose }, geometry, all, geometry.world, { fkId: left.a.id });
  close(result.world.get(distal.id).angle, geometry.world.get(distal.id).angle);
  assert.notDeepEqual(result.world.get(distal.id), world.get(distal.id));
});

test('a distal limit and a locked descendant cannot be bypassed by a pose transaction', async () => {
  const fixture = poseFixture();
  const { geometry, all, root } = fixture;
  const project = pinnedProject(fixture, chain => chain.key === 'leftLeg');
  const left = all.find(chain => chain.key === 'leftLeg');
  const distal = distalBone(left, geometry);
  const fixed = structuredClone(project.present);
  fixed.poseLimits = { [distal.id]: limit(0, 0) };
  fixed.ikPins.leftLeg.angle.worldDeg += 25;
  assert.throws(() => resolvePose(fixed, geometry, all, geometry.world), /角度と回転範囲/);
  const locked = structuredClone(project.present);
  locked.bones.find(bone => bone.roleId === 'head').locked = true;
  locked.trialPose = changeTrialPose(locked, root.id, { dy: 12 });
  assert.throws(() => resolvePose(locked, restGeometry(locked), ikChains(restGeometry(locked)), geometry.world), /ロック/);
  const invalid = structuredClone(project);
  delete invalid.present.ikPins.leftLeg.angle.boneId;
  assert.throws(() => serializeProject(invalid), /固定情報/);
});

test('constrained IK projects onto a circular edge and honors intersections and straight poses', () => {
  const input = { base: [0, 0], target: [15, 15], lengths: [10, 10], firstWorldRest: 0, secondRest: 0,
    limits: [limit(0, 0), limit(0, 90)], bend: 1, reference: [0, 0] };
  const projected = closestLimitedPose(input);
  close(projected.rotations[1], Math.atan2(15, 5) / rad);
  close(projected.error, Math.hypot(5, 15) - 10);
  assert.ok(projected.error < distance(endpoint(input, 0, 45), input.target));
  assert.deepEqual(closestLimitedPose({ ...input, sumLimit: [20, 30] }).rotations, [0, 30]);
  close(closestLimitedPose({ ...input, target: [20, 0] }).error, 0);
  const fold = closestLimitedPose({ ...input, target: [0, 0], limits: [limit(-60, 60), limit(180, 180)], reference: [12, 180] });
  close(fold.error, 0);
  close(fold.rotations[0], 12);
});

test('analytic constrained IK is no worse than an independent dense scan of asymmetric domains', () => {
  const angleIn = (angle, min, max) => [-720, -360, 0, 360, 720].some(turn => angle + turn >= min && angle + turn <= max);
  for (const bend of [-1, 1]) for (let i = 0; i < 8; i++) {
    const input = { base: [7, -13], target: [70 * Math.cos(i), 65 * Math.sin(i)], lengths: [41, 29],
      firstWorldRest: 33, secondRest: -28, limits: [i % 2 ? limit(153, 233) : limit(-72, 58), limit(-84, 108)],
      sumLimit: i % 3 ? [-110, 76] : undefined, bend, reference: [0, 0] };
    let sampled = Infinity;
    for (let x = -180; x <= 180; x += 1) {
      if (!angleIn(x, input.limits[0].minDeg, input.limits[0].maxDeg)) continue;
      for (let y = -180; y <= 180; y += 1) {
        if (y < -84 || y > 108 || Math.sin((y - 28) * rad) * bend < -1e-9 ||
            (input.sumLimit && !angleIn(x + y, ...input.sumLimit))) continue;
        sampled = Math.min(sampled, distance(endpoint(input, x, y), input.target));
      }
    }
    const analytic = solveTwoBone({ ...input, joint: [48, -13], end: [77, -13] });
    const [upper, lower] = analytic.angles;
    const result = closestLimitedPose({ ...input, ideal: [upper / rad - input.firstWorldRest,
      (lower - upper) / rad - input.secondRest] });
    assert.ok(Number.isFinite(sampled) && result, JSON.stringify(input));
    assert.ok(result.error <= sampled + 1e-7, JSON.stringify({ sampled, result }));
    assert.ok(result.rotations.every((value, index) => withinLimit(value, input.limits[index])));
  }
});
