import { editProject, validPlacement, verifyProjectStructure } from '../phase2a/project.mjs';
import { assemblyGeometry, proposeAssignment } from './assignment.mjs';
import { checkSourcePlacement, matchImagePlacement, placedBounds } from './placement.mjs';
import { classifyPart, proposeLayerOrder } from './parts.mjs';
import { proposeSkeleton } from './skeleton.mjs';
import { layerOrderKey, placementKey, sameLayerOrder } from './state.mjs';

function planPart(part, assets, original, previous, rasters) {
  const asset = assets[part.assetId];
  const raster = rasters.get(part.assetId);
  const tag = classifyPart(part, asset, original);
  const originalRaster = rasters.get(original?.id);
  const samePlacement = previous?.placement === placementKey(part);
  const originalChanged = previous?.placedFor && previous.placedFor !== original?.sha256;
  const manual = samePlacement && previous?.manualPlacement;
  const alreadyPlaced = samePlacement && previous?.placedFor && !originalChanged;
  const protectedPlacement = part.locked || part.meshId || part.cutout || tag.kind === 'fixed' || manual ||
    (previous?.placement && !samePlacement) || originalChanged;
  const psd = asset.source?.kind === 'psd';
  const hasSource = tag.trusted && asset.source?.kind === 'gemini';
  let adjustment;
  const sourceSupported = hasSource && checkSourcePlacement(originalRaster, raster, part).supported;
  if (!protectedPlacement && !tag.stale && previous?.matchImage && !previous.placedFor && !sourceSupported && !psd) {
    const proposed = matchImagePlacement(originalRaster, raster, part);
    if (proposed && validPlacement({ ...part, ...proposed }, asset)) adjustment = proposed;
  }
  const bounds = placedBounds({ ...part, ...adjustment }, asset, raster);
  const placement = adjustment ? 'matched' : manual ? 'manual' : sourceSupported ? 'source' :
    psd || protectedPlacement || alreadyPlaced ? 'preserved' : 'unresolved';
  const placed = !originalChanged && Boolean(adjustment || manual || alreadyPlaced || sourceSupported);
  return { id: part.id, name: part.name, asset, tag, adjustment, bounds, placed, placement, previous };
}

function savedTag(tag) {
  const { part, side, region, kind, group } = tag;
  return { part, side, region, kind, ...(group && { group }) };
}

function stageProject(base, results, order, skeleton, original, ownsOrder) {
  const next = editProject(base, state => {
    if (skeleton.skeleton) Object.assign(state, skeleton.skeleton);
    if (!results.length && !skeleton.skeleton) return;
    state.assembly ??= { parts: {} };
    if (original) state.assembly.originalHash = original.sha256;
    if (skeleton.joints) state.assembly.joints = skeleton.joints;
    const parts = new Map(state.parts.map(part => [part.id, part]));
    for (const row of results) {
      const part = parts.get(row.id);
      if (part.locked || part.meshId) continue;
      const { assignment, adjustment } = row;
      const record = state.assembly.parts[part.id] ??= {};
      if (adjustment) {
        Object.assign(part, adjustment);
        record.placement = placementKey(part);
        record.placedFor = original.sha256;
      }
      record.tag = savedTag(row.tag);
      if (assignment.status === 'assigned') {
        part.boneId = assignment.boneId;
        record.binding = assignment.boneId;
      }
      if (assignment.influences) record.influences = assignment.influences;
      else if (assignment.status !== 'preserved') delete record.influences;
      if (assignment.swing) record.swing = assignment.swing;
      else if (assignment.status !== 'preserved') delete record.swing;
    }
    state.parts = order.map(id => parts.get(id));
    if (ownsOrder) state.assembly.order = layerOrderKey(state.parts);
  });
  verifyProjectStructure(next);
  return next;
}

export async function planAssembly(project, { rasters = new Map(), detect, signal, targetIds, onPart } = {}) {
  signal?.throwIfAborted();
  const state = project.present;
  const original = project.assets[state.original?.assetId];
  const selected = targetIds ? new Set(targetIds) : null;
  const rows = [];
  for (const part of state.parts) {
    if (!part.visible || (selected && !selected.has(part.id))) continue;
    signal?.throwIfAborted();
    await onPart?.(part, rows.length);
    const previous = state.assembly?.parts[part.id];
    rows.push(planPart(part, project.assets, original, previous, rasters));
  }
  const byId = new Map(state.parts.map(part => [part.id, part]));
  const ownsOrder = sameLayerOrder(state.assembly?.order, layerOrderKey(state.parts));
  const eligible = new Set(rows.filter(row => ownsOrder && row.previous && row.asset.source?.kind !== 'psd' &&
    !row.tag.stale && row.tag.kind !== 'fixed').map(row => row.id));
  const layers = proposeLayerOrder(state.parts, new Map(rows.map(row => [row.id, row])), eligible);
  const skeleton = rows.length ? await proposeSkeleton(state, original, detect, signal) : {};
  signal?.throwIfAborted();
  const rig = assemblyGeometry(skeleton.skeleton ? { ...state, ...skeleton.skeleton } : state);
  for (const row of rows) {
    const part = byId.get(row.id);
    row.assignment = row.tag.stale ? { status: 'unresolved', reason: 'この素材を作った原画が現在の原画と異なります。' }
      : proposeAssignment(part, row, rig, row.previous);
    row.layerWarning = layers.warnings.includes(row.id) || (layers.conflict && eligible.has(row.id));
  }
  const result = stageProject(project, rows, layers.order, skeleton, original, ownsOrder);
  return { base: project, result, warning: skeleton.warning,
    rows: rows.map(({ id, name, tag, placement, assignment, layerWarning }) =>
      ({ id, name, region: tag.region, placement, assignment: assignment.status, reason: assignment.reason, layerWarning })) };
}

export function acceptAssembly(project, plan) {
  if (project !== plan.base) throw new Error('原画や素材が変わりました。組み立てをやり直してください。');
  return plan.result;
}

export function refineAssembly(plan, edit) {
  const draft = editProject(plan.result, edit);
  if (draft === plan.result) return plan;
  const result = plan.result === plan.base ? draft : { ...draft, past: plan.result.past, future: plan.result.future };
  verifyProjectStructure(result);
  return { ...plan, result };
}
