import { restGeometry } from '../phase4/rig.mjs';

const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const regions = ['body', 'face', 'hair', 'clothing', 'ornament', 'fixed', 'unknown'];
const sides = ['left', 'right', 'unspecified'];
const kinds = ['rigid', 'deform', 'swing', 'fixed', 'unresolved'];
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const isPoint = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

export function placementKey(part) {
  const { rotationDeg, scaleX, scaleY, flipX } = part.transform;
  return JSON.stringify([part.assetId, part.x, part.y, part.pivotX, part.pivotY, rotationDeg, scaleX, scaleY, flipX,
    part.cutout?.maskId ?? null]);
}

export function layerOrderKey(parts) {
  return parts.map(part => [part.id, part.groupId]);
}

export function sameLayerOrder(first, second) {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function registerImportedParts(state, parts, priorParts, matchImage) {
  if (!parts.length) return;
  const before = layerOrderKey(priorParts);
  const inheritOrder = !before.length || sameLayerOrder(state.assembly?.order, before);
  state.assembly ??= { parts: {} };
  for (const part of parts) {
    state.assembly.parts[part.id] = { placement: placementKey(part), matchImage, binding: part.boneId ?? null };
  }
  if (inheritOrder) state.assembly.order = layerOrderKey(state.parts);
}

export function pruneAssembly(state, previous) {
  if (!state.assembly) return;
  const parts = new Map(state.parts.map(part => [part.id, part]));
  const bones = new Set((state.bones ?? []).map(bone => bone.id));
  for (const [id, entry] of Object.entries(state.assembly.parts)) {
    const part = parts.get(id);
    if (!part) {
      delete state.assembly.parts[id];
      continue;
    }
    if (entry.placement !== undefined && entry.placement !== placementKey(part)) {
      entry.placement = placementKey(part);
      entry.manualPlacement = true;
      entry.matchImage = false;
    }
    if (entry.influences) entry.influences = entry.influences.filter(bone => bones.has(bone));
    if (entry.swing && !bones.has(entry.swing.parentId)) delete entry.swing;
  }
  if (state.assembly.joints) for (const key of Object.keys(state.assembly.joints)) {
    if (!bones.has(key.split(':')[0])) delete state.assembly.joints[key];
  }
  if (state.assembly.joints && previous?.bones?.length && state.bones?.length &&
      JSON.stringify(previous.bones) !== JSON.stringify(state.bones)) {
    const before = restGeometry(previous).points, after = restGeometry(state).points;
    for (const key of Object.keys(state.assembly.joints)) {
      const a = before.get(key), b = after.get(key);
      if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6) state.assembly.joints[key] = 'confirmed';
    }
  }
  if (state.assembly.order) state.assembly.order = state.assembly.order.filter(([id]) => parts.has(id));
}

export function validateAssemblyState(state, version) {
  const data = state.assembly;
  if (data === undefined) return;
  if (version !== 3 || !isRecord(data) || !isRecord(data.parts)) throw new Error('自動組み立ての保存情報が不正です。');
  const parts = new Set(state.parts.map(part => part.id));
  const bones = new Set((state.bones ?? []).map(bone => bone.id));
  if (data.originalHash !== undefined && (typeof data.originalHash !== 'string' || !hashPattern.test(data.originalHash))) {
    throw new Error('組み立て時の原画の情報が不正です。');
  }
  if (data.order !== undefined && (!Array.isArray(data.order) || data.order.length > parts.size ||
      data.order.some(item => !Array.isArray(item) || item.length !== 2 || !parts.has(item[0]) ||
        (item[1] !== null && typeof item[1] !== 'string')) ||
      new Set(data.order.map(item => item[0])).size !== data.order.length)) {
    throw new Error('組み立て時の重なり順の情報が不正です。');
  }
  for (const [id, entry] of Object.entries(data.parts)) {
    const tag = entry?.tag;
    const swing = entry?.swing;
    const deformation = entry?.deformation;
    if (!parts.has(id) || !idPattern.test(id) || !isRecord(entry) ||
        (entry.placement !== undefined && (typeof entry.placement !== 'string' || entry.placement.length > 600)) ||
        (entry.matchImage !== undefined && typeof entry.matchImage !== 'boolean') ||
        (entry.manualPlacement !== undefined && typeof entry.manualPlacement !== 'boolean') ||
        (entry.binding != null && typeof entry.binding !== 'string') ||
        (entry.placedFor !== undefined && (typeof entry.placedFor !== 'string' || !hashPattern.test(entry.placedFor))) ||
        (tag !== undefined && (!isRecord(tag) || !regions.includes(tag.region) || !sides.includes(tag.side) ||
          !kinds.includes(tag.kind) || typeof tag.part !== 'string' || tag.part.length > 64 ||
          (tag.group !== undefined && (typeof tag.group !== 'string' || tag.group.length > 190)))) ||
        (entry.influences !== undefined && (!Array.isArray(entry.influences) || entry.influences.length > 8 ||
          entry.influences.some(bone => !bones.has(bone)) || new Set(entry.influences).size !== entry.influences.length)) ||
        (swing !== undefined && (!isRecord(swing) || !bones.has(swing.parentId) || !isPoint(swing.root) || !isPoint(swing.tip))) ||
        (deformation !== undefined && (!isRecord(deformation) || typeof deformation.meshId !== 'string' ||
          !idPattern.test(deformation.meshId) || typeof deformation.input !== 'string' || !hashPattern.test(deformation.input) ||
          typeof deformation.output !== 'string' || !hashPattern.test(deformation.output)))) {
      throw new Error('パーツの組み立て情報が不正です。');
    }
  }
  if (data.joints !== undefined && (!isRecord(data.joints) || Object.entries(data.joints).some(([key, value]) => {
    const [bone, end] = key.split(':');
    return !bones.has(bone) || !['start', 'end'].includes(end) ||
      !['detected', 'estimated', 'corrected', 'confirmed'].includes(value);
  }))) throw new Error('組み立て時の関節の情報が不正です。');
}
