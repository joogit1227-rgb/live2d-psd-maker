import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createScene, transformPoint } from '../character-rig/phase1/desktop/scene.mjs';
import { validateCharacter } from '../character-rig/contract/validateCharacter.mjs';

const fixture = new URL('../character-rig/fixtures/phase1/', import.meta.url);
const character = JSON.parse(readFileSync(new URL('character.json', fixture), 'utf8'));
const vectors = JSON.parse(readFileSync(new URL('vectors.json', fixture), 'utf8'));

function nearPoint(actual, expected) {
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-8,
    'Expected ' + expected.join(', ') + ', received ' + actual.join(', '));
}

test('Phase 1 JavaScript evaluation matches the shared fixture at both samples', () => {
  assert.deepEqual(validateCharacter(character), []);
  const scene = createScene(character);
  for (const { input, expected } of vectors.samples) {
    const frame = scene.evaluate(input);
    assert.deepEqual(frame.draws.map(part => part.id), vectors.drawOrder);
    const pivot = frame.world.get(input.boneId);
    nearPoint([pivot.x, pivot.y], expected.boneOrigin);
    const mesh = frame.draws.find(part => part.mesh);
    nearPoint(transformPoint(mesh.pose, 8, 0), expected.rigidPoint);
    mesh.mesh.positions.forEach((position, index) => nearPoint(position, expected.meshVertices[index]));
    assert.deepEqual(mesh.mesh.uvs, [[0, 0], [1, 0], [0, 1]]);
    assert.deepEqual(mesh.mesh.indices, [0, 1, 2]);
    assert.equal(frame.draws.find(part => part.id === 'eye').assetId, expected.expressionAssetId);
  }
});

test('Phase 1 evaluation composes parent poses and uses bind transforms for skinning', () => {
  const scene = createScene(character);
  const frame = scene.evaluate({ boneId: 'root', rotationDeg: 90, expressionId: 'blink', variantId: 'open' });
  const hinge = frame.world.get('hinge');
  nearPoint([hinge.x, hinge.y], [32, 36]);
  const mesh = frame.draws.find(part => part.mesh).mesh;
  for (const [index, expected] of [[0, [32, 36]], [1, [32, 44]], [2, [24, 36]]]) {
    nearPoint(mesh.positions[index], expected);
  }
});

const selection = JSON.parse(readFileSync(new URL('expression-selection.json', fixture), 'utf8'));
const expressionCharacter = structuredClone(character);
expressionCharacter.expressions.find(expression => expression.id === selection.expressionId)
  .defaultVariantId = selection.defaultVariantId;
const expressionScene = createScene(expressionCharacter);

for (const { label, selection: expressionInput, assetId } of selection.cases) {
  test('Phase 1 expression selection: ' + label, () => {
    const frame = expressionInput === null
      ? expressionScene.evaluate()
      : expressionScene.evaluate({ boneId: 'hinge', rotationDeg: 0, ...expressionInput });
    assert.equal(frame.draws.find(part => part.id === selection.partId).assetId, assetId);
    assert.equal(frame.draws.find(part => part.id === 'torso').assetId, 'torso');
  });
}
