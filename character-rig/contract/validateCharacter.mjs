import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validateInstance } from '../../shared/jsonSchemaSubset.mjs';

const schema = JSON.parse(readFileSync(new URL('character.schema.json', import.meta.url), 'utf8'));
const FEATURES = ['parts', 'bones', 'meshes', 'expressions'];

function unique(values, path, errors) {
  const seen = new Set();
  values.forEach((value, index) => {
    if (seen.has(value)) errors.push(path + '[' + index + ']: duplicate value ' + value);
    seen.add(value);
  });
}

function indexById(items, path, errors) {
  unique(items.map(({ id }) => id), path, errors);
  return new Map(items.map(item => [item.id, item]));
}

function requireReference(index, id, path, errors) {
  if (!index.has(id)) errors.push(path + ': unknown reference ' + id);
}

function checkBoneParents(bones, errors) {
  const checked = new Set();
  for (const bone of bones.values()) {
    const chain = new Set();
    let current = bone;
    while (current && !checked.has(current.id)) {
      if (chain.has(current.id)) {
        errors.push('$.bones: parent cycle at ' + current.id);
        break;
      }
      chain.add(current.id);
      current = bones.get(current.parentId);
    }
    for (const id of chain) checked.add(id);
  }
}

function checkMesh(mesh, bones, path, errors) {
  if (mesh.vertices.length < 3) errors.push(path + '.vertices: at least three vertices required');
  if (mesh.triangles.length === 0) errors.push(path + '.triangles: at least one triangle required');

  mesh.vertices.forEach((vertex, index) => {
    const weightsPath = path + '.vertices[' + index + '].weights';
    unique(vertex.weights.map(({ boneId }) => boneId), weightsPath, errors);
    let total = 0;
    for (const { boneId, value } of vertex.weights) {
      requireReference(bones, boneId, weightsPath, errors);
      total += value;
    }
    if (Math.abs(total - 1) > 1e-6) errors.push(weightsPath + ': values must sum to one');
  });

  mesh.triangles.forEach((triangle, index) => {
    const trianglePath = path + '.triangles[' + index + ']';
    if (triangle.length !== 3 || new Set(triangle).size !== 3 ||
        triangle.some(vertex => vertex >= mesh.vertices.length)) {
      errors.push(trianglePath + ': expected three distinct, existing vertex indices');
      return;
    }
    const [a, b, c] = triangle.map(vertex => mesh.vertices[vertex]);
    const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (!Number.isFinite(area) || area === 0) errors.push(trianglePath + ': degenerate triangle');
  });
}

// Validate parsed JSON before resolving any asset paths.
export function validateCharacter(document) {
  const errors = validateInstance(document, schema);
  if (errors.length) return errors;

  const features = new Set(document.requiredFeatures);
  unique(document.requiredFeatures, '$.requiredFeatures', errors);
  for (const feature of FEATURES) {
    if (features.has(feature) !== (document[feature].length > 0)) {
      errors.push('$.requiredFeatures: must match populated sections (' + feature + ')');
    }
  }

  const assets = indexById(document.assets, '$.assets', errors);
  const bones = indexById(document.bones, '$.bones', errors);
  const parts = indexById(document.parts, '$.parts', errors);
  unique(document.assets.map(asset => asset.path), '$.assets.path', errors);
  for (const asset of document.assets) {
    // Windows reserves these names even with a file extension.
    if (asset.path.split('/').some(segment => /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment))) {
      errors.push('$.assets.path: reserved file name ' + asset.path);
    }
  }
  indexById(document.meshes, '$.meshes', errors);
  indexById(document.expressions, '$.expressions', errors);
  unique(document.meshes.map(mesh => mesh.partId), '$.meshes.partId', errors);
  unique(document.expressions.map(expression => expression.partId), '$.expressions.partId', errors);

  document.bones.forEach((bone, index) => {
    if (bone.parentId !== null) requireReference(bones, bone.parentId, '$.bones[' + index + '].parentId', errors);
  });
  checkBoneParents(bones, errors);

  document.parts.forEach((part, index) => {
    const path = '$.parts[' + index + ']';
    requireReference(assets, part.assetId, path + '.assetId', errors);
    if (part.boneId !== null) requireReference(bones, part.boneId, path + '.boneId', errors);
  });

  document.meshes.forEach((mesh, index) => {
    const path = '$.meshes[' + index + ']';
    requireReference(parts, mesh.partId, path + '.partId', errors);
    checkMesh(mesh, bones, path, errors);
  });

  document.expressions.forEach((expression, index) => {
    const path = '$.expressions[' + index + ']';
    requireReference(parts, expression.partId, path + '.partId', errors);
    const variants = indexById(expression.variants, path + '.variants', errors);
    requireReference(variants, expression.defaultVariantId, path + '.defaultVariantId', errors);
    for (const variant of expression.variants) {
      requireReference(assets, variant.assetId, path + '.variants.assetId', errors);
    }
  });

  return errors;
}

// Call with a validated asset entry and its already-loaded bytes.
export function validateAssetBytes(asset, bytes) {
  if (bytes.byteLength !== asset.byteLength) return ['asset byte length mismatch: ' + asset.id];
  if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) return ['asset hash mismatch: ' + asset.id];
  return [];
}
