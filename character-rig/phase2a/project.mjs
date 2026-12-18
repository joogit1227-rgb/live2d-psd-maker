import { pruneAssembly, validateAssemblyState } from '../phase-r2/state.mjs';
import { validateCharacter } from '../contract/characterValidation.mjs';
import { imagePoint, imageTransform, neutralTransform } from '../phase1/desktop/scene.mjs';
import { croppedPlacement, decodeTile, tileSize, verifyPolygon } from '../phase3a/mask.mjs';
import { exportMasked } from '../phase3a/bitmap.mjs';
import { evaluateBones, identity, transformPartBetween, validateRigState } from '../phase4/rig.mjs';
import { pruneIkBends, validateIkBends } from '../phase5/ik.mjs';
import { reconcilePoseConstraints, validatePoseConstraints } from '../phase5/posePins.mjs';
import { retainSavedPoses, verifyPoseLibrary } from '../phase5/savedPoses.mjs';
import { retainProjectMeshes, verifyMeshHistorySize, verifyMeshReferences, verifyProjectMeshes } from '../phase6/projectMeshes.mjs';

export const projectKind = 'character-rig-project';
export const runtimeKind = 'character-rig-preview';
export const maxFileBytes = 256 * 1024 * 1024;
const maxImageBytes = 32 * 1024 * 1024;
const maxPixels = 4096 * 4096;
const historyLimit = 100;
const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const newId = prefix => prefix + '-' + crypto.randomUUID();
const validId = id => typeof id === 'string' && idPattern.test(id);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const opacity = value => finite(value) && value >= 0 && value <= 1;
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function validPartSource(source, asset) {
  return source && ['psd', 'see-through', 'gemini'].includes(source.kind) &&
    isHash(source.sha256) && source.sha256 === asset?.sha256 &&
    (source.inputSha256 === undefined || isHash(source.inputSha256)) &&
    (source.requestImageSha256 === undefined || isHash(source.requestImageSha256)) &&
    (source.referenceImageSha256 === undefined || isHash(source.referenceImageSha256)) &&
    (source.model === undefined || (typeof source.model === 'string' && /^[a-z0-9.-]{1,80}$/.test(source.model))) &&
    (source.template === undefined || (typeof source.template === 'string' && /^[a-z0-9./@-]{1,100}$/.test(source.template))) &&
    (source.stage === undefined || ['body', 'hair', 'split', 'legacy'].includes(source.stage)) &&
    (source.jobId === undefined || (typeof source.jobId === 'string' && /^[0-9a-f-]{36}$/.test(source.jobId))) &&
    (source.slot === undefined || (typeof source.slot === 'string' && /^[0-9]+(?::[0-9]+)?$/.test(source.slot))) &&
    (source.part === undefined || (typeof source.part === 'string' && /^[a-z]+-\d+$/.test(source.part))) &&
    (source.parentPartId === undefined || validId(source.parentPartId)) &&
    Object.keys(source).every(key => ['kind', 'sha256', 'inputSha256', 'requestImageSha256', 'referenceImageSha256', 'model', 'template', 'stage', 'jobId', 'slot', 'part', 'parentPartId'].includes(key));
}
function validMaterialRect(rect) {
  return rect && [rect.left, rect.top, rect.width, rect.height].every(finite) && rect.width > 0 && rect.height > 0;
}

function validPartMaterial(material, asset, assets) {
  if (!material || asset.source?.kind !== 'gemini') return false;
  const { partId, side, splitIndex, splitCount, originalAssetId, placement, drawOrder, visible } = material;
  return partId === asset.source.part && typeof partId === 'string' &&
    ['left', 'right', 'unspecified'].includes(side) &&
    Number.isInteger(splitIndex) && Number.isInteger(splitCount) && splitIndex >= 1 && splitIndex <= splitCount && splitCount <= 6 &&
    validId(originalAssetId) && isHash(asset.source.inputSha256) &&
    Object.hasOwn(assets, originalAssetId) && assets[originalAssetId].sha256 === asset.source.inputSha256 &&
    validMaterialRect(placement) && (visible === undefined || validMaterialRect(visible)) && Number.isInteger(drawOrder);
}

const dimensions = ({ width, height }) => Number.isInteger(width) && Number.isInteger(height) &&
  width > 0 && height > 0 && width * height <= maxPixels;

export function bytesToBase64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function base64ToBytes(data) {
  if (typeof data !== 'string' || !data.length) throw new Error('画像データがありません。');
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(data);
  return Uint8Array.from(atob(data), value => value.charCodeAt(0));
}

export async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function imageType(bytes) {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png';
  if ([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80].every((byte, index) =>
    (index >= 4 && index <= 7) || bytes[index] === byte)) return 'image/webp';
  throw new Error('PNGまたはWebPの画像を選んでください。');
}

export async function decodeImage(bytes, mime) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  if (!dimensions(bitmap)) {
    bitmap.close();
    throw new Error('画像の画素数が上限を超えています。');
  }
  return bitmap;
}

export async function readImage(file, decode = decodeImage) {
  if (!file.size || file.size > maxImageBytes) throw new Error('画像は1枚32 MiBまでです。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = imageType(bytes);
  const image = await decode(bytes, mime);
  try {
    if (!dimensions(image)) throw new Error('画像の寸法が不正です。');
    return {
      id: newId('image'), name: file.name, mime, provenance: 'manual-import',
      width: image.width, height: image.height, byteLength: bytes.length,
      sha256: await sha256(bytes), data: bytesToBase64(bytes),
    };
  } finally {
    image.close?.();
  }
}

export function newProject() {
  return {
    kind: projectKind, version: 1, id: newId('project'), assets: {},
    present: { canvas: { width: 1024, height: 1024 }, original: null, groups: [], parts: [] },
    past: [], future: [],
  };
}

export function makePart(asset, canvas) {
  return {
    id: newId('part'), assetId: asset.id, name: asset.name.replace(/\.[^.]+$/, '').trim() || asset.name,
    groupId: null, locked: false, visible: true, opacity: 1, x: canvas.width / 2, y: canvas.height / 2,
    pivotX: asset.width / 2, pivotY: asset.height / 2, transform: { ...neutralTransform },
  };
}

export function changePivot(part, pivotX, pivotY) {
  const [x, y] = imagePoint(imageTransform(part), pivotX, pivotY);
  return { ...part, x, y, pivotX, pivotY };
}

export function validPlacement(part, asset) {
  const t = part.transform;
  return [part.x, part.y, part.pivotX, part.pivotY].every(finite) &&
    t && finite(t.rotationDeg) && Math.abs(t.rotationDeg) <= 360 &&
    [t.scaleX, t.scaleY].every(value => finite(value) && value >= 1e-6 && value <= 10000) &&
    typeof t.flipX === 'boolean' && opacity(part.opacity) &&
    Number.isFinite(Math.abs(part.x) + Math.abs(part.y) +
      (Math.abs(part.pivotX) + asset.width) * t.scaleX +
      (Math.abs(part.pivotY) + asset.height) * t.scaleY);
}

function usedAssets(project) {
  const ids = new Set();
  for (const state of [...project.past, project.present, ...project.future]) {
    if (state.original) ids.add(state.original.assetId);
    if (state.rigReference) ids.add(state.rigReference.assetId);
    for (const part of state.parts) {
      ids.add(part.assetId);
      if (part.material) ids.add(part.material.originalAssetId);
    }
  }
  return ids;
}

export function editProject(project, edit, additions = [], maskAdditions = {}, poseRecords = project.savedPoseRecords,
    meshRecords = project.meshRecords) {
  const present = structuredClone(project.present);
  edit(present);
  pruneIkBends(present);
  reconcilePoseConstraints(project.present, present);
  pruneAssembly(present, project.present);
  if (JSON.stringify(present) === JSON.stringify(project.present)) return project;
  const next = { ...project, present, past: [...project.past, project.present].slice(-historyLimit), future: [] };
  retainSavedPoses(next, poseRecords);
  const assets = { ...project.assets, ...Object.fromEntries(additions.map(asset => [asset.id, asset])) };
  next.assets = Object.fromEntries([...usedAssets(next)].map(id => [id, assets[id]]));
  const rigVersion = present.bones !== undefined || present.rigReference !== undefined || present.assembly !== undefined;
  verifyMeshReferences(present, meshRecords ?? {}, project.version === 3 || rigVersion ? 3 : project.version);
  retainProjectMeshes(next, meshRecords);
  verifyMeshHistorySize(next.meshRecords);
  if (project.version >= 2 || maskAdditions.masks || rigVersion) {
    next.version = project.version === 3 || rigVersion ? 3 : 2;
    const masks = { ...project.masks };
    for (const [id, mask] of Object.entries(maskAdditions.masks ?? {})) {
      const { width, height } = assets[mask.assetId];
      masks[id] = { ...mask, width, height };
    }
    const tiles = { ...project.tiles, ...maskAdditions.tiles };
    const ids = new Set();
    const tileIds = new Set();
    for (const state of [...next.past, next.present, ...next.future]) {
      for (const part of state.parts) if (part.cutout) ids.add(part.cutout.maskId);
    }
    for (const id of ids) {
      for (const tile of Object.values(masks[id].seed ?? {})) tileIds.add(tile);
      for (const tile of Object.values(masks[id].overrides)) tileIds.add(tile);
    }
    next.masks = Object.fromEntries([...ids].map(id => [id, masks[id]]));
    next.tiles = Object.fromEntries([...tileIds].map(id => [id, tiles[id]]));
  }
  return next;
}

export function maskFor(project, part) {
  return part?.cutout ? project.masks[part.cutout.maskId] : undefined;
}

export function newMask(assetId, polygon = null) {
  return { assetId, polygon, seed: null, overrides: {}, outside: false };
}

export function recordMask(mask, part, tiles = {}, source = part.cutout) {
  const id = newId('mask');
  return {
    part: { ...part, cutout: { maskId: id, method: source?.method ?? 'paint', parentPartId: source?.parentPartId ?? null } },
    masks: { [id]: mask }, tiles,
  };
}

export function undo(project) {
  if (!project.past.length) return project;
  return { ...project, present: project.past.at(-1), past: project.past.slice(0, -1),
    future: [project.present, ...project.future] };
}

export function redo(project) {
  if (!project.future.length) return project;
  return { ...project, present: project.future[0], past: [...project.past, project.present],
    future: project.future.slice(1) };
}

function indexIds(list) {
  if (!Array.isArray(list)) throw new Error('一覧の形式が不正です。');
  const ids = new Set(list.map(item => item?.id));
  if (ids.size !== list.length || ![...ids].every(validId)) throw new Error('IDの重複または不正なIDがあります。');
  return ids;
}

export function validateRigReference(reference, asset) {
  if (!reference || asset?.mime !== 'image/png' || reference.assetId !== asset.id ||
      ![reference.x, reference.y, reference.scale, reference.opacity].every(finite) ||
      !opacity(reference.opacity) || reference.scale <= 0 || reference.scale > 10000 ||
      !Number.isFinite(Math.abs(reference.x) + Math.abs(reference.y) + Math.max(asset.width, asset.height) * reference.scale) ||
      typeof reference.visible !== 'boolean' || typeof reference.locked !== 'boolean' ||
      !['normal', 'screen'].includes(reference.blend)) {
    throw new Error('骨格参照画像の設定が不正です。PNGと正の倍率を指定してください。');
  }
}

function verifyState(state, assets, masks, lineage, version) {
  if (!state?.canvas || !dimensions(state.canvas)) throw new Error('キャンバスの寸法が不正です。');
  const groups = indexIds(state.groups);
  indexIds(state.parts);
  if (state.bones !== undefined) {
    if (version !== 3) throw new Error('骨格にはプロジェクト形式v3が必要です。');
    validateRigState(state);
  } else if (state.trialPose !== undefined || state.jointLinks !== undefined || state.symmetryAxis !== undefined ||
      state.parts.some(part => part.boneId != null)) {
    throw new Error('骨格の参照がありません。');
  }
  validateIkBends(state);
  if (state.groundGuide !== undefined && version !== 3) throw new Error('地面の目安にはプロジェクト形式v3が必要です。');
  validatePoseConstraints(state);
  validateAssemblyState(state, version);
  if (state.groups.some(group => typeof group.name !== 'string' || !group.name.trim())) {
    throw new Error('グループ名が不正です。');
  }
  const original = state.original;
  if (original !== null && (!original || !Object.hasOwn(assets, original.assetId) ||
      !['front', 'back'].includes(original.layer) || typeof original.visible !== 'boolean' || !opacity(original.opacity))) {
    throw new Error('原画の参照または表示設定が不正です。');
  }
  if (state.rigReference !== undefined) {
    if (version !== 3) throw new Error('骨格参照画像にはプロジェクト形式v3が必要です。');
    validateRigReference(state.rigReference, Object.hasOwn(assets, state.rigReference?.assetId) ?
      assets[state.rigReference.assetId] : undefined);
  }
  const closed = new Set();
  let previous = null;
  for (const part of state.parts) {
    const asset = Object.hasOwn(assets, part.assetId) ? assets[part.assetId] : null;
    if (!asset || !validPlacement(part, asset) || typeof part.name !== 'string' || !part.name.trim() ||
        typeof part.visible !== 'boolean' || typeof part.locked !== 'boolean' ||
        (part.groupId !== null && !groups.has(part.groupId))) throw new Error('パーツの参照または配置が不正です。');
    if (part.material !== undefined && !validPartMaterial(part.material, asset, assets)) {
      throw new Error('AI素材の部位または原画の照合情報が不正です。');
    }
    if (['guideStatic', 'guideRigid'].some(key => part[key] !== undefined && typeof part[key] !== 'boolean')) {
      throw new Error('パーツの作業設定が不正です。');
    }
    if (part.cutout !== undefined) {
      const cutout = part.cutout;
      if (!cutout || !masks || !Object.hasOwn(masks, cutout.maskId) || masks[cutout.maskId].assetId !== part.assetId ||
          !['paint', 'original', 'extract', 'split'].includes(cutout.method) ||
          (cutout.parentPartId !== null && (!validId(cutout.parentPartId) || cutout.parentPartId === part.id))) {
        throw new Error('切り抜きのマスクまたは来歴が不正です。');
      }
      const previousParent = lineage.get(part.id);
      if (previousParent !== undefined && previousParent !== cutout.parentPartId) throw new Error('履歴内の分割元が一致しません。');
      lineage.set(part.id, cutout.parentPartId);
    }
    if (part.groupId !== previous) {
      if (previous) closed.add(previous);
      if (closed.has(part.groupId)) throw new Error('グループ内の並びが不正です。');
      previous = part.groupId;
    }
  }
}

function verifyMaskTables(project) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(project.masks) || !object(project.tiles)) throw new Error('マスク一覧が不正です。');
  const checked = new Set();
  for (const [id, mask] of Object.entries(project.masks)) {
    const asset = mask && Object.hasOwn(project.assets, mask.assetId) && project.assets[mask.assetId];
    if (!validId(id) || !asset || mask.width !== asset.width || mask.height !== asset.height ||
        typeof mask.outside !== 'boolean' || !object(mask.overrides) ||
        (mask.seed !== null && !object(mask.seed)) || (mask.outside && mask.polygon === null)) {
      throw new Error('マスクの参照または寸法が不正です。');
    }
    if (mask.polygon !== null) verifyPolygon(mask.polygon, asset);
    for (const [map, seed] of [[mask.seed, true], [mask.overrides, false]]) {
      for (const [pos, tileId] of Object.entries(map ?? {})) {
        const match = /^(0|[1-9]\d*),(0|[1-9]\d*)$/.exec(pos);
        if (!match || Number(match[1]) * tileSize >= asset.width || Number(match[2]) * tileSize >= asset.height ||
            !validId(tileId) || !Object.hasOwn(project.tiles, tileId)) {
          throw new Error('マスクタイルの位置または参照が不正です。');
        }
        const check = tileId + ':' + seed;
        if (!checked.has(check)) { decodeTile(project.tiles[tileId], seed); checked.add(check); }
      }
    }
  }
  const referenced = new Set([...checked].map(check => check.split(':')[0]));
  if (Object.keys(project.tiles).some(id => !referenced.has(id))) throw new Error('未参照のマスクタイルがあります。');
}

export function verifyProjectStructure(project) {
  if (project?.kind !== projectKind || ![1, 2, 3].includes(project.version) || !validId(project.id) ||
      !Array.isArray(project.past) || !Array.isArray(project.future) ||
      project.past.length + project.future.length > historyLimit ||
      !project.assets || typeof project.assets !== 'object' || Array.isArray(project.assets)) {
    throw new Error('対応していないプロジェクト形式です。');
  }
  verifyPoseLibrary(project);
  const assets = Object.values(project.assets);
  indexIds(assets);
  for (const [id, asset] of Object.entries(project.assets)) {
    if (asset.source !== undefined && !validPartSource(asset.source, asset)) {
      throw new Error('素材の由来ハッシュまたは照合情報が不正です。');
    }
    if (asset.id !== id || !dimensions(asset) || typeof asset.name !== 'string' ||
        asset.provenance !== 'manual-import' || !['image/png', 'image/webp'].includes(asset.mime) ||
        !Number.isInteger(asset.byteLength) || asset.byteLength <= 0 || asset.byteLength > maxImageBytes ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) || typeof asset.data !== 'string' ||
        asset.data.length !== 4 * Math.ceil(asset.byteLength / 3)) throw new Error('素材情報が不正です。');
  }
  if (project.version >= 2) verifyMaskTables(project);
  else if (project.masks || project.tiles) throw new Error('マスク付きプロジェクトにはバージョン2が必要です。');
  const refs = new Set();
  const lineage = new Map();
  for (const state of [...project.past, project.present, ...project.future]) {
    verifyState(state, project.assets, project.masks, lineage, project.version);
    for (const part of state.parts) if (part.cutout) refs.add(part.cutout.maskId);
  }
  if (Object.keys(project.masks ?? {}).some(id => !refs.has(id))) throw new Error('未参照のマスクがあります。');
  verifyProjectMeshes(project);
  const visited = new Set();
  for (const start of lineage.keys()) {
    const chain = new Set();
    for (let id = start; lineage.has(id) && !visited.has(id); id = lineage.get(id)) {
      if (chain.has(id)) throw new Error('分割元の参照が循環しています。');
      chain.add(id);
    }
    for (const id of chain) visited.add(id);
  }
}

export async function parseProject(file, decode = decodeImage) {
  if (file.size > maxFileBytes) throw new Error('プロジェクトは256 MiBまでです。');
  const project = JSON.parse(await file.text());
  verifyProjectStructure(project);
  for (const asset of Object.values(project.assets)) {
    const bytes = base64ToBytes(asset.data);
    if (bytes.length !== asset.byteLength || imageType(bytes) !== asset.mime || await sha256(bytes) !== asset.sha256) {
      throw new Error('素材のデータが破損しています。');
    }
    const image = await decode(bytes, asset.mime);
    try {
      if (asset.width !== image.width || asset.height !== image.height) throw new Error('素材の寸法が一致しません。');
    } finally {
      image.close?.();
    }
  }
  return project;
}

export function serializeProject(project) {
  verifyProjectStructure(project);
  const file = new Blob([JSON.stringify(project)], { type: 'application/json' });
  if (file.size > maxFileBytes) throw new Error('プロジェクトは256 MiBまでです。');
  return file;
}

export async function writeProject(handle, file) {
  const writer = await handle.createWritable();
  try {
    await writer.write(file);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

export function runtimeCharacter(project, assets) {
  const { canvas, parts, bones = [], trialPose = [] } = project.present;
  const hasBones = bones.length > 0;
  const rest = hasBones ? evaluateBones(validateRigState(project.present)) : null;
  const mapped = parts.map((part, drawOrder) => {
    const { id, assetId, visible, opacity, x, y, pivotX, pivotY, transform } = part.boneId == null
      ? part : transformPartBetween(part, rest.get(part.boneId), identity);
    return { id, assetId, visible, opacity, x, y, pivotX, pivotY, transform, drawOrder, boneId: part.boneId ?? null };
  });
  const meshes = parts.filter(part => part.meshId).map(part => {
    const { id, partId, vertices, triangles } = project.meshRecords[part.meshId];
    return { id, partId, vertices, triangles };
  });
  return {
    schemaVersion: 1, id: project.id, canvas,
    requiredFeatures: [...(parts.length ? ['parts', 'partTransforms'] : []), ...(hasBones ? ['bones', 'rigidFk'] : []),
      ...(meshes.length ? ['meshes', 'meshFk'] : [])],
    assets, parts: mapped,
    bones: bones.map(({ name, visible, locked, ...bone }) => bone),
    meshes, expressions: [], ...(hasBones ? { trialPose } : {}),
  };
}

async function webpToPng(bytes) {
  const image = await decodeImage(bytes, 'image/webp');
  try {
    const canvas = new OffscreenCanvas(image.width, image.height);
    canvas.getContext('2d').drawImage(image, 0, 0);
    return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  } finally {
    image.close();
  }
}

export async function exportRuntime(project, convert = webpToPng) {
  const assets = [], images = {};
  const parts = [];
  const emitted = new Map();
  for (const part of project.present.parts) {
    const source = project.assets[part.assetId];
    const mask = maskFor(project, part);
    const fullSize = Boolean(part.meshId);
    const maskId = part.cutout?.maskId;
    const id = maskId ? (fullSize ? maskId + '-full' : maskId) : source.id;
    if (emitted.has(id)) {
      parts.push({ ...croppedPlacement(part, emitted.get(id)), assetId: id });
      continue;
    }
    let rect = { x: 0, y: 0 };
    let bytes = base64ToBytes(source.data);
    if (mask) {
      const image = await decodeImage(bytes, source.mime);
      try {
        const result = await exportMasked(image, mask, project.tiles, source, fullSize);
        bytes = new Uint8Array(await result.blob.arrayBuffer());
        rect = result.rect;
      } finally { image.close(); }
    } else if (source.mime === 'image/webp') bytes = await convert(bytes);
    const path = 'assets/' + id + '.png';
    assets.push({ id, path, byteLength: bytes.length, sha256: await sha256(bytes) });
    images[path] = bytesToBase64(bytes);
    emitted.set(id, rect);
    parts.push({ ...croppedPlacement(part, rect), assetId: id });
  }
  const character = runtimeCharacter({ ...project, present: { ...project.present, parts } }, assets);
  const errors = validateCharacter(character);
  if (errors.length) throw new Error('書き出しデータが不正です。' + errors[0]);
  const file = new Blob([JSON.stringify({ kind: runtimeKind, version: 1, character, images })], { type: 'application/json' });
  if (file.size > maxFileBytes) throw new Error('書き出しは256 MiBまでです。');
  return file;
}
