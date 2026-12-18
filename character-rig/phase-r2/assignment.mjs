import { jointKey, restGeometry } from '../phase4/rig.mjs';

const sided = new Set(['shoulder', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'toe']);

export function assemblyGeometry(state) {
  if (!state.bones?.length) return null;
  const geometry = restGeometry(state);
  const roles = new Map();
  for (const bone of geometry.graph.ordered) {
    if (!bone.roleId) continue;
    roles.set(bone.roleId, roles.has(bone.roleId) ? null : bone);
  }
  return { geometry, roles, tolerance: Math.max(4, state.canvas.height * 0.025) };
}

function closestSegment(geometry, bone, x, y) {
  const a = geometry.points.get(jointKey(bone.id, 'start'));
  const b = geometry.points.get(jointKey(bone.id, 'end'));
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  const point = [a[0] + t * dx, a[1] + t * dy];
  return { point, distance: Math.hypot(point[0] - x, point[1] - y) };
}

function swingCandidate(bounds, geometry, parent, x, y) {
  const { point } = closestSegment(geometry, parent, x, y);
  const root = [Math.max(bounds.left, Math.min(bounds.right, point[0])), Math.max(bounds.top, Math.min(bounds.bottom, point[1]))];
  const tip = [x, Math.abs(root[1] - bounds.top) > Math.abs(root[1] - bounds.bottom) ? bounds.top : bounds.bottom];
  return Math.hypot(tip[0] - root[0], tip[1] - root[1]) > 2 ? { parentId: parent.id, root, tip } : null;
}

export function proposeAssignment(part, row, rig, previous) {
  const { tag, bounds, placed } = row;
  if (part.locked || part.meshId || part.cutout || part.boneId != null ||
      (previous && Object.hasOwn(previous, 'binding') && (part.boneId ?? null) !== previous.binding)) {
    return { status: 'preserved' };
  }
  if (tag.kind === 'fixed') return { status: 'fixed' };
  if (!rig || !bounds) return { status: 'unresolved', reason: '割り当てに使える骨格または素材の範囲がありません。' };
  const { geometry, roles, tolerance } = rig;
  const roleIds = tag.roles.map(role => sided.has(role) ? role + '.' + tag.side : role);
  const options = roleIds.map(id => roles.get(id)).filter(Boolean);
  if (!options.length) return { status: 'unresolved', reason: '対応するボーンを一つに特定できません。' };
  const x = (bounds.left + bounds.right) / 2, y = (bounds.top + bounds.bottom) / 2;
  const radius = Math.hypot(bounds.right - bounds.left, bounds.bottom - bounds.top) / 2;
  const plausible = options.filter(bone => closestSegment(geometry, bone, x, y).distance <= radius + tolerance);
  if (!plausible.length) return { status: 'unresolved', reason: '素材の位置と対応するボーンを確認してください。' };
  const influences = plausible.map(bone => bone.id);
  if (tag.kind === 'swing' || tag.kind === 'deform') {
    const result = { status: 'candidate', influences };
    if (tag.kind === 'swing' && placed && plausible.length === 1) {
      const swing = swingCandidate(bounds, geometry, plausible[0], x, y);
      if (swing) result.swing = swing;
    }
    return result;
  }
  if (tag.kind !== 'rigid' || plausible.length !== 1 || !placed) {
    return { status: 'candidate', influences };
  }
  const [bone] = plausible;
  const opposite = roles.get(bone.roleId.replace(/\.(left|right)$/, (_, side) => side === 'left' ? '.right' : '.left'));
  if (opposite && opposite !== bone && closestSegment(geometry, opposite, x, y).distance + tolerance <
      closestSegment(geometry, bone, x, y).distance) {
    return { status: 'unresolved', reason: '素材の左右と関節の位置が一致するか確認してください。' };
  }
  return { status: 'assigned', boneId: bone.id, influences };
}
