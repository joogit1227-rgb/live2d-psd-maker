import schema from './character.schema.json' with { type: 'json' };
import { validateInstance } from '../../shared/jsonSchemaSubset.mjs';
import { evaluateBones, mapPoint, orderBones, poseEntries } from '../phase4/rig.mjs';
import { maxMeshInfluences, maxMeshTriangles, maxMeshVertices, maxSceneVertices } from '../phase6/mesh.mjs';

const FEATURES = ['parts', 'bones', 'meshes', 'expressions'];
const supportedFeatures = new Set(schema.properties.requiredFeatures.items.enum);

export function requireSupportedCharacter(character) {
  if (character?.schemaVersion !== 1 || !Array.isArray(character.requiredFeatures) ||
      character.requiredFeatures.some(feature => !supportedFeatures.has(feature))) {
    throw new Error('Unsupported character features');
  }
}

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

function checkMesh(mesh, bones, path, errors, meshFk) {
  if (mesh.vertices.length < 3) errors.push(path + '.vertices: at least three vertices required');
  if (mesh.triangles.length === 0) errors.push(path + '.triangles: at least one triangle required');

  if (meshFk && (mesh.vertices.length > maxMeshVertices || mesh.triangles.length > maxMeshTriangles)) {
    errors.push(path + ': mesh exceeds the vertex or triangle limit');
    return;
  }
  mesh.vertices.forEach((vertex, index) => {
    const weightsPath = path + '.vertices[' + index + '].weights';
    unique(vertex.weights.map(({ boneId }) => boneId), weightsPath, errors);
    let total = 0;
    for (const { boneId, value } of vertex.weights) {
      requireReference(bones, boneId, weightsPath, errors);
      total += value;
    }
    if (meshFk && (vertex.weights.length > maxMeshInfluences || vertex.weights.some(weight => weight.value <= 0))) {
      errors.push(weightsPath + ': expected up to four positive weights');
    }
    if (Math.abs(total - 1) > 1e-6) errors.push(weightsPath + ': values must sum to one');
  });

  const seenTriangles = new Set();
  mesh.triangles.forEach((triangle, index) => {
    const trianglePath = path + '.triangles[' + index + ']';
    if (triangle.length !== 3 || new Set(triangle).size !== 3 ||
        triangle.some(vertex => vertex >= mesh.vertices.length)) {
      errors.push(trianglePath + ': expected three distinct, existing vertex indices');
      return;
    }
    const [a, b, c] = triangle.map(vertex => mesh.vertices[vertex]);
    const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (!Number.isFinite(area) || Math.abs(area) <= (meshFk ? 1e-8 : 0)) errors.push(trianglePath + ': degenerate triangle');
    if (meshFk) {
      const key = triangle.toSorted((a, b) => a - b).join(',');
      if (seenTriangles.has(key)) errors.push(trianglePath + ': duplicate triangle');
      seenTriangles.add(key);
    }
  });
}

// Validate parsed JSON before resolving any asset paths.
export function validateCharacter(document) {
  const errors = validateInstance(document, schema);
  if (errors.length) return errors;

  const features = new Set(document.requiredFeatures);
  const rigid = features.has('rigidFk');
  const meshFk = features.has('meshFk');
  unique(document.requiredFeatures, '$.requiredFeatures', errors);
  for (const feature of FEATURES) {
    if (features.has(feature) !== (document[feature].length > 0)) {
      errors.push('$.requiredFeatures: must match populated sections (' + feature + ')');
    }
  }

  if (features.has('partTransforms') !== document.parts.some(part => part.transform)) {
    errors.push('$.requiredFeatures: must match parts with transforms');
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
  const meshedParts = new Set(document.meshes.map(mesh => mesh.partId));
  if (meshFk && (!rigid || !document.meshes.length ||
      document.meshes.reduce((sum, mesh) => sum + mesh.vertices.length, 0) > maxSceneVertices)) {
    errors.push('$.requiredFeatures: meshFk requires rigidFk and meshes within the vertex limit');
  }

  document.bones.forEach((bone, index) => {
    if (bone.parentId !== null) requireReference(bones, bone.parentId, '$.bones[' + index + '].parentId', errors);
  });
  checkBoneParents(bones, errors);
  if (rigid) {
    try {
      if (!document.bones.length || Boolean(document.meshes.length) !== meshFk) {
        throw new Error('rigidFk requires bones and meshFk when meshes are present');
      }
      const graph = orderBones(document.bones, true);
      const trial = poseEntries(graph, document.trialPose ?? []);
      for (const pose of [undefined, trial]) {
        const world = evaluateBones(graph, pose);
        for (const part of document.parts) {
          const bone = world.get(part.boneId);
          if (!bone) continue;
          const [x, y] = mapPoint(bone, part.x, part.y);
          if (!Number.isFinite(Math.abs(x) + Math.abs(y) +
              Math.abs(part.pivotX * (part.transform?.scaleX ?? 1)) +
              Math.abs(part.pivotY * (part.transform?.scaleY ?? 1)))) throw new Error('rigidFk placement overflows');
        }
      }
    } catch (error) { errors.push('$.rigidFk: ' + error.message); }
  } else if (document.trialPose !== undefined || document.bones.some(bone => bone.length !== undefined)) {
    errors.push('$.requiredFeatures: requires rigidFk');
  }

  document.parts.forEach((part, index) => {
    const path = '$.parts[' + index + ']';
    requireReference(assets, part.assetId, path + '.assetId', errors);
    if (part.boneId !== null) requireReference(bones, part.boneId, path + '.boneId', errors);
    if (part.transform && !rigid && (part.boneId !== null || meshedParts.has(part.id))) {
      errors.push(path + '.transform: requires an unbound part without a mesh');
    }
    if (part.transform && !Number.isFinite(Math.abs(part.x) + Math.abs(part.y) +
        Math.abs(part.pivotX * part.transform.scaleX) + Math.abs(part.pivotY * part.transform.scaleY))) {
      errors.push(path + '.transform: placement overflows');
    }
  });

  document.meshes.forEach((mesh, index) => {
    const path = '$.meshes[' + index + ']';
    requireReference(parts, mesh.partId, path + '.partId', errors);
    checkMesh(mesh, bones, path, errors, meshFk);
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
