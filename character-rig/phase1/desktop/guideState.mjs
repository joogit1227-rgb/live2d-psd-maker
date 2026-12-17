import { restGeometry } from '../../phase4/rig.mjs';
import { ikChains } from '../../phase5/ik.mjs';
import { identifyPoseRig, poseIncompatibility } from '../../phase5/savedPoses.mjs';
import { meshBoneIds } from '../../phase6/mesh.mjs';

export function affectedNames(names) {
  const shown = names.slice(0, 3).join('、');
  return names.length > 3 ? shown + 'ほか' + (names.length - 3) + '件' : shown;
}

export function workingState(project) {
  const { parts, bones = [], original, savedPoses = [] } = project.present;
  const byBone = new Map(bones.map(bone => [bone.id, bone]));
  let assigned = 0, unassigned = 0, weightedCount = 0, meshCount = 0;
  const artwork = new Map();
  for (const part of parts) {
    const mesh = project.meshRecords?.[part.meshId];
    const bound = byBone.get(part.boneId);
    const weighted = Boolean(mesh && meshBoneIds(mesh).size > 1);
    artwork.set(part.id, { mesh, bound, weighted });
    if (bound || mesh) assigned++;
    else if (!part.guideStatic) unassigned++;
    meshCount += Number(Boolean(mesh));
    weightedCount += Number(weighted);
  }
  const chains = bones.length ? ikChains(restGeometry(project.present)) : [];
  return { original, parts, bones, artwork, assigned, unassigned, meshCount, weightedCount, chains,
    poses: savedPoses.length, canExport: parts.length > 0 };
}

export async function incompatiblePoses(project) {
  const { present, savedPoseRecords } = project;
  if (!present.savedPoses?.length) return [];
  const key = await identifyPoseRig(present);
  return present.savedPoses.map(id => savedPoseRecords[id])
    .filter(pose => poseIncompatibility(pose, present, key)).map(pose => pose.name);
}

export function changedWork(before, after) {
  const notices = [];
  const previous = before.present, next = after.present;
  const oldBones = previous.bones ?? [], newBones = next.bones ?? [];
  const geometryChanged = oldBones.length !== newBones.length || newBones.some((bone, i) => {
    const prior = oldBones[i];
    return !prior || ['id', 'x', 'y', 'rotationDeg', 'parentId', 'length', 'roleId'].some(key => prior[key] !== bone[key]);
  });
  if (!geometryChanged && JSON.stringify(previous.jointLinks) === JSON.stringify(next.jointLinks)) return notices;
  const pins = Object.entries(previous.ikPins ?? {}).filter(([key, pin]) =>
    (pin.point && !next.ikPins?.[key]?.point) || (pin.angle && !next.ikPins?.[key]?.angle));
  if (pins.length) {
    const names = { leftArm: '左手首', rightArm: '右手首', leftLeg: '左足首', rightLeg: '右足首' };
    notices.push({ task: 'pose', text: pins.map(([key]) => names[key]).join('、') + 'の固定が外れました。' });
  }
  const oldParts = new Map(previous.parts.map(part => [part.id, part]));
  const remainingBones = new Set(newBones.map(bone => bone.id));
  const unbound = next.parts.filter(part => {
    const prior = oldParts.get(part.id)?.boneId;
    return prior && !remainingBones.has(prior) && !part.boneId && !part.meshId;
  });
  if (unbound.length) notices.push({ task: 'binding', partId: unbound[0].id,
    text: affectedNames(unbound.map(part => part.name)) + 'のボーン割り当てが外れました。' });
  if (after.meshRecords && geometryChanged &&
      next.parts.some(part => part.meshId && oldParts.get(part.id)?.meshId === part.meshId)) {
    const oldWorld = restGeometry(previous).world, world = restGeometry(next).world;
    const moved = new Set(newBones.filter(bone => {
      const a = oldWorld.get(bone.id), b = world.get(bone.id);
      return a && (a.x !== b.x || a.y !== b.y || a.angle !== b.angle);
    }).map(bone => bone.id));
    const meshes = moved.size ? next.parts.filter(part => part.meshId && oldParts.get(part.id)?.meshId === part.meshId &&
      [...meshBoneIds(after.meshRecords[part.meshId])].some(id => moved.has(id))) : [];
    if (meshes.length) notices.push({ task: 'mesh', partId: meshes[0].id,
      text: '骨格が変わりました。' + affectedNames(meshes.map(part => part.name)) + 'の曲がり方を確認してください。' });
  }
  return notices;
}
