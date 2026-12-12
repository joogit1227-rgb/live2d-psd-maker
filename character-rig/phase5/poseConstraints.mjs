import { degrees } from '../phase4/rig.mjs';

const rad = Math.PI / 180;
export const positionTolerance = 1e-6;
export const angleTolerance = 1e-5;
const epsilon = 1e-9;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrap = angle => degrees(angle * rad);
const vector = (angle, length) => [Math.cos(angle * rad) * length, Math.sin(angle * rad) * length];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function bands(min, max, low, high) {
  const result = [];
  for (let turn = Math.ceil((low - max - epsilon) / 360); turn <= Math.floor((high - min + epsilon) / 360); turn++) {
    result.push([Math.max(low, min + turn * 360), Math.min(high, max + turn * 360)]);
  }
  return result;
}

export function validLimit(limit) {
  return limit && typeof limit.enabled === 'boolean' && Number.isFinite(limit.minDeg) &&
    Number.isFinite(limit.maxDeg) && limit.minDeg >= -180 && limit.minDeg <= 180 &&
    limit.maxDeg >= limit.minDeg && limit.maxDeg - limit.minDeg <= 360;
}

export function limitedRotation(angle, limit) {
  if (!limit?.enabled) return angle;
  const normalized = wrap(angle);
  const options = [normalized - 360, normalized, normalized + 360, normalized + 720];
  const best = options.reduce((a, b) => Math.abs(b - clamp(b, limit.minDeg, limit.maxDeg)) <
    Math.abs(a - clamp(a, limit.minDeg, limit.maxDeg)) ? b : a);
  return clamp(best, limit.minDeg, limit.maxDeg);
}

export function withinLimit(angle, limit) {
  return Math.abs(wrap(angle - limitedRotation(angle, limit))) <= angleTolerance;
}

function rotationBands(limit, fixed) {
  if (fixed !== undefined) {
    if (!withinLimit(fixed, limit)) return [];
    return bands(wrap(fixed), wrap(fixed), -180, 180);
  }
  return limit?.enabled ? bands(limit.minDeg, limit.maxDeg, -180, 180) : [[-180, 180]];
}

// q1 and q2 are local offsets from the rest rotations. Limiting the
// distal joint while holding its world angle constrains q1 + q2.
export function closestLimitedPose({ base, target, lengths, firstWorldRest, secondRest, limits, fixed = [],
  sumLimit, bend, reference, ideal }) {
  const goal = [target[0] - base[0], target[1] - base[1]];
  const firstRest = wrap(firstWorldRest);
  const lowerRest = wrap(secondRest);
  const firstBands = rotationBands(limits[0], fixed[0]);
  const secondBands = rotationBands(limits[1], fixed[1]);
  const bendBands = bands((bend > 0 ? 0 : -180) - lowerRest, (bend > 0 ? 180 : 0) - lowerRest, -180, 180);
  const sumBands = sumLimit ? bands(...sumLimit, -360, 360) : [[-360, 360]];
  let best;
  let active;
  function consider(q1, q2) {
    const [x0, x1, y0, y1, s0, s1] = active;
    if (q1 < x0 - epsilon || q1 > x1 + epsilon || q2 < y0 - epsilon || q2 > y1 + epsilon ||
        q1 + q2 < s0 - epsilon || q1 + q2 > s1 + epsilon) return;
    const upper = q1 + firstRest, lower = upper + q2 + lowerRest;
    const u = vector(upper, lengths[0]), v = vector(lower, lengths[1]);
    const reached = [u[0] + v[0], u[1] + v[1]];
    const error = distance(reached, goal);
    const movement = Math.hypot(wrap(q1 - reference[0]), wrap(q2 - reference[1]));
    if (!best || error < best.error - epsilon || (Math.abs(error - best.error) <= epsilon && movement < best.movement - epsilon)) {
      best = { rotations: [wrap(q1), wrap(q2)], angles: [upper * rad, lower * rad],
        middle: [base[0] + u[0], base[1] + u[1]], reached: [base[0] + reached[0], base[1] + reached[1]],
        target, error, movement, bend, reachable: error <= positionTolerance };
    }
  }
  function edge(low, high, at, center, refAngle) {
    if (low > high + epsilon) return;
    consider(...at(low));
    consider(...at(high));
    const [q1, q2] = at(low);
    const u = vector(q1 + firstRest, lengths[0]);
    const v = vector(q1 + firstRest + q2 + lowerRest, lengths[1]);
    const rx = u[0] + v[0] - center[0], ry = u[1] + v[1] - center[1];
    const gx = goal[0] - center[0], gy = goal[1] - center[1];
    if (Math.hypot(rx, ry) <= epsilon || Math.hypot(gx, gy) <= epsilon) {
      // All points on this arc are equally close to the goal.
      for (const [value] of bands(refAngle, refAngle, low - 360, high + 360)) consider(...at(clamp(value, low, high)));
    } else {
      const aimed = low + (Math.atan2(gy, gx) - Math.atan2(ry, rx)) / rad;
      for (const [value] of bands(aimed, aimed, low, high)) consider(...at(value));
    }
  }
  for (const [x0, x1] of firstBands) for (const [lo, hi] of secondBands) for (const [bendLo, bendHi] of bendBands) {
    const y0 = Math.max(lo, bendLo), y1 = Math.min(hi, bendHi);
    if (y0 > y1 + epsilon) continue;
    for (const [s0, s1] of sumBands) {
      active = [x0, x1, y0, y1, s0, s1];
      if (ideal) {
        for (const [x] of bands(ideal[0], ideal[0], x0, x1)) {
          for (const [y] of bands(ideal[1], ideal[1], y0, y1)) consider(x, y);
        }
      }
      for (const x of [x0, x1]) edge(Math.max(y0, s0 - x), Math.min(y1, s1 - x), y => [x, y],
        vector(x + firstRest, lengths[0]), reference[1]);
      for (const y of [y0, y1]) edge(Math.max(x0, s0 - y), Math.min(x1, s1 - y), x => [x, y], [0, 0], reference[0]);
      for (const s of [s0, s1]) edge(Math.max(x0, s - y1), Math.min(x1, s - y0), x => [x, s - x],
        vector(s + firstRest + lowerRest, lengths[1]), (reference[0] + s - reference[1]) / 2);
    }
  }
  return best;
}
