import { degrees, evaluateBones, jointKey, mapPoint, poseEntries, restGeometry } from '../phase4/rig.mjs';
import { chainPoints, ikChains, poseWithIk, verifyLinks } from './ik.mjs';
import { angleTolerance, positionTolerance, validLimit, withinLimit } from './poseConstraints.mjs';

const rad = Math.PI / 180;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const angleDifference = (a, b) => Math.abs(degrees(a - b));
const position = pose => [pose.x, pose.y];
const records = value => value && typeof value === 'object' && !Array.isArray(value);

export function poseWorld(state, graph) {
  return evaluateBones(graph, poseEntries(graph, state.trialPose ?? []));
}

export function changeTrialPose(state, boneId, changes) {
  const pose = state.trialPose ?? [];
  const index = pose.findIndex(item => item.boneId === boneId);
  const current = pose[index];
  const value = { boneId, rotationDeg: 0, ...current, ...changes };
  if (current && Object.keys(value).every(key => value[key] === current[key])) return pose;
  if (!value.rotationDeg && !value.dx && !value.dy) return index === -1 ? pose : pose.filter(item => item !== current);
  return index === -1 ? [...pose, value] : pose.map(item => item === current ? value : item);
}

export function pelvisControl(graph, world) {
  const pelvis = graph.ordered.filter(bone => bone.roleId === 'pelvis');
  if (pelvis.length !== 1) return null;
  let root = pelvis[0];
  while (root.parentId !== null) root = graph.byId.get(root.parentId);
  return { key: 'pelvis', root, point: position(world.get(pelvis[0].id)), reason: root.locked ? '腰につながるボーンはロックされています。' : '' };
}

export function distalBone(chain, geometry) {
  if (!chain?.b) return null;
  const role = chain.b.roleId.replace(/^(forearm|shin)/, chain.key.endsWith('Leg') ? 'toe' : 'hand');
  const bones = geometry.graph.ordered.filter(bone => bone.roleId === role);
  const [bone] = bones;
  return bones.length === 1 && bone.parentId === chain.b.id &&
    geometry.members.get(jointKey(chain.b.id, 'end'))?.includes(jointKey(bone.id, 'start')) ? bone : null;
}

function pinMatches(pin, chain) {
  return chain?.a && pin?.upperId === chain.a.id && pin.lowerId === chain.b.id;
}

export function validatePoseConstraints(state) {
  if (state.poseLimits === undefined && state.ikPins === undefined && state.groundGuide === undefined) return;
  if (state.groundGuide !== undefined && (!records(state.groundGuide) ||
    !Number.isFinite(state.groundGuide.y) || typeof state.groundGuide.visible !== 'boolean')) {
    throw new Error('地面の目安が不正です。');
  }
  if (state.poseLimits === undefined && state.ikPins === undefined) return;
  if (!Array.isArray(state.bones)) throw new Error('回転範囲や固定に対応する骨格がありません。');
  const geometry = restGeometry(state);
  if (state.poseLimits !== undefined && (!records(state.poseLimits) ||
    Object.entries(state.poseLimits).some(([id, limit]) => !geometry.graph.byId.has(id) || !validLimit(limit)))) {
    throw new Error('ボーンの回転範囲が不正です。');
  }
  if (state.ikPins === undefined) return;
  if (!records(state.ikPins)) throw new Error('手足の固定情報が不正です。');
  const chains = ikChains(geometry);
  for (const [key, pin] of Object.entries(state.ikPins)) {
    const chain = chains.find(item => item.key === key);
    if (!pinMatches(pin, chain) || (!pin.point && !pin.angle) ||
        (pin.point !== undefined && (!Array.isArray(pin.point) || pin.point.length !== 2 || !pin.point.every(Number.isFinite))) ||
        (pin.angle !== undefined && (!records(pin.angle) || typeof pin.angle.boneId !== 'string' ||
          pin.angle.boneId !== distalBone(chain, geometry)?.id ||
          !Number.isFinite(pin.angle.worldDeg)))) throw new Error('手足の固定情報が不正です。');
  }
}

function sameRig(previous, state) {
  const attrs = ['id', 'parentId', 'roleId', 'x', 'y', 'rotationDeg', 'length'];
  return previous.bones?.length === state.bones?.length && (state.bones ?? []).every((bone, index) =>
    attrs.every(key => bone[key] === previous.bones[index][key])) &&
    JSON.stringify(previous.jointLinks) === JSON.stringify(state.jointLinks);
}

export function reconcilePoseConstraints(previous, state) {
  if ((!state.ikPins && !state.poseLimits) || sameRig(previous, state)) return [];
  const geometry = restGeometry(state);
  const { graph } = geometry;
  if (state.poseLimits) {
    state.poseLimits = Object.fromEntries(Object.entries(state.poseLimits).filter(([id]) => graph.byId.has(id)));
    if (!Object.keys(state.poseLimits).length) delete state.poseLimits;
  }
  if (!state.ikPins) return [];
  const world = poseWorld(state, graph);
  const released = [];
  for (const chain of ikChains(geometry)) {
    const pin = state.ikPins[chain.key];
    if (!pin) continue;
    if (pin.point && (!pinMatches(pin, chain) || distance(pin.point, chainPoints(chain, world).end) > positionTolerance)) {
      delete pin.point;
      released.push(chain.label + 'の位置');
    }
    const distal = distalBone(chain, geometry);
    if (pin.angle && (!pinMatches(pin, chain) || distal?.id !== pin.angle.boneId ||
      angleDifference(pin.angle.worldDeg * rad, world.get(distal.id).angle) > angleTolerance)) {
      delete pin.angle;
      released.push(chain.label + 'の角度');
    }
    if (!pin.point && !pin.angle) delete state.ikPins[chain.key];
  }
  if (!Object.keys(state.ikPins).length) delete state.ikPins;
  return released;
}

export function resolvePose(state, geometry, chains, before, { chain, target, previous, flip, reset, fkId,
  referenceWorld = before } = {}) {
  const { graph } = geometry;
  const world = poseWorld(state, graph);
  let next = state;
  let solution;
  const targets = chains.filter(item => item.key === chain?.key || state.ikPins?.[item.key]);
  const touched = targets.filter(item => state.ikPins?.[item.key]?.point || item.key === chain?.key);
  function assertIndependent() {
    for (const a of touched) for (const b of targets) {
      if (a !== b && (a.affected?.has(b.a?.id) || a.affected?.has(b.b?.id))) {
        throw new Error('同じボーンを動かす手足は同時に固定できません。');
      }
    }
  }
  assertIndependent();
  const tentativePose = poseEntries(graph, state.trialPose ?? []);
  for (const item of targets) {
    const pin = state.ikPins?.[item.key];
    if ((pin && !pinMatches(pin, item)) || !item.a) throw new Error('固定に使うボーンのつながりを確認してください。');
    const explicit = item.key === chain?.key;
    const distal = pin?.angle && distalBone(item, geometry);
    if (pin?.angle && !distal) throw new Error('角度を固定する手や足先のボーンが見つかりません。');
    let lowerAngle = world.get(item.b.id).angle;
    if (explicit || (pin?.point && distance(chainPoints(item, world).end, pin.point) > positionTolerance)) {
      const fixed = [item.a, item.b].map(bone => bone.id === fkId ? tentativePose.get(bone.id)?.rotationDeg ?? 0 : undefined);
      const distalLimit = distal && state.poseLimits?.[distal.id];
      const fixedDistal = distal?.id === fkId && distal ? tentativePose.get(distal.id)?.rotationDeg ?? 0 : undefined;
      let sumLimit;
      if (distal && (distalLimit?.enabled || fixedDistal !== undefined)) {
        const desired = pin.angle.worldDeg - world.get(item.a.parentId).angle / rad -
          item.a.rotationDeg % 360 - item.b.rotationDeg % 360 - distal.rotationDeg % 360;
        sumLimit = fixedDistal === undefined ? [desired - distalLimit.maxDeg, desired - distalLimit.minDeg] :
          [desired - fixedDistal, desired - fixedDistal];
      }
      const result = poseWithIk(next, { ...item, reason: '' }, geometry, world, pin?.point ?? target, {
        previous: explicit ? previous : undefined, flip: explicit && flip, reset: explicit && reset,
        referenceWorld, fixed, sumLimit, defer: true,
      });
      if (pin?.point && result.solution && !result.solution.reachable) throw new Error(item.label + 'の位置を保てません。');
      if (result.solution) lowerAngle = result.solution.angles[1];
      else if (distal) lowerAngle = world.get(item.a.parentId).angle + (item.a.rotationDeg % 360 + item.b.rotationDeg % 360) * rad;
      next = { ...next, trialPose: result.trialPose, ikBends: result.ikBends };
      if (explicit) solution = result.solution;
    }
    if (distal && angleDifference(pin.angle.worldDeg * rad, lowerAngle +
      (distal.rotationDeg % 360 + (tentativePose.get(distal.id)?.rotationDeg ?? 0) % 360) * rad) > angleTolerance) {
      const angle = degrees(pin.angle.worldDeg * rad - lowerAngle - distal.rotationDeg % 360 * rad);
      if (!withinLimit(angle, state.poseLimits?.[distal.id])) throw new Error(item.label + 'の角度と回転範囲を同時に保てません。');
      next = { ...next, trialPose: changeTrialPose(next, distal.id, { rotationDeg: angle }) };
    }
  }
  const finalWorld = targets.length ? poseWorld(next, graph) : world;
  const finalPose = poseEntries(graph, next.trialPose ?? []);
  if (fkId && angleDifference((finalPose.get(fkId)?.rotationDeg ?? 0) * rad,
    (tentativePose.get(fkId)?.rotationDeg ?? 0) * rad) > angleTolerance) {
    throw new Error('指定した角度と手足の固定を同時に保てません。');
  }
  checkPoseTransition(next, geometry, chains, before, finalWorld, finalPose);
  if (chain && solution) {
    const actual = chainPoints(chain, finalWorld);
    if (distance(actual.end, solution.reached) > positionTolerance || distance(actual.joint, solution.middle) > positionTolerance) {
      throw new Error('関節のつながりを保てないため、手足を動かせません。');
    }
  }
  return { trialPose: next.trialPose, ikBends: next.ikBends, solution, world: finalWorld };
}

export function checkPoseTransition(state, geometry, chains, before, finalWorld,
  finalPose = poseEntries(geometry.graph, state.trialPose ?? [])) {
  const { graph } = geometry;
  const affected = new Set();
  for (const bone of graph.ordered) {
    if (!withinLimit(finalPose.get(bone.id)?.rotationDeg ?? 0, state.poseLimits?.[bone.id])) {
      throw new Error(bone.name + 'の回転範囲を超えています。');
    }
    const a = before.get(bone.id), b = finalWorld.get(bone.id);
    if (distance(position(a), position(b)) > positionTolerance ||
        distance(mapPoint(a, bone.length, 0), mapPoint(b, bone.length, 0)) > positionTolerance ||
        angleDifference(a.angle, b.angle) > angleTolerance) {
      affected.add(bone.id);
      if (bone.locked) throw new Error(bone.name + 'はロックされています。');
    }
  }
  verifyLinks({ affected }, geometry, before, finalWorld);
  for (const item of chains) {
    const pin = state.ikPins?.[item.key];
    if (pin && !pinMatches(pin, item)) throw new Error('固定に使うボーンのつながりを確認してください。');
    if (pin?.point && distance(chainPoints(item, finalWorld).end, pin.point) > positionTolerance) {
      throw new Error(item.label + 'の位置を保てません。');
    }
    if (pin?.angle && angleDifference(finalWorld.get(pin.angle.boneId).angle, pin.angle.worldDeg * rad) > angleTolerance) {
      throw new Error(item.label + 'の角度を保てません。');
    }
  }
}
