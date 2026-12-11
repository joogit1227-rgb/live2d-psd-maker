export const maxBones = 512;
export const maxDepth = 128;
export const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const identity = Object.freeze({ x: 0, y: 0, angle: 0 });
const radians = Math.PI / 180;
export const degrees = angle => ((angle / radians % 360 + 540) % 360) - 180;

export function mapPoint(pose, x, y) {
  const c = Math.cos(pose.angle), s = Math.sin(pose.angle);
  return [pose.x + c * x - s * y, pose.y + s * x + c * y];
}

export function localPoint(pose, x, y) {
  return mapPoint({ ...identity, angle: -pose.angle }, x - pose.x, y - pose.y);
}

export function orderBones(bones, rigid = false) {
  if (!Array.isArray(bones) || (rigid && bones.length > maxBones)) throw new Error('ボーンは512本までです。');
  const byId = new Map(), children = new Map(), roots = [];
  for (const bone of bones) {
    if (!bone || typeof bone.id !== 'string' || !idPattern.test(bone.id) || byId.has(bone.id)) {
      throw new Error('ボーンIDが不正または重複しています。');
    }
    const nonRigid = ['scale', 'scaleX', 'scaleY', 'flipX', 'shear', 'matrix', 'transform']
      .some(key => Object.hasOwn(bone, key));
    if (![bone.x, bone.y, bone.rotationDeg].every(Number.isFinite) ||
        (rigid && (!Number.isFinite(bone.length) || bone.length <= 0 || nonRigid))) {
      throw new Error('ボーンには有限の位置・角度と正の長さを指定してください。');
    }
    byId.set(bone.id, bone);
  }
  for (const bone of bones) {
    if (bone.parentId === null) { roots.push({ bone, depth: 1 }); continue; }
    if (!byId.has(bone.parentId)) throw new Error('親ボーンが存在しません。');
    if (!children.has(bone.parentId)) children.set(bone.parentId, []);
    children.get(bone.parentId).push(bone);
  }
  const ordered = [];
  for (let i = 0; i < roots.length; i++) {
    const { bone, depth } = roots[i];
    if (rigid && depth > maxDepth) throw new Error('ボーンの階層は128段までです。');
    ordered.push(bone);
    for (const child of children.get(bone.id) ?? []) roots.push({ bone: child, depth: depth + 1 });
  }
  if (ordered.length !== bones.length) throw new Error('ボーンの親子関係が循環しています。');
  return { ordered, byId, children, rigid };
}

export function poseEntries(graph, pose) {
  if (!Array.isArray(pose) || pose.length > graph.byId.size) throw new Error('試験ポーズが不正です。');
  const result = new Map();
  for (const item of pose) {
    const bone = graph.byId.get(item?.boneId);
    if (!bone || result.has(item.boneId) || !Number.isFinite(item.rotationDeg) ||
        ['dx', 'dy'].some(key => Object.hasOwn(item, key) && !Number.isFinite(item[key])) ||
        (bone.parentId !== null && (item.dx !== undefined || item.dy !== undefined))) {
      throw new Error('試験ポーズの回転またはルート移動が不正です。');
    }
    result.set(item.boneId, item);
  }
  return result;
}

export function evaluateBones(graph, pose = new Map()) {
  const world = new Map([[null, identity]]);
  for (const bone of graph.ordered) {
    const parent = world.get(bone.parentId), change = pose.get(bone.id);
    const [x, y] = mapPoint(parent, bone.x + (change?.dx ?? 0), bone.y + (change?.dy ?? 0));
    const rotation = graph.rigid ? bone.rotationDeg % 360 + (change?.rotationDeg ?? 0) % 360
      : change?.absoluteRotation ?? bone.rotationDeg;
    const angle = parent.angle + rotation * radians;
    const next = { x, y, angle };
    const end = mapPoint(next, bone.length ?? 0, 0);
    if (![x, y, angle, ...end].every(Number.isFinite)) throw new Error('ボーンの変換が範囲を超えています。');
    world.set(bone.id, next);
  }
  return world;
}

export function transformPartBetween(part, from, to) {
  const [x, y] = mapPoint(to, ...localPoint(from, part.x, part.y));
  return { ...part, x, y, transform: { ...part.transform,
    rotationDeg: degrees(to.angle - from.angle + part.transform.rotationDeg * radians) } };
}

export function validateRigState(state) {
  const graph = orderBones(state.bones, true);
  const trial = poseEntries(graph, state.trialPose);
  const rest = evaluateBones(graph), world = evaluateBones(graph, trial);
  if (state.jointLinks !== undefined) checkedJointLinks(state.jointLinks, jointPoints(graph, rest));
  if (state.symmetryAxis !== undefined && !Number.isFinite(state.symmetryAxis)) {
    throw new Error('左右対称の中心位置が不正です。');
  }
  for (const bone of state.bones) {
    if (typeof bone.name !== 'string' || !bone.name.trim() ||
        typeof bone.visible !== 'boolean' || typeof bone.locked !== 'boolean' ||
        (bone.roleId !== undefined && (typeof bone.roleId !== 'string' || !idPattern.test(bone.roleId)))) {
      throw new Error('ボーンの名称または表示設定が不正です。');
    }
  }
  for (const part of state.parts) {
    if (part.boneId == null) continue;
    if (!graph.byId.has(part.boneId)) throw new Error('割り当て先のボーンがありません。');
    const moved = transformPartBetween(part, rest.get(part.boneId), world.get(part.boneId));
    if (![moved.x, moved.y, moved.transform.rotationDeg].every(Number.isFinite)) {
      throw new Error('パーツの変換が範囲を超えています。');
    }
  }
  if (state.showBones !== undefined && typeof state.showBones !== 'boolean' ||
      state.boneOpacity !== undefined && (!Number.isFinite(state.boneOpacity) || state.boneOpacity < 0 || state.boneOpacity > 1)) {
    throw new Error('骨格の表示設定が不正です。');
  }
  return graph;
}

export const jointKey = (boneId, end) => boneId + ':' + end;

function samePoint(a, b) {
  const tolerance = Math.min(1e-7, 1024 * Number.EPSILON * Math.max(1, ...a.map(Math.abs), ...b.map(Math.abs)));
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tolerance;
}

function jointPoints(graph, world) {
  return new Map(graph.ordered.flatMap(bone => {
    const start = world.get(bone.id);
    return [[jointKey(bone.id, 'start'), [start.x, start.y]],
      [jointKey(bone.id, 'end'), mapPoint(start, bone.length, 0)]];
  }));
}

function checkedJointLinks(links, points) {
  if (!Array.isArray(links) || links.length > points.size / 2) throw new Error('関節の接続情報が不正です。');
  const seen = new Set();
  for (const group of links) {
    if (!Array.isArray(group) || group.length < 2 || group.length > points.size) throw new Error('関節の接続情報が不正です。');
    const bones = new Set();
    const first = points.get(group[0]);
    for (const key of group) {
      const point = points.get(key), boneId = typeof key === 'string' ? key.split(':')[0] : '';
      if (!first || !point || seen.has(key) || bones.has(boneId) || !samePoint(first, point)) {
        throw new Error('接続した関節の位置または参照が不正です。');
      }
      seen.add(key);
      bones.add(boneId);
    }
  }
  return links;
}

export function restGeometry(state, graph = orderBones(state.bones ?? [], true), world = evaluateBones(graph)) {
  const points = jointPoints(graph, world);
  const legacy = new Map();
  if (state.jointLinks === undefined) {
    for (const bone of graph.ordered) {
      if (bone.parentId === null) continue;
      const parentEnd = jointKey(bone.parentId, 'end'), start = jointKey(bone.id, 'start');
      if (!samePoint(points.get(parentEnd), points.get(start))) continue;
      if (!legacy.has(parentEnd)) legacy.set(parentEnd, [parentEnd]);
      legacy.get(parentEnd).push(start);
    }
  }
  const links = state.jointLinks ?? [...legacy.values()];
  const members = new Map(links.flatMap(group => group.map(key => [key, group])));
  return { graph, world, points, links, members };
}

export function oppositeJoint(geometry, key) {
  const [id, end] = key.split(':');
  const role = geometry.graph.byId.get(id)?.roleId;
  if (!role?.match(/\.(left|right)$/)) return null;
  const opposite = role.replace(/(left|right)$/, side => side === 'left' ? 'right' : 'left');
  const candidates = geometry.graph.ordered.filter(bone => bone.roleId === opposite);
  if (candidates.length !== 1) return null;
  const result = jointKey(candidates[0].id, end);
  return geometry.members.get(key)?.includes(result) ? null : result;
}

export function alignRestJointHeights(state, action, selected) {
  const geometry = restGeometry(state);
  const seen = new Set(), targets = [];
  const keys = action === 'all' ? geometry.points.keys() : [selected];
  const first = key => geometry.members.get(key)?.[0] ?? key;
  for (const key of keys) {
    if (!geometry.points.has(key)) continue;
    const opposite = oppositeJoint(geometry, key);
    if (!opposite) continue;
    const pair = [first(key), first(opposite)].sort().join('|');
    if (seen.has(pair)) continue;
    seen.add(pair);
    const [x, y] = geometry.points.get(key), [otherX, otherY] = geometry.points.get(opposite);
    const height = action === 'copy' ? y : y / 2 + otherY / 2;
    if (action !== 'copy') targets.push([key, [x, height]]);
    targets.push([opposite, [otherX, height]]);
  }
  if (targets.length) moveRestJoints(state, targets, { geometry });
}

export function moveRestJoints(state, targets, { link = 'off', geometry = restGeometry(state) } = {}) {
  const points = new Map(geometry.points);
  const updated = new Map();
  const assign = (key, point) => {
    if (!points.has(key) || !point.every(Number.isFinite)) throw new Error('有限の関節座標を指定してください。');
    for (const endpoint of geometry.members.get(key) ?? [key]) {
      if (updated.has(endpoint) && !samePoint(updated.get(endpoint), point)) {
        throw new Error('同じ関節に異なる位置を指定できません。');
      }
      updated.set(endpoint, point);
    }
  };
  const axis = state.symmetryAxis ?? state.canvas.width / 2;
  for (const [key, point] of targets) {
    assign(key, point);
    const opposite = link !== 'off' && oppositeJoint(geometry, key);
    if (opposite) assign(opposite, [link === 'xy' ? 2 * axis - point[0] : geometry.points.get(opposite)[0], point[1]]);
  }
  if (![...updated].some(([key, point]) => !samePoint(points.get(key), point))) return;
  for (const [key, point] of updated) points.set(key, point);

  const local = new Map(), world = new Map([[null, identity]]);
  for (const bone of geometry.graph.ordered) {
    const startKey = jointKey(bone.id, 'start'), endKey = jointKey(bone.id, 'end');
    const start = points.get(startKey), end = points.get(endKey);
    const changed = !samePoint(start, geometry.points.get(startKey)) || !samePoint(end, geometry.points.get(endKey));
    if (changed && bone.locked) throw new Error('接続先にロック中のボーンがあります。');
    const length = changed ? Math.hypot(end[0] - start[0], end[1] - start[1]) : bone.length;
    if (!(length > 0) || !Number.isFinite(length) || (changed && length < 1e-8)) {
      throw new Error('始点と終点が重なり、ボーンが短すぎます。');
    }
    const angle = changed ? Math.atan2(end[1] - start[1], end[0] - start[0]) : geometry.world.get(bone.id).angle;
    const parent = world.get(bone.parentId), oldParent = geometry.world.get(bone.parentId);
    const parentChanged = parent.x !== oldParent.x || parent.y !== oldParent.y || parent.angle !== oldParent.angle;
    if (changed || parentChanged) {
      const [x, y] = localPoint(parent, ...start);
      if (![x, y, angle].every(Number.isFinite)) throw new Error('関節の移動量が範囲を超えています。');
      local.set(bone.id, { ...bone, x, y, length, rotationDeg: degrees(angle - parent.angle) });
    }
    world.set(bone.id, { x: start[0], y: start[1], angle });
  }
  state.bones = state.bones.map(bone => local.get(bone.id) ?? bone);
  state.jointLinks = geometry.links;
}

export function transformRestSkeleton(state, pivot, scale, offset) {
  if (!(scale > 0) || !Number.isFinite(scale) || ![...pivot, ...offset].every(Number.isFinite)) {
    throw new Error('骨格の移動量または倍率が不正です。');
  }
  const geometry = restGeometry(state);
  const axis = state.symmetryAxis ?? state.canvas.width / 2;
  const nextAxis = pivot[0] + (axis - pivot[0]) * scale + offset[0];
  if (!Number.isFinite(nextAxis)) throw new Error('左右対称の中心位置が不正です。');
  const targets = [...geometry.points].filter(([key]) => (geometry.members.get(key)?.[0] ?? key) === key);
  moveRestJoints(state, targets.map(([key, point]) =>
    [key, point.map((value, i) => pivot[i] + (value - pivot[i]) * scale + offset[i])]), { geometry });
  if (axis !== nextAxis) state.symmetryAxis = nextAxis;
}

export function reparentBone(state, id, parentId) {
  const graph = orderBones(state.bones, true);
  const world = evaluateBones(graph);
  const bone = graph.byId.get(id);
  if (!bone || !world.has(parentId)) throw new Error('親または対象がありません。');
  const current = world.get(id), parent = world.get(parentId);
  const [x, y] = localPoint(parent, current.x, current.y);
  const updated = { ...bone, parentId, x, y, rotationDeg: degrees(current.angle - parent.angle) };
  evaluateBones(orderBones(state.bones.map(item => item === bone ? updated : item), true));
  Object.assign(bone, updated);
  if (parentId !== null) state.trialPose = state.trialPose.map(item => item.boneId === id
    ? { boneId: id, rotationDeg: item.rotationDeg } : item);
}

export function removeBone(state, id) {
  const bone = state.bones.find(item => item.id === id);
  if (!bone) return;
  for (const child of state.bones.filter(item => item.parentId === id)) reparentBone(state, child.id, bone.parentId);
  state.bones = state.bones.filter(item => item.id !== id);
  if (state.jointLinks !== undefined) state.jointLinks = state.jointLinks
    .map(group => group.filter(key => !key.startsWith(id + ':'))).filter(group => group.length > 1);
  state.trialPose = state.trialPose.filter(item => item.boneId !== id);
  for (const part of state.parts) if (part.boneId === id) part.boneId = null;
}

export function makeBone(canvas, { start, end, parentId = null, parent = identity, name = 'ボーン', roleId } = {}) {
  start ??= [canvas.width / 2, canvas.height / 2];
  end ??= [start[0] + Math.max(1, canvas.width / 10), start[1]];
  const [x, y] = localPoint(parent, ...start);
  const dx = end[0] - start[0], dy = end[1] - start[1];
  return { id: 'bone-' + crypto.randomUUID(), name, parentId, x, y, length: Math.hypot(dx, dy),
    rotationDeg: degrees(Math.atan2(dy, dx) - parent.angle), visible: true, locked: false, ...(roleId ? { roleId } : {}) };
}

export function humanTemplate(canvas) {
  const bones = [];
  const add = (parent, name, roleId, a, b) => {
    const point = ([x, y]) => [x * canvas.width, y * canvas.height];
    const bone = makeBone(canvas, { name, roleId, start: point(a), end: point(b), parentId: parent?.id ?? null,
      parent: parent ? evaluateBones(orderBones(bones, true)).get(parent.id) : identity });
    bones.push(bone);
    return bone;
  };
  const root = add(null, 'ルート', null, [.5, .51], [.5, .46]);
  const pelvis = add(root, '腰', 'pelvis', [.5, .46], [.5, .41]);
  const spine = add(pelvis, '背骨', 'spine', [.5, .41], [.5, .30]);
  const chest = add(spine, '胸', null, [.5, .30], [.5, .20]);
  const neck = add(chest, '首', 'neck', [.5, .20], [.5, .16]);
  add(neck, '頭', 'head', [.5, .16], [.5, .06]);
  for (const side of ['left', 'right']) {
    const label = side === 'left' ? '左' : '右';
    const mirror = ([x, y]) => [side === 'left' ? 1 - x : x, y];
    function chain(parent, names, points) {
      names.forEach(([name, role], i) => {
        parent = add(parent, label + name, role + '.' + side, mirror(points[i]), mirror(points[i + 1]));
      });
    }
    chain(chest, [['肩', 'shoulder'], ['上腕', 'upperArm'], ['前腕', 'forearm'], ['手', 'hand']],
      [[.5, .21], [.41, .23], [.37, .35], [.31, .47], [.30, .52]]);
    chain(pelvis, [['太もも', 'thigh'], ['すね', 'shin'], ['足先', 'toe']],
      [[.44, .47], [.404, .66], [.376, .885], [.35, .95]]);
  }
  return bones;
}
