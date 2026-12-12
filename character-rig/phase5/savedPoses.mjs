import { degrees, idPattern, maxBones, orderBones, poseEntries, restGeometry } from '../phase4/rig.mjs';
import { ikChains, validateIkBends } from './ik.mjs';
import { checkPoseTransition, poseWorld } from './posePins.mjs';

const rad = Math.PI / 180;
export const poseKind = 'character-rig-pose';
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && idPattern.test(value);
const exactKeys = (value, allowed) => Object.keys(value).every(key => allowed.includes(key));
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function references(state) {
  return [...state.bones].sort(byId).map(({ id, parentId, roleId }) => ({ id, parentId, ...(roleId && { roleId }) }));
}

export async function identifyPoseRig(state) {
  const geometry = restGeometry(state);
  const shape = [...state.bones].sort(byId).map(bone =>
    [bone.id, bone.parentId, bone.roleId ?? null, bone.x, bone.y, degrees(bone.rotationDeg % 360 * rad), bone.length]);
  const links = geometry.links.map(group => [...group].sort()).sort((a, b) => a[0] < b[0] ? -1 : 1);
  const bytes = new TextEncoder().encode(JSON.stringify([state.canvas.width, state.canvas.height, shape, links]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function poseIncompatibility(saved, state, rigKey) {
  const current = new Map((state.bones ?? []).map(bone => [bone.id, bone]));
  for (const ref of saved.bones) {
    const bone = current.get(ref.id);
    if (!bone) return '保存時のボーンが見つかりません。';
    if (bone.roleId !== ref.roleId) return bone.name + 'の役割が保存時と異なります。';
    if (bone.parentId !== ref.parentId) return bone.name + 'の親が保存時と異なります。';
  }
  return saved.rigKey === rigKey ? '' : '基準骨格または制作座標が保存時と異なります。';
}

function validDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function verifySavedPose(pose) {
  if (!object(pose) || !exactKeys(pose, ['id', 'name', 'createdAt', 'updatedAt', 'rigKey', 'bones', 'trialPose', 'ikBends']) ||
      !isId(pose.id) || typeof pose.name !== 'string' || !pose.name.trim() || pose.name.length > 120 ||
      !validDate(pose.createdAt) || !validDate(pose.updatedAt) ||
      typeof pose.rigKey !== 'string' || !/^[0-9a-f]{64}$/.test(pose.rigKey) ||
      !Array.isArray(pose.bones) || !pose.bones.length || pose.bones.length > maxBones ||
      pose.bones.some(bone => !object(bone) || !exactKeys(bone, ['id', 'parentId', 'roleId']) ||
        (bone.roleId !== undefined && !isId(bone.roleId)))) throw new Error('保存したポーズの情報が不正です。');
  const graph = orderBones(pose.bones.map(bone => ({ ...bone, x: 0, y: 0, length: 1, rotationDeg: 0 })), true);
  poseEntries(graph, pose.trialPose);
  if (pose.trialPose.some(item => !exactKeys(item, ['boneId', 'rotationDeg', 'dx', 'dy']))) {
    throw new Error('保存したポーズの回転情報が不正です。');
  }
  if (pose.ikBends !== undefined) {
    const roles = { leftArm: ['upperArm.left', 'forearm.left'], rightArm: ['upperArm.right', 'forearm.right'],
      leftLeg: ['thigh.left', 'shin.left'], rightLeg: ['thigh.right', 'shin.right'] };
    if (!object(pose.ikBends) || Object.entries(pose.ikBends).some(([key, bend]) => {
      if (!Object.hasOwn(roles, key) || !object(bend) || !exactKeys(bend, ['upperId', 'lowerId', 'direction'])) return true;
      const [upper, lower] = roles[key];
      const child = graph.byId.get(bend.lowerId);
      return ![1, -1].includes(bend.direction) || graph.byId.get(bend.upperId)?.roleId !== upper ||
        child?.roleId !== lower || child.parentId !== bend.upperId;
    })) throw new Error('保存したポーズの曲げ方向が不正です。');
  }
}

export function snapshotPose(state, rigKey, name, previous, now = new Date().toISOString()) {
  const record = { id: previous?.id ?? 'pose-' + crypto.randomUUID(), name: name.trim(),
    createdAt: previous?.createdAt ?? now, updatedAt: now, rigKey, bones: references(state),
    trialPose: structuredClone(state.trialPose ?? []),
    ...(state.ikBends && { ikBends: structuredClone(state.ikBends) }) };
  verifySavedPose(record);
  return record;
}

const statesOf = project => [...project.past, project.present, ...project.future];

export function retainSavedPoses(project, records) {
  if (!records) return;
  const used = new Set(statesOf(project).flatMap(state => state.savedPoses ?? []));
  if (used.size) project.savedPoseRecords = Object.fromEntries([...used].map(key => [key, records[key]]));
  else delete project.savedPoseRecords;
}

export function verifyPoseLibrary(project) {
  const records = project.savedPoseRecords;
  if (records !== undefined && (project.version !== 3 || !object(records))) throw new Error('ポーズ一覧の形式が不正です。');
  for (const [key, pose] of Object.entries(records ?? {})) {
    if (!isId(key)) throw new Error('ポーズの版情報が不正です。');
    verifySavedPose(pose);
  }
  const used = new Set();
  for (const state of statesOf(project)) {
    if (state.savedPoses === undefined) continue;
    if (project.version !== 3 || !Array.isArray(state.savedPoses)) throw new Error('ポーズ一覧の形式が不正です。');
    const ids = new Set();
    for (const key of state.savedPoses) {
      if (!isId(key) || !records || !Object.hasOwn(records, key) || ids.has(records[key].id)) {
        throw new Error('ポーズの参照が不正または重複しています。');
      }
      ids.add(records[key].id);
      used.add(key);
    }
  }
  if (Object.keys(records ?? {}).some(key => !used.has(key))) throw new Error('未参照のポーズの版があります。');
}

export function evaluateExactPose(state, payload, release = false) {
  const geometry = restGeometry(state), chains = ikChains(geometry);
  const candidate = { ...state, trialPose: payload.trialPose, ikBends: payload.ikBends };
  if (release) delete candidate.ikPins;
  validateIkBends(candidate);
  const world = poseWorld(candidate, geometry.graph);
  checkPoseTransition(candidate, geometry, chains, poseWorld(state, geometry.graph), world);
  return candidate;
}

export function applyExactPose(state, payload, release = false) {
  const candidate = evaluateExactPose(state, payload, release);
  state.trialPose = structuredClone(candidate.trialPose);
  if (candidate.ikBends) state.ikBends = structuredClone(candidate.ikBends);
  else delete state.ikBends;
  if (release) delete state.ikPins;
}

export const oppositeRole = role => role?.match(/\.(left|right)$/) ?
  role.replace(/(left|right)$/, side => side === 'left' ? 'right' : 'left') : null;

function uniqueRole(graph, role) {
  const matching = graph.ordered.filter(bone => bone.roleId === role);
  return matching.length === 1 ? matching[0] : null;
}

function limbBones(geometry, key) {
  const chain = ikChains(geometry).find(item => item.key === key);
  if (!chain?.a) throw new Error('対応する腕や脚のボーンを確認してください。');
  const lower = key.endsWith('Leg');
  const side = key.startsWith('left') ? 'left' : 'right';
  const distal = uniqueRole(geometry.graph, (lower ? 'toe.' : 'hand.') + side);
  const shoulder = !lower && uniqueRole(geometry.graph, 'shoulder.' + side);
  return [
    ...(shoulder?.id === chain.a.parentId ? [shoulder] : []),
    chain.a, chain.b,
    ...(distal?.parentId === chain.b.id ? [distal] : []),
  ];
}

function mirrorEntry(entry, boneId) {
  if (!entry) return null;
  return { ...entry, boneId, rotationDeg: degrees(-entry.rotationDeg % 360 * rad),
    ...(entry.dx !== undefined && { dx: -entry.dx }) };
}

function replaceBend(bends, state, chains, from, to) {
  const bend = state.ikBends?.[from];
  if (!bend) { delete bends[to]; return; }
  const { a, b } = chains.find(chain => chain.key === to);
  bends[to] = { upperId: a.id, lowerId: b.id, direction: -bend.direction };
}

const otherSide = key => key.startsWith('left') ? key.replace(/^left/, 'right') : key.replace(/^right/, 'left');
const withBends = (trialPose, ikBends) => ({ trialPose, ikBends: Object.keys(ikBends).length ? ikBends : undefined });

export function copyLimbPose(state, from) {
  const geometry = restGeometry(state), to = otherSide(from);
  const source = limbBones(geometry, from), target = limbBones(geometry, to);
  const entries = poseEntries(geometry.graph, state.trialPose);
  const mapping = new Map();
  for (const bone of target) {
    const paired = source.find(item => oppositeRole(item.roleId) === bone.roleId);
    if (paired) mapping.set(bone.id, paired.id);
  }
  const trialPose = state.trialPose.filter(item => !mapping.has(item.boneId));
  for (const [id, sourceId] of mapping) {
    const mirrored = mirrorEntry(entries.get(sourceId), id);
    if (mirrored) trialPose.push(mirrored);
  }
  const ikBends = { ...state.ikBends };
  replaceBend(ikBends, state, ikChains(geometry), from, to);
  return withBends(trialPose, ikBends);
}

export function mirrorWholePose(state) {
  const geometry = restGeometry(state), { graph } = geometry;
  const roots = graph.ordered.filter(bone => bone.parentId === null);
  const trunk = ['pelvis', 'spine', 'neck', 'head'].map(role => uniqueRole(graph, role));
  if (roots.length !== 1 || trunk.some(bone => !bone)) throw new Error('全身を反転するには、腰から頭までつながる1本の骨格が必要です。');
  const center = [];
  for (let bone = trunk.at(-1); bone; bone = graph.byId.get(bone.parentId)) center.push(bone);
  if (trunk.some(bone => !center.includes(bone)) || center.some(bone => oppositeRole(bone.roleId))) {
    throw new Error('骨格の中央のつながりを確認してください。');
  }
  const mapping = new Map(center.map(bone => [bone.id, bone.id]));
  const chains = ikChains(geometry);
  if (chains.some(chain => !chain.a)) throw new Error('全身を反転するには左右の腕と脚が必要です。');
  for (const bone of graph.ordered) {
    const opposite = oppositeRole(bone.roleId);
    if (!opposite || uniqueRole(graph, bone.roleId) !== bone) continue;
    const pair = uniqueRole(graph, opposite);
    if (pair && mapping.get(bone.parentId) === pair.parentId) mapping.set(bone.id, pair.id);
  }
  if (chains.some(chain => !mapping.has(chain.a.id) || !mapping.has(chain.b.id))) {
    throw new Error('左右の腕や脚の親子関係が対応していません。');
  }
  const trialPose = state.trialPose.map(entry => {
    const id = mapping.get(entry.boneId);
    if (!id && (entry.rotationDeg % 360 || entry.dx || entry.dy)) {
      throw new Error(graph.byId.get(entry.boneId).name + 'の左右の対応が分かりません。');
    }
    return id ? mirrorEntry(entry, id) : entry;
  });
  const ikBends = {};
  for (const chain of chains) replaceBend(ikBends, state, chains, chain.key, otherSide(chain.key));
  return withBends(trialPose, ikBends);
}

export function resetPoseRegion(state, region, selected) {
  const geometry = restGeometry(state), { graph } = geometry;
  if (region === 'all') return { trialPose: [] };
  if (region === 'root') {
    return withBends(state.trialPose.flatMap(({ boneId, rotationDeg, ...moves }) =>
      graph.byId.get(boneId).parentId !== null ? [{ boneId, rotationDeg, ...moves }] :
        rotationDeg ? [{ boneId, rotationDeg }] : []), { ...state.ikBends });
  }
  const ids = new Set();
  const addSubtree = bone => {
    if (!bone) return;
    ids.add(bone.id);
    for (const child of graph.children.get(bone.id) ?? []) addSubtree(child);
  };
  const regions = { arms: ['leftArm', 'rightArm'], legs: ['leftLeg', 'rightLeg'] };
  if (region === 'bone') {
    if (!graph.byId.has(selected)) throw new Error('戻すボーンを選んでください。');
    ids.add(selected);
  } else if (region === 'upper' || region === 'lower') {
    const bone = uniqueRole(graph, region === 'upper' ? 'spine' : 'pelvis');
    if (!bone) throw new Error('上半身や下半身のボーンの役割を確認してください。');
    if (region === 'upper') addSubtree(bone);
    else {
      ids.add(bone.id);
      for (const key of regions.legs) addSubtree(limbBones(geometry, key).find(item => /^thigh\./.test(item.roleId)));
    }
  } else for (const key of regions[region] ?? [region]) for (const bone of limbBones(geometry, key)) ids.add(bone.id);
  const ikBends = { ...state.ikBends };
  for (const [key, bend] of Object.entries(ikBends)) if (ids.has(bend.upperId) || ids.has(bend.lowerId)) delete ikBends[key];
  return withBends(state.trialPose.filter(item => !ids.has(item.boneId)), ikBends);
}

export function poseJson(record) {
  verifySavedPose(record);
  return new Blob([JSON.stringify({ kind: poseKind, version: 1, pose: record }, null, 2)], { type: 'application/json' });
}

export async function loadPoseJson(file) {
  if (file.size > 1024 * 1024) throw new Error('ポーズファイルは1 MiBまでです。');
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('ポーズのJSONを読み込めません。'); }
  if (!object(data) || !exactKeys(data, ['kind', 'version', 'pose']) || data.kind !== poseKind || data.version !== 1) {
    throw new Error('対応していないポーズ形式です。');
  }
  verifySavedPose(data.pose);
  return { ...data.pose, id: 'pose-' + crypto.randomUUID() };
}
