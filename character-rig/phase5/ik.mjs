import { degrees, evaluateBones, jointKey, mapPoint, poseEntries, restGeometry } from '../phase4/rig.mjs';
import { closestLimitedPose } from './poseConstraints.mjs';

export const ikTolerance = 1e-6;
const radians = Math.PI / 180;
const angle = ([x, y]) => Math.atan2(y, x);
const offset = (a, b) => [a[0] - b[0], a[1] - b[1]];
const length = vector => Math.hypot(...vector);
const distance = (a, b) => length(offset(a, b));
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const start = transform => [transform.x, transform.y];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const pointAt = (point, bearing, amount) => [point[0] + Math.cos(bearing) * amount, point[1] + Math.sin(bearing) * amount];

export function bendDirection(base, joint, end) {
  const first = offset(joint, base), second = offset(end, joint);
  const area = cross(first, second);
  return Math.abs(area) > length(first) * length(second) * 1e-10 ? Math.sign(area) : null;
}

// Angles follow the image coordinate system: +x right, +y down.
export function solveTwoBone({ base, joint, end, lengths: [first, second], target, bend, previous, flip = false }) {
  if (![base, joint, end, target].every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) ||
      ![first, second].every(value => Number.isFinite(value) && value > ikTolerance) ||
      ![1, -1].includes(bend)) {
    throw new Error('手足の位置または長さを確認してください。');
  }
  const delta = offset(target, base), requestedDistance = length(delta);
  const inner = Math.abs(first - second), outer = first + second;
  if (!Number.isFinite(requestedDistance) || !Number.isFinite(outer)) throw new Error('目標位置が遠すぎます。');
  const edgeTolerance = outer * Number.EPSILON * 16;
  const reach = requestedDistance >= outer - edgeTolerance ? outer :
    requestedDistance <= inner + edgeTolerance ? inner : requestedDistance;
  const previousRay = offset(end, base);
  const firstBearing = previous?.angles[0] ?? angle(offset(joint, base));
  const fallback = previous?.bearing ?? (length(previousRay) > ikTolerance ? angle(previousRay) : firstBearing);
  let bearing = requestedDistance === 0 ? fallback : angle(delta);
  if (previous && requestedDistance > ikTolerance && requestedDistance < inner) {
    // The target has no reachable position inside this circle. Limit the change
    // in bearing near its center, then give the pointer full control at its edge.
    const limit = Math.PI * (requestedDistance / inner);
    bearing = fallback + clamp(degrees(bearing - fallback) * radians, -limit, limit);
  }

  let upperAngle;
  if (reach === 0) {
    // An explicit flip records the next branch while keeping the folded pose.
    upperAngle = firstBearing;
  } else {
    // Factoring the height avoids subtracting nearly equal squared lengths.
    // Normalizing first also keeps the products in range.
    const d = reach / outer;
    const lower = inner / outer;
    const projection = (d + ((first - second) / outer) / d) / 2;
    const height = Math.sqrt(Math.max(0, (1 - d) * (1 + d) * (d - lower) * (d + lower))) / (2 * d);
    const turn = Math.atan2(height, projection);
    upperAngle = bearing - bend * turn;
    if (!flip && previous && inner <= ikTolerance &&
        Math.abs(degrees(bearing - fallback)) > 90) {
      const oldRay = offset(previous.target, base);
      const swept = offset(delta, oldRay);
      const sweptLength = length(swept);
      const foldArea = Math.min(0.5, first / 20);
      const nearFold = Math.min(length(oldRay), requestedDistance) <= 2 * foldArea;
      if (nearFold && sweptLength > 0 && Math.abs(cross(oldRay, swept)) / sweptLength <= foldArea) {
        const other = bearing + bend * turn;
        if (Math.abs(degrees(other - firstBearing)) < Math.abs(degrees(upperAngle - firstBearing))) {
          upperAngle = other;
          bend = -bend;
        }
      }
    }
  }
  const middle = pointAt(base, upperAngle, first);
  const reached = pointAt(base, bearing, reach);
  const lowerAngle = reach === 0 ? upperAngle + Math.PI : angle(offset(reached, middle));
  if (![...middle, ...reached, upperAngle, lowerAngle].every(Number.isFinite)) {
    throw new Error('手足の位置を計算できませんでした。');
  }
  return { middle, reached, angles: [upperAngle, lowerAngle], bend, bearing, target,
    reachable: distance(target, reached) <= ikTolerance };
}

const limbs = [
  ['leftArm', '左手首', 'left', 'upperArm', 'forearm'],
  ['rightArm', '右手首', 'right', 'upperArm', 'forearm'],
  ['leftLeg', '左足首', 'left', 'thigh', 'shin'],
  ['rightLeg', '右足首', 'right', 'thigh', 'shin'],
];

export function ikChains(geometry) {
  const { graph, members } = geometry;
  return limbs.map(([key, label, side, first, second]) => {
    const upper = graph.ordered.filter(bone => bone.roleId === first + '.' + side);
    const lower = graph.ordered.filter(bone => bone.roleId === second + '.' + side);
    const [a] = upper, [b] = lower;
    let reason = '';
    if (upper.length !== 1 || lower.length !== 1) reason = '対応するボーンが揃っていません。';
    else if (b.parentId !== a.id || !members.get(jointKey(a.id, 'end'))?.includes(jointKey(b.id, 'start'))) {
      reason = '関節が正しくつながっていません。';
    } else if (Math.min(a.length, b.length) <= ikTolerance) reason = 'ボーンが短すぎます。';
    if (reason) return { key, label, reason };
    const affected = new Set();
    for (const bone of graph.ordered) {
      if (bone === a || affected.has(bone.parentId)) affected.add(bone.id);
    }
    if ([...affected].some(id => graph.byId.get(id).locked)) reason = '動くボーンにロックがかかっています。';
    return { key, label, a, b, affected, reason, defaultBend: side === 'left' ? 1 : -1 };
  });
}

export function validateIkBends(state) {
  if (state.ikBends === undefined) return;
  if (!state.bones || !state.ikBends || typeof state.ikBends !== 'object' || Array.isArray(state.ikBends)) {
    throw new Error('手足の曲げ方向が不正です。');
  }
  const chains = ikChains(restGeometry(state));
  for (const [key, bend] of Object.entries(state.ikBends)) {
    const chain = chains.find(item => item.key === key);
    if (!chain?.a || !bend || bend.upperId !== chain.a.id || bend.lowerId !== chain.b.id ||
        ![1, -1].includes(bend.direction)) throw new Error('手足の曲げ方向が不正です。');
  }
}

export function pruneIkBends(state) {
  if (!state.ikBends) return;
  const chains = ikChains(restGeometry(state));
  for (const chain of chains) {
    const bend = state.ikBends[chain.key];
    if (bend && (bend.upperId !== chain.a?.id || bend.lowerId !== chain.b?.id)) delete state.ikBends[chain.key];
  }
  if (!Object.keys(state.ikBends).length) delete state.ikBends;
}

export function chainPoints(chain, world) {
  return { base: start(world.get(chain.a.id)), joint: start(world.get(chain.b.id)),
    end: mapPoint(world.get(chain.b.id), chain.b.length, 0) };
}

export function withRotations(state, chain, rotations) {
  const trialPose = state.trialPose.filter(item => item.boneId !== chain.a.id && item.boneId !== chain.b.id);
  for (const [index, bone] of [chain.a, chain.b].entries()) {
    const existing = state.trialPose.find(item => item.boneId === bone.id);
    const rotationDeg = rotations[index];
    if (rotationDeg || existing?.dx || existing?.dy) trialPose.push({ ...existing, boneId: bone.id, rotationDeg });
  }
  return trialPose;
}

export function verifyLinks(chain, geometry, before, after) {
  function endpoint(key, world) {
    const [id, end] = key.split(':');
    return mapPoint(world.get(id), end === 'end' ? geometry.graph.byId.get(id).length : 0, 0);
  }
  for (const group of geometry.links) {
    if (!group.some(key => chain.affected.has(key.split(':')[0]))) continue;
    const origin = endpoint(group[0], before), nextOrigin = endpoint(group[0], after);
    for (const key of group.slice(1)) {
      const point = endpoint(key, before), nextPoint = endpoint(key, after);
      if (distance(nextOrigin, nextPoint) > ikTolerance &&
          distance(offset(point, origin), offset(nextPoint, nextOrigin)) > ikTolerance) {
        throw new Error('つながっている関節が離れるため、この位置には動かせません。');
      }
    }
  }
}

export function poseWithIk(state, chain, geometry, world, target, {
  previous, flip = false, reset = false, fixed = [], sumLimit, referenceWorld = world, defer = false,
} = {}) {
  if (chain.reason) throw new Error(chain.reason);
  const points = chainPoints(chain, world), rest = chainPoints(chain, geometry.world);
  const reference = referenceWorld === world ? points : chainPoints(chain, referenceWorld);
  const currentBend = bendDirection(reference.base, reference.joint, reference.end) ??
    state.ikBends?.[chain.key]?.direction ?? bendDirection(rest.base, rest.joint, rest.end) ?? chain.defaultBend;
  const ikBends = { ...state.ikBends };
  let trialPose, solution;
  if (reset) {
    const hasRotation = state.trialPose.some(item => item.rotationDeg && [chain.a.id, chain.b.id].includes(item.boneId));
    trialPose = hasRotation ? withRotations(state, chain, [0, 0]) : state.trialPose;
    delete ikBends[chain.key];
  } else {
    solution = solveTwoBone({ ...points, lengths: [chain.a.length, chain.b.length], target,
      bend: flip ? -currentBend : previous?.bend ?? currentBend, previous, flip });
    const firstWorldRest = world.get(chain.a.parentId).angle / radians + chain.a.rotationDeg % 360;
    const secondRest = chain.b.rotationDeg % 360;
    const local = ([upper, lower]) => [
      degrees(upper - firstWorldRest * radians), degrees(lower - upper - secondRest * radians),
    ];
    const previousRotations = [chain.a, chain.b].map(bone => state.trialPose.find(item => item.boneId === bone.id)?.rotationDeg ?? 0);
    let rotations = local(solution.angles);
    const limits = [state.poseLimits?.[chain.a.id], state.poseLimits?.[chain.b.id]];
    if (limits.some(limit => limit?.enabled) || fixed.some(value => value !== undefined) || sumLimit) {
      const bend = flip ? -currentBend : previous?.bend ?? currentBend;
      if (solution.bend !== bend) {
        rotations = local(solveTwoBone({ ...points, lengths: [chain.a.length, chain.b.length], target,
          bend, previous, flip: true }).angles);
      }
      solution = closestLimitedPose({ base: points.base, target, lengths: [chain.a.length, chain.b.length],
        firstWorldRest, secondRest, limits, fixed, sumLimit, bend, ideal: rotations,
        reference: previous?.rotations ?? [
          degrees(referenceWorld.get(chain.a.id).angle - referenceWorld.get(chain.a.parentId).angle -
            chain.a.rotationDeg % 360 * radians),
          degrees(referenceWorld.get(chain.b.id).angle - referenceWorld.get(chain.a.id).angle - secondRest * radians),
        ] });
      if (!solution) throw new Error('曲げる向きと回転範囲を同時に保てません。');
      if (!solution.reachable) solution.reason = '回転できる範囲では、この位置まで届きません。';
      rotations = solution.rotations;
    }
    const samePose = rotations.every((rotation, i) =>
      Math.abs(degrees((rotation - previousRotations[i] % 360) * radians)) <= 1e-9);
    trialPose = samePose ? state.trialPose : withRotations(state, chain, rotations);
    if (!samePose || flip || (previous && solution.bend !== currentBend)) {
      ikBends[chain.key] = { upperId: chain.a.id, lowerId: chain.b.id, direction: solution.bend };
    }
  }
  if (defer) return { trialPose, ikBends: Object.keys(ikBends).length ? ikBends : undefined, solution };
  const nextWorld = evaluateBones(geometry.graph, poseEntries(geometry.graph, trialPose));
  verifyLinks(chain, geometry, world, nextWorld);
  const actual = chainPoints(chain, nextWorld);
  if (solution && (distance(actual.end, solution.reached) > ikTolerance ||
      distance(actual.joint, solution.middle) > ikTolerance || distance(actual.base, points.base) > ikTolerance)) {
    throw new Error('ボーンのつながりを保てないため、手足を動かせません。');
  }
  return { trialPose, ikBends: Object.keys(ikBends).length ? ikBends : undefined, solution, world: nextWorld };
}
