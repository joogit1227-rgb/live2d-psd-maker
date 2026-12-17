import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateCharacter } from '../character-rig/contract/characterValidation.mjs';
import { createScene, imagePoint, imageTransform } from '../character-rig/phase1/desktop/scene.mjs';
import { editProject, makePart, newProject, parseProject, readImage, redo, runtimeCharacter, serializeProject, undo } from
  '../character-rig/phase2a/project.mjs';
import { evaluateBones, mapPoint, orderBones, poseEntries, removeBone } from '../character-rig/phase4/rig.mjs';
import { generateMesh, gradientWeights, meshGrid, meshWarnings, normalizedWeights, prepareSkin, skinVertices } from
  '../character-rig/phase6/mesh.mjs';

const bone = (id, parentId, x, y, rotationDeg) => ({ id, parentId, x, y, rotationDeg,
  name: id, length: 30, locked: false, visible: true });
const near = (actual, expected) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-8, actual + ' != ' + expected));
};

async function fixture() {
  const bytes = await readFile(new URL('../character-rig/fixtures/phase1/assets/limb.png', import.meta.url));
  const dimensions = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  const decode = async () => dimensions;
  const asset = await readImage(new File([bytes], 'arm.png'), decode);
  const before = editProject(newProject(), state => {
    state.bones = [bone('upper', null, 32, 110, 23), bone('lower', 'upper', 30, 0, -5)];
    state.trialPose = [{ boneId: 'upper', rotationDeg: 10, dx: 14, dy: -9 }, { boneId: 'lower', rotationDeg: 67 }];
    const part = { ...makePart(asset, state.canvas), x: 57, y: 83, boneId: 'upper', pivotX: 4, pivotY: 6,
      transform: { rotationDeg: -21, scaleX: 1.3, scaleY: 0.65, flipX: true } };
    state.parts.push(part, { ...makePart(asset, state.canvas), boneId: 'lower', opacity: 0.25 });
  }, [asset]);
  const part = before.present.parts[0];
  const initial = generateMesh(part, asset, 6, 8, 'upper');
  const mesh = { ...initial, vertices: initial.vertices.map((vertex, index) => ({
    ...vertex, weights: index === 0 ? [{ boneId: 'upper', value: 1 }] :
      index === 1 ? [{ boneId: 'lower', value: 1 }] :
        [{ boneId: 'upper', value: 0.5 }, { boneId: 'lower', value: 0.5 }],
  })) };
  const project = editProject(before, state => { state.parts[0].meshId = mesh.id; }, [], {}, undefined, { [mesh.id]: mesh });
  const assetInfo = { id: asset.id, path: 'assets/arm.png', byteLength: asset.byteLength, sha256: asset.sha256 };
  return { before, project, mesh, part, asset, assetInfo, decode };
}

test('mesh grids preserve source coordinates, UV corners, index order and winding', () => {
  const grid = meshGrid(1024, 17, 4, 8);
  assert.equal(grid.vertices.length, 45);
  assert.equal(grid.triangles.length, 64);
  assert.deepEqual(grid.vertices.at(-1), { x: 1024, y: 17, u: 1, v: 1 });
  assert.deepEqual(grid.triangles.slice(0, 2), [[0, 1, 5], [1, 6, 5]]);
  assert.equal(meshGrid(1, 1, 63, 63).vertices.length, 4096);
  for (const n of [0, NaN, 2.5, 64]) assert.throws(() => meshGrid(1, 1, n, 4), /分割数/);
});

test('weights normalize, omit zero influences and reject ambiguous or invalid values', () => {
  const input = [0, 2, 3, 4, 1].map((value, i) => ({ boneId: 'b' + i, value }));
  assert.deepEqual(normalizedWeights(input).map(item => item.value), [0.2, 0.3, 0.4, 0.1]);
  assert.throws(() => normalizedWeights(input.map(item => ({ ...item, value: 0 }))), /影響度/);
  assert.throws(() => normalizedWeights(input.map(item => ({ ...item, value: 1 }))), /1〜4/);
  assert.throws(() => normalizedWeights([{ boneId: 'a', value: -1 }]), /0以上/);
  assert.throws(() => normalizedWeights([{ boneId: 'a', value: NaN }]), /0以上/);
  assert.throws(() => normalizedWeights([{ boneId: 'a', value: 1 }, { boneId: 'a', value: 1 }]), /異なる/);
  assert.deepEqual(normalizedWeights([{ boneId: 'a', value: Number.MIN_VALUE }, { boneId: 'b', value: 100 }]),
    [{ boneId: 'b', value: 1 }]);
  assert.deepEqual(gradientWeights([0, 0], [8, 0], 'a', 'b', [2, 17]), [
    { boneId: 'a', value: 0.75 }, { boneId: 'b', value: 0.25 },
  ]);
  assert.deepEqual(gradientWeights([0, 0], [8, 0], 'a', 'b', [-6, 9]), [{ boneId: 'a', value: 1 }]);
});

test('mixed mesh FK matches original placement and independently evaluated per-bone motion', async () => {
  const { before, project, mesh, part, assetInfo } = await fixture();
  const character = runtimeCharacter(project, [assetInfo]);
  assert.deepEqual(validateCharacter(character), []);
  assert.ok(character.requiredFeatures.includes('meshFk'));
  const scene = createScene(character);
  const legacy = createScene(runtimeCharacter(before, [assetInfo]));
  const rest = scene.evaluate(), posed = scene.evaluate({ pose: character.trialPose });
  const original = legacy.evaluate();
  const image = imageTransform(part);
  const rigidPose = legacy.evaluate({ pose: character.trialPose });
  assert.deepEqual(posed.draws[1], rigidPose.draws[1]);
  assert.equal(posed.draws[0].id, part.id);
  assert.equal(posed.draws[0].mesh.indices.length, mesh.triangles.length * 3);
  for (const [i, vertex] of mesh.vertices.entries()) {
    const point = imagePoint(image, vertex.x, vertex.y);
    near(rest.draws[0].mesh.positions[i], imagePoint(original.draws[0], vertex.x, vertex.y));
    const targets = vertex.weights.map(({ boneId, value }) => {
      const from = rest.world.get(boneId), to = posed.world.get(boneId);
      const [x, y] = mapPoint({ ...to, angle: to.angle - from.angle }, point[0] - from.x, point[1] - from.y);
      return [x * value, y * value];
    });
    near(posed.draws[0].mesh.positions[i], [0, 1].map(axis => targets.reduce((sum, p) => sum + p[axis], 0)));
  }
  near(posed.draws[0].mesh.positions[0], imagePoint(rigidPose.draws[0], 0, 0));
});

test('mesh reversal at 69–70 degrees, recovery, mirrored binding and near-zero area', async () => {
  const fold = JSON.parse(await readFile(new URL('../character-rig/fixtures/phase1/mesh-folding.json', import.meta.url)));
  const data = JSON.parse(await readFile(new URL('../character-rig/fixtures/phase1/character.json', import.meta.url)));
  const source = data.meshes.find(item => item.id === fold.meshId);
  const mesh = { ...source, vertices: source.vertices.with(fold.vertexIndex, fold.vertex) };
  const part = data.parts.find(item => item.id === mesh.partId);
  const graph = orderBones(data.bones), rest = evaluateBones(graph);
  const image = imageTransform(part, rest.get(part.boneId));
  const skin = prepareSkin(mesh, v => imagePoint(image, v.x, v.y), rest);
  const at = input => {
    skinVertices(skin, evaluateBones(graph, new Map([[input.boneId, { absoluteRotation: input.rotationDeg }]])));
    return meshWarnings(skin);
  };
  const input = { boneId: fold.boneId };
  assert.deepEqual(at({ ...input, rotationDeg: 69 }).flipped, []);
  assert.ok(at({ ...input, rotationDeg: 70 }).flipped.length);
  assert.deepEqual(at({ ...input, rotationDeg: 69 }).flipped, []);
  skin.positions.fill(1);
  assert.equal(meshWarnings(skin).collapsed.length, mesh.triangles.length);
  const flipped = prepareSkin(mesh, v => imagePoint(image, -v.x, v.y), rest);
  skinVertices(flipped);
  assert.deepEqual(meshWarnings(flipped), { flipped: [], collapsed: [] });
});

test('saving and history retain only referenced mesh records and block deletion of weighted bones', async () => {
  const { project, mesh, decode } = await fixture();
  assert.deepEqual(await parseProject(serializeProject(project), decode), project);
  assert.throws(() => editProject(project, state => removeBone(state, 'lower')), /メッシュで使用中/);
  assert.equal(undo(project).present.parts[0].meshId, undefined);
  assert.equal(redo(undo(project)).present.parts[0].meshId, mesh.id);
  const removed = editProject(project, state => { delete state.parts[0].meshId; });
  assert.deepEqual(Object.keys(removed.meshRecords), [mesh.id]);
  assert.equal(undo(removed).present.parts[0].meshId, mesh.id);
  const branch = editProject(undo(project), state => { state.parts[0].opacity = 0.5; });
  assert.equal(branch.meshRecords, undefined);
});

test('invalid mesh projects and mixed runtime data with missing or invalid declarations are rejected', async () => {
  const { project, mesh, assetInfo } = await fixture();
  for (const corrupt of [
    record => { record.vertices[0].x = Infinity; },
    record => { record.vertices[0].u = -1; },
    record => { record.vertices[0].weights = [{ boneId: 'missing', value: 1 }]; },
    record => { record.triangles[0] = [0, 0, 2]; },
    record => { record.triangles[1] = [...record.triangles[0]]; },
  ]) {
    const invalid = structuredClone(project);
    corrupt(invalid.meshRecords[mesh.id]);
    assert.throws(() => serializeProject(invalid), /メッシュ/);
  }
  const runtime = runtimeCharacter(project, [assetInfo]);
  assert.ok(validateCharacter({ ...runtime, requiredFeatures: runtime.requiredFeatures.filter(f => f !== 'meshFk') }).length);
  const duplicate = structuredClone(runtime);
  duplicate.meshes[0].triangles[1] = [...duplicate.meshes[0].triangles[0]].reverse();
  assert.ok(validateCharacter(duplicate).some(error => error.includes('duplicate triangle')));
});

test('rest skeleton edits retain source mesh and recompute the bind before FK evaluation', async () => {
  const { project, mesh, assetInfo } = await fixture();
  const changed = editProject(project, state => {
    state.bones[0].rotationDeg += 38;
    state.parts[0].x += 19;
  });
  assert.equal(changed.meshRecords[mesh.id], mesh);
  const character = runtimeCharacter(changed, [assetInfo]);
  const world = evaluateBones(orderBones(character.bones, true), poseEntries(orderBones(character.bones, true), []));
  const draw = createScene(character).evaluate().draws[0];
  const placed = imageTransform(character.parts[0], world.get('upper'));
  near(draw.mesh.positions[0], imagePoint(placed, 0, 0));
});

test('continuous elbow and knee textures follow both bone endpoints in representative bends', () => {
  for (const [angle, upperLength, distalLength] of [[62, 48, 64], [-75, 66, 50]]) {
    const upper = { ...bone('upper', null, 10, 35, 0), length: upperLength };
    const lower = { ...bone('lower', 'upper', upperLength, 0, 0), length: distalLength };
    const graph = orderBones([upper, lower], true);
    const rest = evaluateBones(graph);
    const world = evaluateBones(graph, poseEntries(graph, [{ boneId: 'lower', rotationDeg: angle }]));
    const grid = meshGrid(upperLength + distalLength, 12, 14, 4);
    const atRest = v => [v.x + 10, v.y + 29];
    const middle = (pose, length) => mapPoint(pose, length / 2, 0);
    const start = middle(rest.get('upper'), upperLength), end = middle(rest.get('lower'), distalLength);
    const mesh = { ...grid, vertices: grid.vertices.map(v => ({ ...v,
      weights: gradientWeights(start, end, 'upper', 'lower', atRest(v)) })) };
    const skin = prepareSkin(mesh, atRest, rest);
    const points = skinVertices(skin, world, new Float64Array(skin.points.length));
    const first = 2 * 15 * 2, last = first + 14 * 2;
    const tip = mapPoint(world.get('lower'), distalLength, 0);
    near(points.slice(first, first + 2), [10, 35]);
    near(points.slice(last, last + 2), tip);
    assert.ok(Math.hypot(skin.points[last] - tip[0], skin.points[last + 1] - tip[1]) > 50);
    assert.deepEqual(meshWarnings(skin, points), { flipped: [], collapsed: [] });
  }
});
