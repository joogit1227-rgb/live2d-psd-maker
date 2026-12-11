import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCharacter } from '../character-rig/contract/validateCharacter.mjs';
import { createScene, imagePoint } from '../character-rig/phase1/desktop/scene.mjs';
import { editProject, exportRuntime, makePart, newProject, parseProject, readImage, redo,
  runtimeCharacter, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { alignRestJointHeights, evaluateBones, humanTemplate, jointKey, mapPoint, moveRestJoints, orderBones, poseEntries,
  removeBone, reparentBone, restGeometry, transformRestSkeleton, validateRigState } from '../character-rig/phase4/rig.mjs';
import { croppedPlacement } from '../character-rig/phase3a/mask.mjs';
import { automaticMidpointSource, jointMidpoint, snapJointPoint } from '../character-rig/phase4/jointGuides.mjs';
import { fitDetectedHuman, fitHumanTemplate, fitLandmarks } from '../character-rig/phase4/fitHumanTemplate.mjs';

const bone = (id, parentId, x, y, rotationDeg = 0) => ({
  id, parentId, x, y, rotationDeg, length: 4, name: id, visible: true, locked: false,
});
const figure = () => [
  bone('root', null, 10, 20), bone('left', 'root', 5, 0), bone('hand', 'left', 4, 0),
  bone('right', 'root', -5, 0), bone('left-leg', 'root', 2, 8), bone('right-leg', 'root', -2, 8),
  bone('accessory', null, 31, 7),
];
const near = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) <= 1e-9, actual + ' != ' + expected));
};

test('human fitting places the central chain and optional landmarks for different artwork', () => {
  const canvas = { width: 500, height: 600 };
  const first = { head: [210, 80], waist: [215, 295], rightShoulder: [163, 145], leftShoulder: [260, 150],
    rightAnkle: [180, 520], leftAnkle: [259, 556], rightElbow: [132, 230], leftElbow: [302, 235],
    rightKnee: [185, 415], leftKnee: [257, 427] };
  const second = { head: [344, 126], waist: [320, 330], rightShoulder: [272, 189], leftShoulder: [399, 167],
    rightAnkle: [240, 531], leftAnkle: [380, 545], rightKnee: [262, 415], leftKnee: [350, 448],
    neck: [339, 169] };
  for (const points of [first, second]) {
    const state = { canvas, ...fitHumanTemplate(canvas, points), parts: [], trialPose: [] };
    const geometry = restGeometry(state);
    validateRigState(state);
    assert.equal(state.bones.length, 20);
    assert.equal(state.symmetryAxis, points.waist[0]);
    const key = (role, end = 'start') => jointKey(state.bones.find(bone => bone.roleId === role).id, end);
    for (const landmark of fitLandmarks) {
      if (points[landmark.key]) near(geometry.points.get(key(landmark.role, landmark.end)), points[landmark.key]);
    }
    for (const group of geometry.links) {
      for (const endpoint of group) near(geometry.points.get(endpoint), geometry.points.get(group[0]));
    }
    const chestBone = state.bones.find(bone => bone.name === '胸');
    const [chestX, chestY] = geometry.points.get(jointKey(chestBone.id, 'start'));
    near([chestX], [points.head[0] + (points.waist[0] - points.head[0]) *
      (chestY - points.head[1]) / (points.waist[1] - points.head[1])]);
  }
  assert.throws(() => fitHumanTemplate(canvas, { ...first, waist: [215, 40] }), /上から順/);
  assert.throws(() => fitHumanTemplate(canvas, { ...first, leftShoulder: [80, 140] }), /肩と足首/);
});

test('automatic fitting uses detected elbows and knees and omits undetected limb segments', () => {
  const canvas = { width: 500, height: 600 };
  const fromDetector = {
    r_shoulder: [160, 150], l_shoulder: [290, 165], r_elbow: [140, 232], l_elbow: [325, 251],
    r_wrist: [120, 305], l_wrist: [350, 325], r_hip: [191, 320], l_hip: [260, 320],
    r_knee: [180, 420], l_knee: [279, 442], r_ankle: [166, 540], l_ankle: [294, 570],
    l_eye: [232, 96], r_eye: [213, 96], l_ear: [243, 105], r_ear: [204, 106],
    l_palm_index: [343, 353], l_palm_middle: [346, 356], l_palm_ring: [349, 359],
    r_big_toe: [172, 578], r_small_toe: [156, 576], l_big_toe: [291, 594], l_small_toe: [305, 592],
  };
  const joints = Object.fromEntries(Object.entries(fromDetector).map(([id, [x, y]]) => [id, { x, y, confidence: 0.8 }]));
  const detection = { ...canvas, joints };
  const fitted = fitDetectedHuman(canvas, detection);
  const { points } = restGeometry(fitted);
  for (const [role, name] of [['forearm.right', 'r_elbow'], ['forearm.left', 'l_elbow'],
    ['shin.right', 'r_knee'], ['shin.left', 'l_knee']]) {
    near(points.get(jointKey(fitted.bones.find(item => item.roleId === role).id, 'start')), fromDetector[name]);
  }
  assert.equal(fitted.symmetryAxis, 225.5);
  const locate = (model, role, end) => {
    const geometry = restGeometry(model);
    return geometry.points.get(jointKey(model.bones.find(bone => bone.roleId === role).id, end));
  };
  near(locate(fitted, 'hand.left', 'start'), fromDetector.l_wrist);
  near(locate(fitted, 'hand.left', 'end'), [346, 356]);
  near(locate(fitted, 'hand.right', 'end'), [112.8, 331.28]);
  near(locate(fitted, 'toe.right', 'end'), [164, 577]);
  near(locate(fitted, 'toe.left', 'end'), [298, 593]);
  joints.r_wrist.confidence = 0.2;
  joints.r_hand_root = { x: 123, y: 308, confidence: 0.8 };
  joints.r_close_wrist = { x: 121, y: 306, confidence: 0.7 };
  near(locate(fitDetectedHuman(canvas, detection), 'hand.right', 'start'), [123, 308]);
  joints.r_hand_root.x = 480;
  near(locate(fitDetectedHuman(canvas, detection), 'hand.right', 'start'), [121, 306]);
  joints.r_close_wrist.y = 28;
  const missingWrist = fitDetectedHuman(canvas, detection);
  assert.equal(missingWrist.partial, true);
  assert.ok(!missingWrist.bones.some(bone => bone.roleId === 'forearm.right'));
  near(locate(missingWrist, 'hand.left', 'end'), [346, 356]);
  near(locate(missingWrist, 'toe.right', 'end'), [164, 577]);
  near(locate(missingWrist, 'toe.left', 'end'), [298, 593]);
  joints.r_wrist.confidence = 0.8;
  // A vertical arm with low-confidence fingers must not inherit the template's hand angle.
  joints.r_elbow.x = joints.r_wrist.x;
  joints.r_palm_middle = { x: 40, y: 330, confidence: 0.2 };
  const upright = fitDetectedHuman(canvas, detection);
  near(locate(upright, 'hand.right', 'end'), [120, 331.28]);
  joints.l_knee.confidence = 0.2;
  const partial = fitDetectedHuman(canvas, detection);
  assert.equal(partial.partial, true);
  assert.ok(partial.bones.some(bone => bone.roleId === 'shin.right'));
  near(locate(partial, 'toe.right', 'end'), [164, 577]);
  assert.ok(!partial.bones.some(bone => bone.roleId === 'thigh.left' || bone.roleId === 'toe.left'));
  near(locate(partial, 'hand.left', 'end'), [346, 356]);
  validateRigState({ ...partial, canvas, trialPose: [], parts: [] });
  const cropped = { ...detection, height: 390, bottomClipped: true };
  const torso = fitDetectedHuman(canvas, cropped);
  assert.equal(torso.partial, true);
  assert.equal(torso.bones.length, 14);
  assert.ok(!torso.bones.some(bone => /^(thigh|shin|toe)\./.test(bone.roleId ?? '')));
  const body = restGeometry(torso);
  const waistBone = torso.bones.find(bone => bone.roleId === 'pelvis');
  near(body.points.get(jointKey(waistBone.id, 'start')), [225.5, 320]);
  assert.ok([...body.points.values()].every(([x, y]) => x >= 0 && x <= canvas.width && y >= 0 && y <= cropped.height));
  joints.l_knee.confidence = 0.8;
  const shoesCropped = fitDetectedHuman(canvas, { ...detection, height: 580, bottomClipped: true });
  near(locate(shoesCropped, 'shin.left', 'end'), fromDetector.l_ankle);
  assert.ok(!shoesCropped.bones.some(bone => bone.roleId === 'toe.left'));
});

test('joint snap uses CSS pixel thresholds, releases with hysteresis, and supports Alt bypass', () => {
  const guides = { x: [{ id: 'midpoint', value: 53 }], y: [{ id: 'opposite', value: 60.125 }] };
  for (const zoom of [0.5, 1, 4]) {
    const at = (dx, dy, previous, enabled) =>
      snapJointPoint([53 + dx / zoom, 60.125 + dy / zoom], guides, [zoom, zoom], previous, enabled);
    const engaged = at(8, 9);
    assert.deepEqual(engaged, { point: [53, 60.125], active: { x: 'midpoint', y: 'opposite' } });
    assert.deepEqual(at(13, 14, engaged.active), engaged);
    assert.deepEqual(at(16, 16, engaged.active).active, {});
    assert.deepEqual(at(11, 11).active, {});
    assert.deepEqual(at(1, 1, engaged.active, false).active, {});
  }
  const pointGuide = { x: [], y: [], point: [53, 60.125] };
  assert.deepEqual(snapJointPoint([56, 64.125], pointGuide, [2, 2]).point, pointGuide.point);
  assert.deepEqual(snapJointPoint([57, 64.125], pointGuide, [2, 2]).active, {});
  assert.deepEqual(snapJointPoint([56, 100], pointGuide, [2, 2]).active, {});
});

test('midpoint guides use actual shoulder, wrist, hip, ankle, and user-specified coordinates', () => {
  const state = { bones: humanTemplate({ width: 200, height: 160 }) };
  const geometry = restGeometry(state);
  const key = (role, end) => jointKey(state.bones.find(bone => bone.roleId === role).id, end);
  assert.equal(automaticMidpointSource(geometry, key('upperArm.right', 'end')), 'right-arm');
  assert.equal(automaticMidpointSource(geometry, key('forearm.right', 'start')), 'right-arm');
  assert.equal(automaticMidpointSource(geometry, key('shin.left', 'start')), 'left-leg');
  assert.equal(automaticMidpointSource(geometry, key('toe.left', 'start')), null);
  near(jointMidpoint(geometry, 'right-arm'), [72, 56]);
  near(jointMidpoint(geometry, 'right-leg'), [81.6, 108.4]);
  near(jointMidpoint(geometry, 'shoulders'), [100, 36.8]);
  near(jointMidpoint(geometry, 'hips'), [100, 75.2]);
  near(jointMidpoint(geometry, 'custom', [[20.125, 40.5], [51.375, 78.25]]), [35.75, 59.375]);
  assert.equal(jointMidpoint(geometry, 'custom', [[20, 40]]), null);
});

test('FK uses independent expected vectors for descendants, limbs and roots', () => {
  const graph = orderBones(figure().reverse(), true);
  const world = evaluateBones(graph, poseEntries(graph, [
    { boneId: 'root', rotationDeg: 90, dx: 3, dy: -2 },
    { boneId: 'left', rotationDeg: -90 },
    { boneId: 'left-leg', rotationDeg: 180 },
  ]));
  near(mapPoint(world.get('left'), 0, 0), [13, 23]);
  near(mapPoint(world.get('hand'), 0, 0), [17, 23]);
  near(mapPoint(world.get('right'), 4, 0), [13, 17]);
  near(mapPoint(world.get('left-leg'), 4, 0), [5, 16]);
  near(mapPoint(world.get('right-leg'), 4, 0), [5, 20]);
  near(mapPoint(world.get('accessory'), 4, 0), [35, 7]);
});

test('template has twenty bones, optional identifiers and explicit paired geometry', () => {
  const bones = humanTemplate({ width: 200, height: 160 });
  const world = evaluateBones(orderBones(bones, true));
  assert.equal(bones.length, 20);
  assert.equal(bones.filter(item => item.roleId === undefined).length, 2);
  const start = role => world.get(bones.find(item => item.roleId === role).id);
  near(mapPoint(start('upperArm.left'), 0, 0), [118, 36.8]);
  near(mapPoint(start('upperArm.right'), 0, 0), [82, 36.8]);
  near(mapPoint(start('forearm.right'), 0, 0), [74, 56]);
  near(mapPoint(start('hand.right'), 0, 0), [62, 75.2]);
  near(mapPoint(start('thigh.right'), 0, 0), [88, 75.2]);
  near(mapPoint(start('shin.right'), 0, 0), [80.8, 105.6]);
  near(mapPoint(start('toe.right'), 0, 0), [75.2, 141.6]);
  const toe = bones.find(item => item.roleId === 'toe.right');
  near(mapPoint(start('toe.right'), toe.length, 0), [70, 152]);
  const graph = orderBones(bones, true);
  const ids = ['forearm.left', 'thigh.right'].map(role => bones.find(item => item.roleId === role).id);
  const moved = evaluateBones(graph, poseEntries(graph, ids.map(boneId => ({ boneId, rotationDeg: 90 }))));
  for (const role of ['hand.left', 'shin.right']) {
    const id = bones.find(item => item.roleId === role).id;
    assert.notDeepEqual(moved.get(id), world.get(id));
  }
  for (const role of ['hand.right', 'shin.left']) {
    const id = bones.find(item => item.roleId === role).id;
    assert.deepEqual(moved.get(id), world.get(id));
  }
});

test('deletion and reparenting preserve rest world transforms and do not mutate art', () => {
  const part = { id: 'part-a', boneId: 'left', x: 12, y: 22, pivotX: 1, pivotY: 3,
    transform: { rotationDeg: 36, scaleX: 2, scaleY: 0.7, flipX: true }, groupId: 'group-a' };
  const state = { bones: figure(), parts: [part], trialPose: [{ boneId: 'accessory', rotationDeg: 20, dx: 3 }] };
  const before = evaluateBones(validateRigState(state));
  const original = structuredClone(state);
  assert.throws(() => reparentBone(state, 'left', 'hand'), /循環/);
  assert.deepEqual(state, original);
  reparentBone(state, 'accessory', 'hand');
  assert.deepEqual(state.trialPose, [{ boneId: 'accessory', rotationDeg: 20 }]);
  reparentBone(state, 'left', 'right');
  near(mapPoint(evaluateBones(validateRigState(state)).get('hand'), 4, 0), mapPoint(before.get('hand'), 4, 0));
  const expected = structuredClone(part);
  removeBone(state, 'left');
  assert.deepEqual(part, { ...expected, boneId: null });
  assert.equal(state.bones.find(item => item.id === 'hand').parentId, 'right');
  near(mapPoint(evaluateBones(validateRigState(state)).get('hand'), 4, 0), mapPoint(before.get('hand'), 4, 0));
});

test('FK safety limits accept 512 bones at depth 128 and reject excessive or invalid data', () => {
  const chain = Array.from({ length: 128 }, (_, i) => bone('d' + i, i ? 'd' + (i - 1) : null, 1, 0));
  const valid = [...chain, ...Array.from({ length: 384 }, (_, i) => bone('r' + i, null, 0, 0))];
  assert.equal(evaluateBones(orderBones(valid, true)).size, 513);
  assert.throws(() => orderBones([...valid, bone('extra', null, 0, 0)], true), /512/);
  assert.throws(() => orderBones([...chain, bone('extra', 'd127', 0, 0)], true), /128/);
  for (const invalid of [
    [bone('x', 'x', 0, 0)], [bone('x', 'y', 0, 0)], [bone('x', 'y', 0, 0), bone('y', 'x', 0, 0)],
    [chain[0], chain[0]], [bone('x', null, Infinity, 0)], [{ ...chain[0], scaleX: 0 }], [{ ...chain[0], length: 0 }],
  ]) assert.throws(() => orderBones(invalid, true));
  assert.throws(() => poseEntries(orderBones(chain, true), [{ boneId: 'd1', rotationDeg: 20, dx: 0 }]));
});

test('shared joint edits preserve other world points and protect locked bones', () => {
  const state = { canvas: { width: 40, height: 40 }, parts: [], trialPose: [], bones: [
    bone('thigh', null, 10, 10), bone('shin', 'thigh', 4, Number.EPSILON * 8),
    bone('accessory', 'thigh', 4, 0.0001), bone('independent', null, 14, 10),
  ] };
  const before = structuredClone(state);
  const geometry = restGeometry(state);
  assert.deepEqual(state, before);
  assert.deepEqual(geometry.links, [['thigh:end', 'shin:start']]);
  moveRestJoints(state, [['shin:start', [13, 12]]]);
  const after = restGeometry(state);
  near(after.points.get('thigh:end'), [13, 12]);
  near(after.points.get('shin:start'), [13, 12]);
  for (const key of ['thigh:start', 'shin:end', 'accessory:start', 'accessory:end', 'independent:start']) {
    near(after.points.get(key), geometry.points.get(key));
  }
  const thigh = state.bones[0], shin = state.bones[1];
  near([thigh.length, shin.length], [Math.sqrt(13), Math.sqrt(29)]);
  near([thigh.rotationDeg], [Math.atan2(2, 3) * 180 / Math.PI]);
  assert.equal(shin.parentId, 'thigh');
  const trial = evaluateBones(after.graph, new Map([['thigh', { rotationDeg: 90 }]]));
  near(mapPoint(trial.get('shin'), shin.length, 0), [10, 18]);
  assert.throws(() => moveRestJoints(state, [['shin:start', [10, 10]]]), /短すぎ/);
  assert.throws(() => moveRestJoints(state, [['shin:start', [10, 10 + 1e-10]]]), /短すぎ/);
  assert.throws(() => moveRestJoints(state, [['shin:start', [Infinity, 10]]]), /有限/);
  state.bones[0].locked = true;
  const locked = structuredClone(state);
  assert.throws(() => moveRestJoints(state, [['shin:start', [15, 13]]]), /ロック/);
  assert.deepEqual(state, locked);
});

test('mirrored joint editing and a uniform skeleton transform preserve project history and placement', async () => {
  const canvas = { width: 200, height: 160 };
  const project = editProject(newProject(), state => {
    state.canvas = canvas;
    state.bones = humanTemplate(canvas);
    state.trialPose = [];
  });
  const geometry = restGeometry(project.present);
  const key = role => jointKey(project.present.bones.find(bone => bone.roleId === role).id, 'start');
  const paired = editProject(project, state => moveRestJoints(state,
    [[key('shin.right'), [74, 100]]], { link: 'xy' }));
  const after = restGeometry(paired.present);
  near(after.points.get(key('shin.right')), [74, 100]);
  near(after.points.get(key('shin.left')), [126, 100]);
  const scaled = editProject(paired, state => transformRestSkeleton(state, [100, 80], 2, [10, 3]));
  const transformed = restGeometry(scaled.present);
  near(transformed.points.get(key('shin.right')), [58, 123]);
  near(transformed.points.get(key('shin.left')), [162, 123]);
  assert.equal(scaled.present.symmetryAxis, 110);
  assert.deepEqual(undo(scaled).present, paired.present);
  assert.deepEqual(redo(undo(scaled)).present, scaled.present);
  assert.deepEqual(await parseProject(serializeProject(scaled)), scaled);
  assert.equal(Object.hasOwn(runtimeCharacter(scaled, []), 'jointLinks'), false);
});

test('height linking and alignment preserve each X, shared endpoints, and complete history', async () => {
  const project = editProject(newProject(), state => {
    state.canvas = { width: 200, height: 160 };
    state.bones = humanTemplate(state.canvas);
    state.trialPose = [];
  });
  const key = (role, end = 'start') => jointKey(project.present.bones.find(bone => bone.roleId === role).id, end);
  const right = key('shin.right'), left = key('shin.left');
  const rightWrist = key('hand.right'), leftWrist = key('hand.left');
  const asymmetric = editProject(project, state => moveRestJoints(state, [
    [right, [72, 100.125]], [left, [128, 108.5]], [rightWrist, [57, 78]], [leftWrist, [144, 74]],
  ]));
  const linked = editProject(asymmetric, state => moveRestJoints(state, [[right, [71, 103.125]]], { link: 'y' }));
  let points = restGeometry(linked.present).points;
  near(points.get(right), [71, 103.125]);
  near(points.get(left), [128, 103.125]);
  near(points.get(key('thigh.left', 'end')), points.get(left));
  near(points.get(rightWrist), [57, 78]);
  const copied = editProject(asymmetric, state => alignRestJointHeights(state, 'copy', right));
  points = restGeometry(copied.present).points;
  near(points.get(right), [72, 100.125]);
  near(points.get(left), [128, 100.125]);
  const pair = editProject(asymmetric, state => alignRestJointHeights(state, 'pair', right));
  points = restGeometry(pair.present).points;
  near(points.get(right), [72, 104.3125]);
  near(points.get(left), [128, 104.3125]);
  near(points.get(leftWrist), [144, 74]);
  const all = editProject(asymmetric, state => alignRestJointHeights(state, 'all'));
  assert.equal(all.past.length, asymmetric.past.length + 1);
  assert.deepEqual(undo(all).present, asymmetric.present);
  assert.deepEqual(redo(undo(all)).present, all.present);
  const reopened = await parseProject(serializeProject(all));
  points = restGeometry(reopened.present).points;
  near(points.get(left), [128, 104.3125]);
  near(points.get(right), [72, 104.3125]);
  near(points.get(leftWrist), [144, 76]);
  near(points.get(rightWrist), [57, 76]);
  near(points.get(key('forearm.right', 'end')), points.get(rightWrist));
  const locked = structuredClone(asymmetric.present);
  locked.bones.find(bone => bone.roleId === 'thigh.left').locked = true;
  const before = structuredClone(locked);
  assert.throws(() => alignRestJointHeights(locked, 'all'), /ロック/);
  assert.deepEqual(locked, before);
});

test('reference PNG is retained by editing history and omitted from runtime output', async () => {
  const bytes = await readFile(new URL('../character-rig/fixtures/phase1/assets/torso.png', import.meta.url));
  const decode = async () => ({ width: 8, height: 8 });
  const referenceAsset = await readImage(new File([bytes], 'reference.png'), decode);
  const project = editProject(newProject(), state => {
    state.rigReference = { assetId: referenceAsset.id, x: 12, y: 7, scale: 0.5,
      blend: 'screen', visible: true, locked: true, opacity: 0.6 };
  }, [referenceAsset]);
  assert.equal(project.version, 3);
  assert.deepEqual(await parseProject(serializeProject(project), decode), project);
  const removed = editProject(project, state => { delete state.rigReference; });
  assert.deepEqual(undo(removed).assets[referenceAsset.id], referenceAsset);
  const exported = JSON.parse(await (await exportRuntime(project)).text());
  assert.deepEqual(exported.images, {});
  assert.deepEqual(exported.character.assets, []);
  assert.equal(Object.hasOwn(exported.character, 'rigReference'), false);
  assert.throws(() => serializeProject(editProject(project, state => { state.rigReference.scale = 0; })), /倍率/);
});

test('v3 save and export use local bind once and preserve v1 artwork, transforms and crop placement', async () => {
  const bytes = await readFile(new URL('../character-rig/fixtures/phase1/assets/torso.png', import.meta.url));
  const decode = async () => ({ width: 8, height: 8 });
  const asset = await readImage(new File([bytes], 'piece.png'), decode);
  const initial = newProject();
  const part = { ...makePart(asset, initial.present.canvas), x: 17, y: 22, pivotX: 1, pivotY: 2,
    transform: { rotationDeg: 0, scaleX: 2, scaleY: 3, flipX: true } };
  const base = editProject(initial, state => state.parts.push(part), [asset]);
  const rigged = editProject(base, state => {
    state.bones = figure();
    state.trialPose = [{ boneId: 'root', rotationDeg: 90, dx: 3, dy: -2 }];
    state.parts[0].boneId = 'left';
  });
  assert.equal(rigged.version, 3);
  const restored = await parseProject(serializeProject(rigged), decode);
  assert.deepEqual(restored, rigged);
  assert.deepEqual(undo(restored).present, base.present);
  assert.deepEqual(redo(undo(restored)).present, rigged.present);
  assert.equal(restored.assets[asset.id].sha256, asset.sha256);
  const { character } = JSON.parse(await (await exportRuntime(restored)).text());
  assert.deepEqual(validateCharacter(character), []);
  assert.ok(character.requiredFeatures.includes('rigidFk'));
  const scene = createScene(character);
  near(imagePoint(scene.evaluate().draws[0], 0, 0), [19, 16]);
  near(imagePoint(scene.evaluate({ pose: character.trialPose }).draws[0], 0, 0), [17, 27]);
  const cropped = runtimeCharacter({ ...rigged,
    present: { ...rigged.present, parts: [croppedPlacement(rigged.present.parts[0], { x: 2, y: 1 })] } }, character.assets);
  near(imagePoint(createScene(cropped).evaluate({ pose: character.trialPose }).draws[0], 0, 0),
    imagePoint(scene.evaluate({ pose: character.trialPose }).draws[0], 2, 1));
  assert.ok(validateCharacter({ ...character, requiredFeatures: character.requiredFeatures.filter(x => x !== 'rigidFk') }).length);
  assert.ok(validateCharacter({ ...character, trialPose: [{ boneId: 'left', dx: 2, rotationDeg: 0 }] }).length);
});
