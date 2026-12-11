import { validateCharacter } from '../contract/characterValidation.mjs';
import { imagePoint, imageTransform, neutralTransform } from '../phase1/desktop/scene.mjs';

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
    for (const part of state.parts) ids.add(part.assetId);
  }
  return ids;
}

export function editProject(project, edit, additions = []) {
  const present = structuredClone(project.present);
  edit(present);
  if (JSON.stringify(present) === JSON.stringify(project.present)) return project;
  const next = { ...project, present, past: [...project.past, project.present].slice(-historyLimit), future: [] };
  const assets = { ...project.assets, ...Object.fromEntries(additions.map(asset => [asset.id, asset])) };
  next.assets = Object.fromEntries([...usedAssets(next)].map(id => [id, assets[id]]));
  return next;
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

function verifyState(state, assets) {
  if (!state?.canvas || !dimensions(state.canvas)) throw new Error('キャンバスの寸法が不正です。');
  const groups = indexIds(state.groups);
  indexIds(state.parts);
  if (state.groups.some(group => typeof group.name !== 'string' || !group.name.trim())) {
    throw new Error('グループ名が不正です。');
  }
  const original = state.original;
  if (original !== null && (!original || !Object.hasOwn(assets, original.assetId) ||
      !['front', 'back'].includes(original.layer) || typeof original.visible !== 'boolean' || !opacity(original.opacity))) {
    throw new Error('原画の参照または表示設定が不正です。');
  }
  const closed = new Set();
  let previous = null;
  for (const part of state.parts) {
    const asset = Object.hasOwn(assets, part.assetId) ? assets[part.assetId] : null;
    if (!asset || !validPlacement(part, asset) || typeof part.name !== 'string' || !part.name.trim() ||
        typeof part.visible !== 'boolean' || typeof part.locked !== 'boolean' ||
        (part.groupId !== null && !groups.has(part.groupId))) throw new Error('パーツの参照または配置が不正です。');
    if (part.groupId !== previous) {
      if (previous) closed.add(previous);
      if (closed.has(part.groupId)) throw new Error('グループ内の並びが不正です。');
      previous = part.groupId;
    }
  }
}

export function verifyProjectStructure(project) {
  if (project?.kind !== projectKind || project.version !== 1 || !validId(project.id) ||
      !Array.isArray(project.past) || !Array.isArray(project.future) ||
      project.past.length + project.future.length > historyLimit ||
      !project.assets || typeof project.assets !== 'object' || Array.isArray(project.assets)) {
    throw new Error('対応していないプロジェクト形式です。');
  }
  const assets = Object.values(project.assets);
  indexIds(assets);
  for (const [id, asset] of Object.entries(project.assets)) {
    if (asset.id !== id || !dimensions(asset) || typeof asset.name !== 'string' ||
        asset.provenance !== 'manual-import' || !['image/png', 'image/webp'].includes(asset.mime) ||
        !Number.isInteger(asset.byteLength) || asset.byteLength <= 0 || asset.byteLength > maxImageBytes ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) || typeof asset.data !== 'string' ||
        asset.data.length !== 4 * Math.ceil(asset.byteLength / 3)) throw new Error('素材情報が不正です。');
  }
  for (const state of [...project.past, project.present, ...project.future]) verifyState(state, project.assets);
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
  const { canvas, parts } = project.present;
  return {
    schemaVersion: 1, id: project.id, canvas,
    requiredFeatures: parts.length ? ['parts', 'partTransforms'] : [],
    assets,
    parts: parts.map(({ id, assetId, visible, opacity, x, y, pivotX, pivotY, transform }, drawOrder) => ({
      id, assetId, visible, opacity, x, y, pivotX, pivotY, transform, drawOrder, boneId: null,
    })),
    bones: [], meshes: [], expressions: [],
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
  for (const id of new Set(project.present.parts.map(part => part.assetId))) {
    const source = project.assets[id];
    let bytes = base64ToBytes(source.data);
    if (source.mime === 'image/webp') bytes = await convert(bytes);
    const path = 'assets/' + id + '.png';
    assets.push({ id, path, byteLength: bytes.length, sha256: await sha256(bytes) });
    images[path] = bytesToBase64(bytes);
  }
  const character = runtimeCharacter(project, assets);
  const errors = validateCharacter(character);
  if (errors.length) throw new Error('書き出しデータが不正です。' + errors[0]);
  const file = new Blob([JSON.stringify({ kind: runtimeKind, version: 1, character, images })], { type: 'application/json' });
  if (file.size > maxFileBytes) throw new Error('書き出しは256 MiBまでです。');
  return file;
}
