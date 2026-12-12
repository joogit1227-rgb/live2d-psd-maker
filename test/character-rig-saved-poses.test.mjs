import assert from 'node:assert/strict';
import test from 'node:test';
import { editProject, newProject, parseProject, redo, runtimeCharacter, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { evaluateBones, humanTemplate, poseEntries, restGeometry } from '../character-rig/phase4/rig.mjs';
import { applyExactPose, copyLimbPose, identifyPoseRig, loadPoseJson, mirrorWholePose, poseIncompatibility,
  poseJson, resetPoseRegion, snapshotPose } from '../character-rig/phase5/savedPoses.mjs';
import { posePresets, presetPose } from '../character-rig/phase5/posePresets.mjs';

const human = () => {
  const canvas = { width: 500, height: 640 };
  const bones = humanTemplate(canvas);
  return { canvas, bones, trialPose: [], parts: [] };
};
const role = (state, name) => state.bones.find(bone => bone.roleId === name);

test('v3 pose versions are independent and shared across history, with identical names and stale rig records', async () => {
  let project = editProject(newProject(), state => Object.assign(state, human()));
  const arm = role(project.present, 'upperArm.left');
  project = editProject(project, state => { state.trialPose = [{ boneId: arm.id, rotationDeg: 10 }]; });
  const signature = await identifyPoseRig(project.present);
  const first = snapshotPose(project.present, signature, '試験');
  project = editProject(project, state => { state.savedPoses = ['first']; }, [], {}, { first });
  project = editProject(project, state => { state.trialPose[0].rotationDeg = 20; });
  const second = snapshotPose(project.present, signature, '試験');
  project = editProject(project, state => { state.savedPoses.push('second'); }, [], {}, { ...project.savedPoseRecords, second });
  assert.equal(project.savedPoseRecords.first.trialPose[0].rotationDeg, 10);
  assert.notEqual(first.id, second.id);
  const deleted = editProject(project, state => { state.savedPoses.splice(0, 1); });
  assert.deepEqual(undo(deleted).present.savedPoses, ['first', 'second']);
  assert.deepEqual(redo(undo(deleted)).present.savedPoses, ['second']);
  const changed = editProject(deleted, state => { state.bones.find(bone => bone.id === arm.id).length++; });
  const read = await parseProject(serializeProject(changed));
  assert.equal(read.version, 3);
  assert.equal(Object.keys(read.savedPoseRecords).length, 2);
  assert.match(poseIncompatibility(second, read.present, await identifyPoseRig(read.present)), /基準骨格/);
  assert.equal(Object.hasOwn(runtimeCharacter(read, []), 'savedPoseRecords'), false);
  assert.deepEqual(undo(read).present.savedPoses, ['second']);
});

test('mirror and copy reflect local offsets, leave the source and lengths intact, and round trip in FK', () => {
  const state = human(), left = role(state, 'upperArm.left'), right = role(state, 'upperArm.right');
  right.length += 8;
  const forearm = role(state, 'forearm.right');
  forearm.x += 8;
  left.rotationDeg += 5;
  const head = role(state, 'head'), hand = role(state, 'hand.left');
  state.trialPose = [{ boneId: state.bones[0].id, rotationDeg: 2, dx: 13, dy: -8 },
    { boneId: left.id, rotationDeg: 30 }, { boneId: hand.id, rotationDeg: -20 }, { boneId: head.id, rotationDeg: 12 }];
  const copy = copyLimbPose(state, 'leftArm');
  assert.equal(copy.trialPose.find(item => item.boneId === right.id).rotationDeg, -30);
  assert.equal(copy.trialPose.find(item => item.boneId === role(state, 'hand.right').id).rotationDeg, 20);
  assert.equal(copy.trialPose.find(item => item.boneId === left.id).rotationDeg, 30);
  const mirrored = mirrorWholePose(state);
  assert.equal(mirrored.trialPose[0].dx, -13);
  assert.equal(mirrored.trialPose[0].dy, -8);
  assert.equal(mirrored.trialPose.find(item => item.boneId === head.id).rotationDeg, -12);
  const graph = restGeometry(state).graph;
  assert.deepEqual(evaluateBones(graph, poseEntries(graph, mirrorWholePose({ ...state, ...mirrored }).trialPose)),
    evaluateBones(graph, poseEntries(graph, state.trialPose)));
  assert.equal(right.length, state.bones.find(bone => bone.id === right.id).length);
});

test('exact application rejects limits, pins and locked descendants without changing the pose', () => {
  const state = human(), lower = role(state, 'shin.left'), foot = role(state, 'toe.left');
  const input = { trialPose: [{ boneId: lower.id, rotationDeg: 20 }] };
  state.poseLimits = { [lower.id]: { enabled: true, minDeg: -10, maxDeg: 10 } };
  assert.throws(() => applyExactPose(state, input), /回転範囲/);
  delete state.poseLimits;
  const world = restGeometry(state).world;
  state.ikPins = { leftLeg: { upperId: role(state, 'thigh.left').id, lowerId: lower.id,
    point: [world.get(foot.id).x, world.get(foot.id).y] } };
  assert.throws(() => applyExactPose(state, input), /位置を保てません/);
  foot.locked = true;
  assert.throws(() => applyExactPose(state, input, true), /ロック/);
  assert.deepEqual(state.trialPose, []);
  assert.ok(state.ikPins.leftLeg);
  foot.locked = false;
  applyExactPose(state, input, true);
  assert.equal(state.ikPins, undefined);
  assert.deepEqual(resetPoseRegion(state, 'legs').trialPose, []);
});

test('versioned pose JSON rejects malformed records and creates a separate ID upon import', async () => {
  const state = human();
  const original = snapshotPose(state, await identifyPoseRig(state), '原画の姿勢');
  const imported = await loadPoseJson(poseJson(original));
  assert.notEqual(imported.id, original.id);
  assert.deepEqual({ ...imported, id: original.id }, original);
  await assert.rejects(loadPoseJson(new Blob(['{'])), /JSON/);
  const invalid = { ...original, trialPose: [{ boneId: 'missing', rotationDeg: 4 }] };
  assert.throws(() => poseJson(invalid));
  await assert.rejects(loadPoseJson(new Blob([JSON.stringify({ kind: 'character-rig-pose', version: 2, pose: original })])), /形式/);
});

test('all standard presets use the existing bones, and squat keeps the feet without adding editing pins', () => {
  const state = human(), geometry = restGeometry(state);
  for (const [id] of posePresets) {
    const result = presetPose(state, id);
    const next = structuredClone(state);
    applyExactPose(next, result);
    assert.deepEqual(next.bones, state.bones);
    assert.equal(next.ikPins, undefined);
    if (id === 'squat') {
      assert.ok(next.trialPose.some(entry => entry.dy > 0));
      const after = evaluateBones(geometry.graph, poseEntries(geometry.graph, next.trialPose));
      for (const side of ['left', 'right']) {
        const foot = role(state, 'toe.' + side);
        const a = after.get(foot.id), b = geometry.world.get(foot.id);
        assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6);
        assert.ok(Math.abs(Math.sin(a.angle - b.angle)) < 1e-7);
      }
    }
  }
});
