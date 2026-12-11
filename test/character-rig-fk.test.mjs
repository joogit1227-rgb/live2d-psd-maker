import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCharacter } from '../character-rig/contract/validateCharacter.mjs';
import { createScene, imagePoint } from '../character-rig/phase1/desktop/scene.mjs';
import { editProject, exportRuntime, makePart, newProject, parseProject, readImage, redo,
  runtimeCharacter, serializeProject, undo } from '../character-rig/phase2a/project.mjs';
import { evaluateBones, humanTemplate, mapPoint, orderBones, poseEntries,
  removeBone, reparentBone, validateRigState } from '../character-rig/phase4/rig.mjs';
import { croppedPlacement } from '../character-rig/phase3a/mask.mjs';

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
