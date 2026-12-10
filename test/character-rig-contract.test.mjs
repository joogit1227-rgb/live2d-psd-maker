import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateAssetBytes, validateCharacter } from '../character-rig/contract/validateCharacter.mjs';
import { readPngRgba } from '../src/psd.mjs';

const fixture = new URL('../character-rig/fixtures/phase1/', import.meta.url);
const character = JSON.parse(readFileSync(new URL('character.json', fixture), 'utf8'));
const vectors = JSON.parse(readFileSync(new URL('vectors.json', fixture), 'utf8'));

function expectRejected(edit, message) {
  const invalid = structuredClone(character);
  edit(invalid);
  assert.match(validateCharacter(invalid).join('\n'), message);
}

test('shared fixture validates and the synthetic textures match its manifest', () => {
  assert.deepEqual(validateCharacter(character), []);
  for (const asset of character.assets) {
    const url = new URL(asset.path, fixture);
    assert.deepEqual(validateAssetBytes(asset, readFileSync(url)), []);
    const image = readPngRgba(fileURLToPath(url));
    assert.deepEqual([image.width, image.height], [8, 8]);
    assert.equal(image.data.at(-1), 0);
    assert.ok(image.data.some((alpha, index) => index % 4 === 3 && alpha > 0));
  }
});

test('one arbitrary unbound part is a valid character', () => {
  const document = { ...character, requiredFeatures: ['parts'], bones: [], meshes: [], expressions: [],
    parts: [{ ...character.parts[0], id: 'custom-ornament', boneId: null }] };
  assert.deepEqual(validateCharacter(document), []);
});

test('different versions, unsupported or absent capabilities, and invalid fields are rejected', () => {
  for (const value of [null, [], false]) assert.notDeepEqual(validateCharacter(value), []);
  expectRejected(data => { data.schemaVersion = 2; }, /schemaVersion/);
  expectRejected(data => data.requiredFeatures.push('future-runtime'), /requiredFeatures/);
  expectRejected(data => data.requiredFeatures.pop(), /must match populated sections/);
  expectRejected(data => data.requiredFeatures.push('parts'), /duplicate value parts/);
  expectRejected(data => { data.parts[0].opacity = null; }, /opacity: expected type/);
});

test('asset paths and payload integrity are checked separately', () => {
  for (const path of ['assets/../limb.png', 'C:/limb.png', 'assets/limb.png\n', 'assets/limb.png?x=1', 'assets/con.png']) {
    expectRejected(data => { data.assets[0].path = path; }, /assets.*path/);
  }
  expectRejected(data => { data.assets[1].path = data.assets[0].path; }, /duplicate value/);
  const asset = character.assets[0];
  const bytes = readFileSync(new URL(asset.path, fixture));
  assert.match(validateAssetBytes(asset, bytes.subarray(1))[0], /length mismatch/);
  bytes[bytes.length - 1] ^= 1;
  assert.match(validateAssetBytes(asset, bytes)[0], /hash mismatch/);
});

test('IDs and references must resolve and bone parent graphs cannot have cycles', () => {
  expectRejected(data => { data.parts[1].id = data.parts[0].id; }, /duplicate value/);
  expectRejected(data => { data.parts[0].assetId = 'missing'; }, /assetId: unknown reference/);
  expectRejected(data => { data.bones[1].parentId = 'missing'; }, /parentId: unknown reference/);
  expectRejected(data => { data.bones[0].parentId = 'hinge'; }, /parent cycle/);
});

test('invalid triangles, UVs, and weights are rejected', () => {
  expectRejected(data => { data.meshes[0].triangles[0] = [0, 1, 3]; }, /vertex indices/);
  expectRejected(data => { data.meshes[0].triangles[0] = [0, 1, 1]; }, /vertex indices/);
  expectRejected(data => { data.meshes[0].vertices[2].y = 0; }, /degenerate triangle/);
  expectRejected(data => { data.meshes[0].vertices[0].u = 2; }, /\.u: .*maximum/);
  expectRejected(data => { data.meshes[0].vertices[0].weights[0].boneId = 'missing'; }, /weights: unknown reference/);
  expectRejected(data => { data.meshes[0].vertices[0].weights[0].value = 0.8; }, /must sum to one/);
});

test('an expression must identify an existing default, part, and image', () => {
  expectRejected(data => { data.expressions[0].defaultVariantId = 'missing'; }, /defaultVariantId: unknown reference/);
  expectRejected(data => { data.expressions[0].partId = 'missing'; }, /partId: unknown reference/);
  expectRejected(data => { data.expressions[0].variants[0].assetId = 'missing'; }, /variants.assetId: unknown reference/);
});

test('fixture vectors independently confirm fixed poses, mixed weights, and texture switches', () => {
  assert.equal(vectors.characterId, character.id);
  assert.deepEqual(character.parts.toSorted((a, b) => a.drawOrder - b.drawOrder).map(({ id }) => id), vectors.drawOrder);
  const [root, hinge] = character.bones;
  const origin = [root.x + hinge.x, root.y + hinge.y];
  for (const { input, expected } of vectors.samples) {
    assert.deepEqual(origin, expected.boneOrigin);
    assert.equal(input.boneId, hinge.id);
    // Fixture-specific quarter-turn oracle, independent of the future evaluator.
    const positions = character.meshes[0].vertices.map(({ x, y, weights }) => {
      const rotated = input.rotationDeg === 90 ? [-y, x] : [x, y];
      const influence = weights.find(({ boneId }) => boneId === hinge.id)?.value ?? 0;
      return [origin[0] + x * (1 - influence) + rotated[0] * influence,
        origin[1] + y * (1 - influence) + rotated[1] * influence];
    });
    assert.deepEqual(positions, expected.meshVertices);
    assert.deepEqual(positions[1], expected.rigidPoint);
    const expression = character.expressions.find(({ id }) => id === input.expressionId);
    assert.equal(expression.variants.find(({ id }) => id === input.variantId).assetId, expected.expressionAssetId);
  }
});
