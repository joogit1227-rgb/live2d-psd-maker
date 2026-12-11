import assert from 'node:assert/strict';
import test from 'node:test';
import { editProject, newProject, parseProject, redo, runtimeCharacter, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { evaluateBones, humanTemplate, jointKey, makeBone, mapPoint, poseEntries, restGeometry,
  transformPartBetween } from '../character-rig/phase4/rig.mjs';
import { humanTemplateLinks } from '../character-rig/phase4/fitHumanTemplate.mjs';
import { bendDirection, chainPoints, ikChains, ikTolerance, poseWithIk, solveTwoBone } from '../character-rig/phase5/ik.mjs';

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const near = (a, b) => assert.ok(distance(a, b) <= ikTolerance, a + ' != ' + b);
const nearScalar = (a, b) => assert.ok(Math.abs(a - b) <= ikTolerance, a + ' != ' + b);
const template = () => {
  const canvas = { width: 740, height: 950 };
  return { canvas, bones: humanTemplate(canvas), trialPose: [], parts: [] };
};
const chainFor = (geometry, key = 'leftArm') => ikChains(geometry).find(chain => chain.key === key);
const setupSolver = (lengths = [50, 50], target = [50, 0]) => ({
  base: [0, 0], joint: [lengths[0], 0], end: [lengths[0] + lengths[1], 0], lengths, target, bend: 1,
});
function assertLengths(result, base, [first, second]) {
  nearScalar(distance(base, result.middle), first);
  nearScalar(distance(result.middle, result.reached), second);
  assert.ok([...result.angles, ...result.middle, ...result.reached].every(Number.isFinite));
}

test('IK solves either elbow branch and clamps inner and outer reach', () => {
  for (const lengths of [[70, 40], [40, 70], [50, 50]]) {
    const [first, second] = lengths;
    for (const target of [[43, 27], [first + second, 0], [150, 0], [Math.abs(first - second), 0], [12, 0], [0, 0]]) {
      for (const bend of [1, -1]) {
        const input = { ...setupSolver(lengths, target), bend };
        const result = solveTwoBone(input);
        const radius = distance(target, input.base);
        const expectedRadius = Math.min(first + second, Math.max(Math.abs(first - second), radius));
        assertLengths(result, input.base, lengths);
        nearScalar(distance(result.reached, input.base), expectedRadius);
        assert.equal(result.reachable, radius === expectedRadius);
        if (result.reachable) near(result.reached, target);
        const actualBend = bendDirection(input.base, result.middle, result.reached);
        if (actualBend) assert.equal(actualBend, bend);
      }
    }
  }
});

test('IK keeps its side on repeated extension, then follows continuously through an equal-length fold', () => {
  const input = setupSolver();
  let previous;
  for (const x of [85, 99.5, 100, 105, 100, 99.5, 99, 104, 98]) {
    previous = solveTwoBone({ ...input, target: [x, 0], previous });
    assert.equal(previous.bend, 1);
    assertLengths(previous, input.base, input.lengths);
    if (x < 100) assert.ok(previous.middle[1] < 0);
  }
  previous = undefined;
  for (const x of [1, 0.3, 0, -0.3, -1]) {
    const next = solveTwoBone({ ...input, target: [x, 0.02 * Math.abs(x)], bend: previous?.bend ?? 1, previous });
    if (previous) assert.ok(distance(previous.middle, next.middle) < 3);
    assertLengths(next, input.base, input.lengths);
    previous = next;
  }
  assert.equal(previous.bend, -1);
  assert.equal(bendDirection(input.base, previous.middle, previous.reached), previous.bend);
});

test('unequal lengths keep the inner boundary and avoid an abrupt change of heading at the origin', () => {
  for (const lengths of [[70, 40], [40, 70]]) {
    const input = setupSolver(lengths);
    let previous;
    for (const x of [3, 1, 0, -1, -2, -3, -4]) {
      const next = solveTwoBone({ ...input, target: [x, 0], previous });
      if (previous) assert.ok(distance(previous.middle, next.middle) < 30);
      assertLengths(next, input.base, lengths);
      assert.equal(next.bend, 1);
      assert.equal(next.reachable, false);
      previous = next;
    }
  }
});

test('IK rejects zero and short bones, nonfinite coordinates and invalid branches', () => {
  const input = setupSolver();
  for (const overrides of [{ lengths: [0, 10] }, { lengths: [1e-8, 10] }, { lengths: [Infinity, 10] },
    { target: [NaN, 1] }, { end: [Infinity, 1] }, { target: null }, { bend: 0 }]) {
    assert.throws(() => solveTwoBone({ ...input, ...overrides }), /位置または長さ/);
  }
});

test('all four IK chains solve through FK with parent rotation, asymmetry and distal part binding', () => {
  const state = template();
  const leftLower = state.bones.find(bone => bone.roleId === 'forearm.left');
  const hand = state.bones.find(bone => bone.roleId === 'hand.left');
  leftLower.length += 15;
  leftLower.rotationDeg += 360 * 1e10;
  hand.x += 15;
  state.jointLinks = humanTemplateLinks(state.bones);
  const graph = restGeometry(state).graph;
  state.trialPose = [{ boneId: graph.ordered[0].id, rotationDeg: 27, dx: 22, dy: -31 }];
  const geometry = restGeometry(state);
  const world = evaluateBones(graph, poseEntries(graph, state.trialPose));
  for (const chain of ikChains(geometry)) {
    assert.equal(chain.reason, '');
    const points = chainPoints(chain, world);
    const target = [points.base[0] + (chain.a.length + chain.b.length) / 2, points.base[1] - 7];
    const distal = graph.children.get(chain.b.id)[0];
    const before = structuredClone(state);
    const result = poseWithIk(state, chain, geometry, world, target);
    const actual = chainPoints(chain, result.world);
    near(actual.base, points.base);
    near(actual.end, target);
    near(actual.joint, result.solution.middle);
    nearScalar(distance(actual.base, actual.joint), chain.a.length);
    nearScalar(distance(actual.joint, actual.end), chain.b.length);
    assert.deepEqual(result.trialPose[0], state.trialPose[0]);
    for (const id of world.keys()) if (!chain.affected.has(id)) assert.deepEqual(result.world.get(id), world.get(id));
    const distalWorld = result.world.get(distal.id);
    near([distalWorld.x, distalWorld.y], actual.end);
    const binding = { x: geometry.world.get(distal.id).x, y: geometry.world.get(distal.id).y,
      transform: { rotationDeg: 23, scaleX: 1.7, scaleY: 0.8, flipX: true } };
    const placed = transformPartBetween(binding, geometry.world.get(distal.id), distalWorld);
    near([placed.x, placed.y], actual.end);
    assert.deepEqual({ ...placed.transform, rotationDeg: 23 }, binding.transform);
    assert.deepEqual(state, before);
  }
});

test('IK disables invalid chains and rejects edits that would separate a shared joint', () => {
  const state = template();
  const lower = state.bones.find(bone => bone.roleId === 'forearm.left');
  const originalRole = lower.roleId;
  delete lower.roleId;
  assert.match(chainFor(restGeometry(state)).reason, /揃っていません/);
  lower.roleId = originalRole;
  lower.locked = true;
  assert.match(chainFor(restGeometry(state)).reason, /ロック/);
  lower.locked = false;
  const foot = state.bones.find(bone => bone.roleId === 'toe.right');
  foot.locked = true;
  assert.match(chainFor(restGeometry(state), 'rightLeg').reason, /ロック/);
  const geometry = restGeometry(state);
  const points = chainPoints(chainFor(geometry), geometry.world);
  state.bones.push(makeBone(state.canvas, { start: points.end, end: [points.end[0] + 10, points.end[1]] }));
  state.jointLinks = humanTemplateLinks(state.bones);
  state.jointLinks.find(group => group.includes(jointKey(lower.id, 'end')))
    .push(jointKey(state.bones.at(-1).id, 'start'));
  const linked = restGeometry(state);
  assert.throws(() => poseWithIk(state, chainFor(linked), linked, linked.world, points.base), /関節が離れる/);
  state.jointLinks = [];
  assert.match(chainFor(restGeometry(state)).reason, /つながっていません/);
});

test('v3 stores pose and optional bends in history but exports the existing rigidFk shape', async () => {
  const project = editProject(newProject(), state => Object.assign(state, template()));
  const state = project.present, geometry = restGeometry(state), chain = chainFor(geometry);
  const points = chainPoints(chain, geometry.world);
  const target = mapPoint(geometry.world.get(chain.a.id), chain.a.length + chain.b.length, 0);
  const entry = ({ ikBends, trialPose }) => ({ ikBends, trialPose });
  const extended = editProject(project, next => Object.assign(next, entry(
    poseWithIk(state, chain, geometry, geometry.world, target))));
  const world = evaluateBones(geometry.graph, poseEntries(geometry.graph, extended.present.trialPose));
  const flipped = editProject(extended, next => Object.assign(next, entry(
    poseWithIk(extended.present, chain, geometry, world, target, { flip: true }))));
  assert.deepEqual(extended.present.trialPose, flipped.present.trialPose);
  assert.equal(flipped.present.ikBends.leftArm.direction, -extended.present.ikBends.leftArm.direction);
  assert.deepEqual(undo(flipped).present, extended.present);
  assert.deepEqual(redo(undo(flipped)).present, flipped.present);
  assert.deepEqual(await parseProject(serializeProject(flipped)), flipped);
  const runtime = runtimeCharacter(flipped, []);
  assert.deepEqual(runtime.requiredFeatures, ['bones', 'rigidFk']);
  assert.equal(runtime.schemaVersion, 1);
  assert.equal(Object.hasOwn(runtime, 'ikBends'), false);
  assert.deepEqual(runtime.trialPose, flipped.present.trialPose);
  assert.equal((await parseProject(serializeProject(project))).present.ikBends, undefined);
  const changed = editProject(flipped, next => {
    delete next.bones.find(bone => bone.id === chain.a.id).roleId;
  });
  assert.equal(changed.present.ikBends, undefined);
  assert.deepEqual((await parseProject(serializeProject(changed))).past.at(-1).ikBends, flipped.present.ikBends);
  near(chainPoints(chain, world).base, points.base);
});

test('an exact fold can be flipped and reset without disturbing another limb', () => {
  const state = template();
  const upper = state.bones.find(bone => bone.roleId === 'upperArm.left');
  const lower = state.bones.find(bone => bone.roleId === 'forearm.left');
  const hand = state.bones.find(bone => bone.roleId === 'hand.left');
  const other = state.bones.find(bone => bone.roleId === 'upperArm.right');
  lower.length = hand.x = upper.length;
  hand.y = 0;
  state.trialPose = [{ boneId: other.id, rotationDeg: 20 }];
  const geometry = restGeometry(state), chain = chainFor(geometry);
  const world = evaluateBones(geometry.graph, poseEntries(geometry.graph, state.trialPose));
  const { base } = chainPoints(chain, world);
  const fold = poseWithIk(state, chain, geometry, world, base);
  near(chainPoints(chain, fold.world).end, base);
  const folded = { ...state, trialPose: fold.trialPose, ikBends: fold.ikBends };
  const flip = poseWithIk(folded, chain, geometry, fold.world, base, { flip: true });
  assert.deepEqual(flip.trialPose, folded.trialPose);
  assert.equal(flip.ikBends.leftArm.direction, -fold.ikBends.leftArm.direction);
  const reset = poseWithIk(folded, chain, geometry, fold.world, base, { reset: true });
  assert.deepEqual(reset.trialPose, state.trialPose);
  assert.equal(reset.ikBends, undefined);
  near(chainPoints(chain, reset.world).end, chainPoints(chain, world).end);
});
