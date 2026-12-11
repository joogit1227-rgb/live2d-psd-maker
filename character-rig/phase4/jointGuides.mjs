import { jointKey } from './rig.mjs';

export const automaticMidpointSources = ['right-arm', 'left-arm', 'right-leg', 'left-leg'];

const guideRoles = {
  'right-arm': ['upperArm.right', 'hand.right'],
  'left-arm': ['upperArm.left', 'hand.left'],
  'right-leg': ['thigh.right', 'toe.right'],
  'left-leg': ['thigh.left', 'toe.left'],
  shoulders: ['upperArm.right', 'upperArm.left'],
  hips: ['thigh.right', 'thigh.left'],
};

export function automaticMidpointSource(geometry, key) {
  const [id, end] = key?.split(':') ?? [];
  const role = geometry.graph.byId.get(id)?.roleId;
  const [segment, side] = role?.split('.') ?? [];
  if (side !== 'left' && side !== 'right') return null;
  if ((segment === 'upperArm' && end === 'end') || (segment === 'forearm' && end === 'start')) return side + '-arm';
  if ((segment === 'thigh' && end === 'end') || (segment === 'shin' && end === 'start')) return side + '-leg';
  return null;
}

export function jointMidpoint(geometry, source, customPoints) {
  if (source === 'custom') return midpoint(customPoints);
  const points = guideRoles[source]?.map(role => {
    const matches = geometry.graph.ordered.filter(bone => bone.roleId === role);
    return matches.length === 1 ? geometry.points.get(jointKey(matches[0].id, 'start')) : null;
  });
  return midpoint(points);
}

function midpoint(points) {
  if (points?.length !== 2 || !points.every(point => point?.every(Number.isFinite))) return null;
  const [first, second] = points;
  return first.map((value, axis) => value / 2 + second[axis] / 2);
}

export function snapJointPoint(point, guides, screenScale, previous = {}, enabled = true) {
  const active = {};
  const snapped = [...point];
  if (!enabled) return { point: snapped, active };
  if (guides.point) {
    const distance = Math.hypot(...point.map((value, axis) => (value - guides.point[axis]) * screenScale[axis]));
    const retained = previous.x === 'midpoint' && previous.y === 'midpoint';
    if (distance <= (retained ? 15 : 10)) {
      return { point: [...guides.point], active: { x: 'midpoint', y: 'midpoint' } };
    }
  }
  for (const [axis, key] of ['x', 'y'].entries()) {
    const distance = guide => Math.abs(guide.value - point[axis]) * screenScale[axis];
    const targets = guides[key];
    const latched = targets.find(guide => guide.id === previous[key]);
    const nearest = targets.reduce((best, guide) => !best || distance(guide) < distance(best) ? guide : best, null);
    const target = latched && distance(latched) <= 15 ? latched : nearest && distance(nearest) <= 10 ? nearest : null;
    if (!target) continue;
    snapped[axis] = target.value;
    active[key] = target.id;
  }
  return { point: snapped, active };
}
