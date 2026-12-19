import { editProject, verifyProjectStructure } from '../phase2a/project.mjs';
import { renderMask } from '../phase3a/mask.mjs';
import { restGeometry } from '../phase4/rig.mjs';
import { ikChains } from '../phase5/ik.mjs';
import { maxSceneVertices } from '../phase6/mesh.mjs';
import { diagnoseMesh, visibleTriangles } from './diagnostics.mjs';
import { deformationEvidence, partInputSignature, signature } from './evidence.mjs';
import { automaticVertexBudget, meshOptions } from './meshPlan.mjs';
import { probePoses, proposeIk } from './poses.mjs';

export const meshSignature = ({ vertices, columns, rows, focus }) => signature([columns, rows, focus, vertices.map(vertex => vertex.weights)]);

export async function planDeformation(base, { rasters = new Map(), signal, targetIds, onPart } = {}) {
  signal?.throwIfAborted();
  const state = base.present;
  const geometry = state.bones?.length ? restGeometry(state) : null;
  const chains = geometry ? ikChains(geometry) : [];
  const targets = targetIds && new Set(targetIds);
  const records = { ...base.meshRecords };
  const originalRaster = rasters.get(state.original?.assetId);
  const rows = [], changes = [];
  let sceneTotal = state.parts.reduce((count, part) => count + (records[part.meshId]?.vertices.length ?? 0), 0);
  let autoTotal = state.parts.reduce((count, part) => count +
    (state.assembly?.parts[part.id]?.deformation?.meshId === part.meshId && part.meshId
      ? records[part.meshId].vertices.length : 0), 0);
  const ikByChain = new Map();
  for (const part of state.parts) {
    if (!part.visible || (targets && !targets.has(part.id))) continue;
    signal?.throwIfAborted();
    await onPart?.(part);
    signal?.throwIfAborted();
    const row = { id: part.id, name: part.name, mode: 'held' };
    rows.push(row);
    const asset = base.assets[part.assetId], raster = rasters.get(part.assetId);
    const previous = state.assembly?.parts[part.id]?.deformation, existing = records[part.meshId];
    if (part.meshId || previous) {
      if (!existing || previous?.meshId !== part.meshId || previous.output !== await meshSignature(existing)) {
        Object.assign(row, { mode: 'preserved', reason: '今の曲がり方を使用します。' });
        continue;
      }
    }
    const mask = part.cutout && renderMask(base.masks[part.cutout.maskId], base.tiles, asset);
    const value = deformationEvidence(base, part, geometry, chains, raster, originalRaster, mask);
    Object.assign(row, { mode: value.mode, region: value.tag.region, reason: value.reason });
    if (value.mode !== 'mesh') continue;
    const { chain } = value;
    const input = await partInputSignature(base, part, value, geometry);
    const { ik, samples } = ikByChain.get(chain.key) ?? (() => {
      const ik = proposeIk(base, geometry, chain);
      const candidateState = ik.limit ? { ...state, poseLimits: { ...state.poseLimits, [chain.b.id]: ik.limit } } : state;
      const samples = probePoses(candidateState, geometry, chains, chain, ik.direction);
      const result = { ik, samples };
      ikByChain.set(chain.key, result);
      return result;
    })();
    const oldCount = existing?.vertices.length ?? 0;
    const budget = Math.min(automaticVertexBudget - autoTotal, maxSceneVertices - sceneTotal) + oldCount;
    let chosen;
    for (const option of meshOptions(part, asset, value, geometry, budget, raster.meshBounds)) {
      const active = visibleTriangles(part, asset, raster, option.mesh, value.visible);
      if (!active.size) continue;
      const diagnostics = diagnoseMesh(option, samples, active);
      row.diagnostics = diagnostics;
      if (diagnostics.some(sample => sample.unsafe) ||
          !diagnostics.some(sample => sample.requested && sample.actual >= 29.9 && sample.pose)) continue;
      chosen = option;
      break;
    }
    if (!chosen) {
      row.mode = 'held';
      row.reason = row.diagnostics ? '試しに曲げたときに形や固定を保てませんでした。'
        : '今の素材では、曲げる場所を安全に分けられませんでした。';
      continue;
    }
    const { mesh } = chosen, output = await meshSignature(mesh);
    Object.assign(row, { vertices: mesh.vertices.length, triangles: mesh.triangles.length, distal: chosen.distal });
    if (previous?.output === output && !ik.limit && !ik.bend) continue;
    const meshId = previous?.output === output ? existing.id : mesh.id;
    records[meshId] = meshId === mesh.id ? mesh : existing;
    changes.push({ id: part.id, meshId, input, output, ik, chain });
    autoTotal += mesh.vertices.length - oldCount;
    sceneTotal += mesh.vertices.length - oldCount;
  }
  signal?.throwIfAborted();
  const result = changes.length ? editProject(base, draft => {
    draft.assembly ??= { parts: {} };
    for (const { id, meshId, input, output, ik, chain } of changes) {
      draft.parts.find(part => part.id === id).meshId = meshId;
      const entry = draft.assembly.parts[id] ??= {};
      entry.deformation = { meshId, input, output };
      if (ik.bend) (draft.ikBends ??= {})[chain.key] = ik.bend;
      if (ik.limit) (draft.poseLimits ??= {})[chain.b.id] = ik.limit;
    }
  }, [], {}, base.savedPoseRecords, records) : base;
  if (result !== base) verifyProjectStructure(result);
  return { base, result, rows, autoTotal };
}

export function acceptDeformation(project, plan) {
  if (project !== plan.base) throw new Error('素材や骨格が変わりました。動かす設定を作り直してください。');
  return plan.result;
}
