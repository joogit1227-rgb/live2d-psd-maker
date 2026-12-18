import { idPattern } from '../phase4/rig.mjs';
import { maxMeshInfluences, maxSceneVertices, meshBoneIds, meshGrid } from './mesh.mjs';

const maxStoredVertices = 262144;
const states = project => [...project.past, project.present, ...project.future];

function references(state) {
  return state.parts.filter(part => Object.hasOwn(part, 'meshId'));
}

export function retainProjectMeshes(project, records) {
  const ids = new Set(states(project).flatMap(state => references(state).map(part => part.meshId)));
  if (ids.size) project.meshRecords = Object.fromEntries([...ids].map(id => [id, records?.[id]]));
  else delete project.meshRecords;
}

export function verifyMeshReferences(state, records, version, checked = new Map()) {
  const parts = references(state);
  if (!parts.length) return;
  if (version !== 3) throw new Error('メッシュにはプロジェクト形式v3が必要です。');
  const bones = new Set((state.bones ?? []).map(bone => bone.id));
  let vertices = 0;
  for (const part of parts) {
    const record = Object.hasOwn(records, part.meshId) && records[part.meshId];
    if (!record || record.partId !== part.id || record.assetId !== part.assetId) {
      throw new Error('メッシュとパーツ・素材の組み合わせが不正です。');
    }
    vertices += record.vertices.length;
    if (!checked.has(record.id)) checked.set(record.id, meshBoneIds(record));
    for (const id of checked.get(record.id)) {
      if (!bones.has(id)) {
        throw Object.assign(new Error(part.name + 'のメッシュで使用中のボーンです。先にメッシュの影響度を変更してください。'),
          { meshPartId: part.id });
      }
    }
  }
  if (vertices > maxSceneVertices) throw new Error('全パーツのメッシュ頂点は32,768点までです。');
}

export function verifyProjectMeshes(project) {
  const records = Object.hasOwn(project, 'meshRecords') ? project.meshRecords : {};
  if (!records || typeof records !== 'object' || Array.isArray(records) ||
      (Object.keys(records).length > 0 && project.version !== 3)) throw new Error('メッシュの保存形式が不正です。');
  let vertices = 0;
  for (const [id, mesh] of Object.entries(records)) {
    const asset = Object.hasOwn(project.assets, mesh?.assetId) && project.assets[mesh.assetId];
    if (!asset || !idPattern.test(id) || mesh.id !== id || typeof mesh.partId !== 'string' ||
        !Array.isArray(mesh.vertices) || !Array.isArray(mesh.triangles)) throw new Error('メッシュの保存内容が不正です。');
    vertices += mesh.vertices.length;
    if (vertices > maxStoredVertices) throw new Error('履歴を含むメッシュ頂点は262,144点までです。');
    const grid = meshGrid(asset.width, asset.height, mesh.columns, mesh.rows, mesh.focus);
    if (grid.vertices.length !== mesh.vertices.length || grid.triangles.length !== mesh.triangles.length ||
        mesh.triangles.some((face, i) => !Array.isArray(face) || face.length !== 3 ||
          grid.triangles[i].some((vertex, j) => vertex !== face[j]))) throw new Error('メッシュの三角形が不正です。');
    for (const [i, vertex] of mesh.vertices.entries()) {
      if (!vertex || ['x', 'y', 'u', 'v'].some(key => vertex[key] !== grid.vertices[i][key]) ||
          !Array.isArray(vertex.weights) || vertex.weights.length < 1 || vertex.weights.length > maxMeshInfluences ||
          vertex.weights.some(weight => !weight || typeof weight.boneId !== 'string' || !idPattern.test(weight.boneId) ||
            !Number.isFinite(weight.value) || weight.value <= 0 || weight.value > 1) ||
          new Set(vertex.weights.map(weight => weight.boneId)).size !== vertex.weights.length ||
          Math.abs(vertex.weights.reduce((sum, weight) => sum + weight.value, 0) - 1) > 1e-6) {
        throw new Error('メッシュの頂点・画像座標・影響度が不正です。');
      }
    }
  }
  const ids = new Set(), checked = new Map();
  for (const state of states(project)) {
    verifyMeshReferences(state, records, project.version, checked);
    for (const part of references(state)) ids.add(part.meshId);
  }
  if (Object.keys(records).some(id => !ids.has(id))) throw new Error('参照されていないメッシュがあります。');
}

export function verifyMeshHistorySize(records) {
  if (Object.values(records ?? {}).reduce((sum, mesh) => sum + mesh.vertices.length, 0) > maxStoredVertices) {
    throw new Error('履歴を含むメッシュ頂点の上限に達しました。分割数を減らしてください。');
  }
}
