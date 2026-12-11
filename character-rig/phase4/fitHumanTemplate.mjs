import { humanTemplate, jointKey, moveRestJoints, removeBone, restGeometry } from './rig.mjs';

// A single list keeps the canvas prompts and the joints they adjust in sync.
export const fitLandmarks = [
  { key: 'head', label: '頭のてっぺんの中央', role: 'head', end: 'end', required: true },
  { key: 'waist', label: '腰の中央', role: 'pelvis', required: true },
  { key: 'rightShoulder', label: '画面左の肩関節', role: 'upperArm.right', required: true },
  { key: 'leftShoulder', label: '画面右の肩関節', role: 'upperArm.left', required: true },
  { key: 'rightAnkle', label: '画面左の足首', role: 'toe.right', required: true },
  { key: 'leftAnkle', label: '画面右の足首', role: 'toe.left', required: true },
  { key: 'rightElbow', label: '画面左の肘', role: 'forearm.right' },
  { key: 'leftElbow', label: '画面右の肘', role: 'forearm.left' },
  { key: 'rightKnee', label: '画面左の膝', role: 'shin.right' },
  { key: 'leftKnee', label: '画面右の膝', role: 'shin.left' },
  { key: 'neck', label: '首の付け根の中央', role: 'neck' },
  { key: 'rightWrist', label: '画面左の手首', role: 'hand.right' },
  { key: 'leftWrist', label: '画面右の手首', role: 'hand.left' },
  { key: 'rightHip', label: '画面左の股関節', role: 'thigh.right' },
  { key: 'leftHip', label: '画面右の股関節', role: 'thigh.left' },
];

export function humanTemplateLinks(bones) {
  const geometry = restGeometry({ bones });
  const shoulderCenter = bones.filter(bone => /^shoulder\./.test(bone.roleId ?? ''))
    .map(bone => jointKey(bone.id, 'start'));
  return [...geometry.links, shoulderCenter];
}

function lerp(a, b, t) { return a + (b - a) * t; }

export function fitHumanTemplate(canvas, points) {
  for (const { key, required } of fitLandmarks) {
    const point = points[key];
    if (!point && !required) continue;
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
        point[0] < 0 || point[0] > canvas.width || point[1] < 0 || point[1] > canvas.height) {
      throw new Error('原画の範囲内で目印を指定してください。');
    }
  }
  const { head, waist, rightShoulder, leftShoulder, rightAnkle, leftAnkle } = points;
  const shoulderY = (rightShoulder[1] + leftShoulder[1]) / 2;
  const ankleY = (rightAnkle[1] + leftAnkle[1]) / 2;
  if (!(head[1] < shoulderY && shoulderY < waist[1] && waist[1] < ankleY)) {
    throw new Error('頭・肩・腰・足首が上から順に並ぶように指定してください。');
  }
  const centerAt = height => lerp(head[0], waist[0], Math.min(1, (height - head[1]) / (waist[1] - head[1])));
  const shoulderCenter = centerAt(shoulderY);
  if (!(rightShoulder[0] < shoulderCenter && shoulderCenter < leftShoulder[0] && rightAnkle[0] < leftAnkle[0])) {
    throw new Error('肩と足首は画面左側、右側の順に指定してください。頭と腰の中央も確認してください。');
  }
  const bones = humanTemplate(canvas);
  const state = { canvas, bones, jointLinks: humanTemplateLinks(bones), symmetryAxis: waist[0] };
  const geometry = restGeometry(state);
  const sourceY = [.06, .23, .46, .885];
  const targetY = [head[1], shoulderY, waist[1], ankleY];
  const fitY = fraction => {
    const slot = fraction <= sourceY[1] ? 0 : fraction <= sourceY[2] ? 1 : 2;
    return lerp(targetY[slot], targetY[slot + 1], (fraction - sourceY[slot]) / (sourceY[slot + 1] - sourceY[slot]));
  };
  const roles = new Map(bones.map(bone => [bone.roleId, bone.id]));
  const exact = new Map();
  for (const { key, role, end = 'start' } of fitLandmarks) {
    if (!points[key]) continue;
    const endpoint = jointKey(roles.get(role), end);
    exact.set(geometry.members.get(endpoint)?.[0] ?? endpoint, points[key]);
  }
  const targets = [];
  for (const [endpoint, [x, y]] of geometry.points) {
    if ((geometry.members.get(endpoint)?.[0] ?? endpoint) !== endpoint) continue;
    if (exact.has(endpoint)) {
      targets.push([endpoint, exact.get(endpoint)]);
      continue;
    }
    const fraction = y / canvas.height, fittedY = fitY(fraction);
    const right = x < canvas.width / 2;
    const shoulder = right ? rightShoulder : leftShoulder, ankle = right ? rightAnkle : leftAnkle;
    const upperWidth = Math.abs(shoulder[0] - shoulderCenter) / .09;
    const lowerWidth = Math.abs(ankle[0] - waist[0]) / .124;
    const leg = /^(thigh|shin|toe)\./.test(geometry.graph.byId.get(endpoint.split(':')[0]).roleId ?? '');
    const width = leg ? lerp(upperWidth, lowerWidth, Math.min(1, Math.max(0, (fraction - .46) / .425))) : upperWidth;
    targets.push([endpoint, [centerAt(fittedY) + (x / canvas.width - .5) * width, fittedY]]);
  }
  moveRestJoints(state, targets, { geometry });
  return { bones: state.bones, jointLinks: state.jointLinks, symmetryAxis: state.symmetryAxis };
}

export function fitDetectedHuman(canvas, detection) {
  const { width, height, joints, bottomClipped } = detection;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width > canvas.width || height > canvas.height ||
      width < 1 || height < 1 || !joints) throw new Error('原画と制作範囲の寸法が合いません。');
  const point = (name, minConfidence = 0.4) => {
    const joint = joints[name];
    if (!joint || ![joint.x, joint.y, joint.confidence].every(Number.isFinite) || joint.confidence < minConfidence ||
        joint.x < 0 || joint.y < 0 || joint.x > width || joint.y > height) {
      return null;
    }
    return [joint.x, joint.y];
  };
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const required = name => {
    const value = point(name);
    if (!value) throw new Error('骨格の基準になる関節を十分な確かさで検出できませんでした。');
    return value;
  };
  const anchors = {};
  for (const [side, prefix] of [['left', 'l_'], ['right', 'r_']]) {
    for (const name of ['Shoulder', 'Elbow', 'Wrist', 'Hip', 'Knee', 'Ankle']) {
      anchors[side + name] = point(prefix + name.toLowerCase());
    }
  }
  const eyes = mid(required('l_eye'), required('r_eye'));
  const ears = mid(point('l_ear') ?? eyes, point('r_ear') ?? eyes);
  const shoulders = mid(required('r_shoulder'), required('l_shoulder'));
  anchors.waist = mid(required('r_hip'), required('l_hip'));
  anchors.head = [ears[0], Math.max(0, eyes[1] - (shoulders[1] - eyes[1]) * 0.48)];
  anchors.neck = [lerp(ears[0], shoulders[0], 0.7), lerp(ears[1], shoulders[1], 0.82)];
  const hands = {}, feet = {};
  for (const [side, prefix] of [['left', 'l_'], ['right', 'r_']]) {
    const palms = ['index', 'middle', 'ring'].map(finger => point(prefix + 'palm_' + finger)).filter(Boolean);
    if (!anchors[side + 'Wrist']) {
      const candidates = [point(prefix + 'hand_root'), point(prefix + 'close_wrist', palms.length ? 0.4 : 0.5)].filter(Boolean);
      anchors[side + 'Wrist'] = recoveredWrist(anchors[side + 'Shoulder'], anchors[side + 'Elbow'], candidates, palms);
    }
    hands[side] = detectedHandEnd(anchors[side + 'Elbow'], anchors[side + 'Wrist'], palms, [width, height]);
    const toes = ['big_toe', 'small_toe'].map(name => point(prefix + name)).filter(Boolean);
    feet[side] = detectedToeEnd(anchors[side + 'Knee'], anchors[side + 'Ankle'], toes, height, bottomClipped);
  }
  if (Object.values(anchors).every(Boolean) && (!bottomClipped || ['right', 'left'].every(side =>
    height - anchors[side + 'Ankle'][1] >= (anchors[side + 'Ankle'][1] - anchors[side + 'Hip'][1]) * 0.12))) {
    const fitted = fitHumanTemplate(canvas, anchors);
    const state = { canvas, ...fitted, parts: [], trialPose: [] };
    const targets = [];
    for (const [role, ends] of [['hand', hands], ['toe', feet]]) {
      for (const side of ['right', 'left']) {
        const bone = state.bones.find(item => item.roleId === role + '.' + side);
        if (ends[side]) targets.push([jointKey(bone.id, 'end'), ends[side]]);
        else removeBone(state, bone.id);
      }
    }
    moveRestJoints(state, targets);
    return { ...fitted, bones: state.bones, jointLinks: state.jointLinks,
      ...(state.bones.length < fitted.bones.length ? { partial: true } : {}) };
  }
  return fitVisibleBones(canvas, { width, height }, anchors, hands, feet);
}

function distance(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

function recoveredWrist(shoulder, elbow, candidates, palms) {
  if (!shoulder || !elbow) return null;
  const upperArm = distance(shoulder, elbow);
  if (upperArm <= 1) return null;
  return candidates.find(wrist => {
    const forearm = distance(elbow, wrist);
    if (forearm < upperArm * 0.25 || forearm > upperArm * 1.8) return false;
    return !palms.length || palms.some(palm => extendsLimb(elbow, wrist, palm, 0.09, 0.75));
  }) ?? null;
}

function extendsLimb(previous, joint, point, minRatio, maxRatio) {
  const [x, y] = [joint[0] - previous[0], joint[1] - previous[1]];
  const [dx, dy] = [point[0] - joint[0], point[1] - joint[1]];
  const parentLength = Math.hypot(x, y), length = Math.hypot(dx, dy);
  return parentLength > 1 && length >= parentLength * minRatio && length <= parentLength * maxRatio &&
    dx * x + dy * y > -0.25 * parentLength * length;
}

function detectedToeEnd(knee, ankle, toes, height, bottomClipped) {
  if (!knee || !ankle) return null;
  const shin = distance(knee, ankle);
  if (bottomClipped && height - ankle[1] < shin * 0.12) return null;
  const suitable = toes.filter(toe => extendsLimb(knee, ankle, toe, 0.07, 0.65) &&
    (!bottomClipped || height - toe[1] > shin * 0.025));
  return suitable.length ? [0, 1].map(axis => suitable.reduce((sum, toe) => sum + toe[axis] / suitable.length, 0)) : null;
}

function detectedHandEnd(elbow, wrist, palms, imageSize) {
  if (!elbow || !wrist) return null;
  const arm = wrist.map((value, axis) => value - elbow[axis]);
  const armLength = Math.hypot(...arm);
  if (armLength <= 1) return null;
  const suitable = palms.filter(palm => extendsLimb(elbow, wrist, palm, 0.09, 0.75));
  if (suitable.length >= 2) {
    return [0, 1].map(axis => suitable.reduce((sum, palm) => sum + palm[axis] / suitable.length, 0));
  }
  // If finger bases cannot be separated, continue the observed forearm from the wrist.
  let ratio = 0.36;
  for (const [axis, direction] of arm.entries()) {
    if (direction > 0) ratio = Math.min(ratio, (imageSize[axis] - wrist[axis]) / direction);
    if (direction < 0) ratio = Math.min(ratio, -wrist[axis] / direction);
  }
  return ratio * armLength > 1 ? wrist.map((value, axis) => value + ratio * arm[axis]) : null;
}

function fitVisibleBones(canvas, image, anchors, hands, feet) {
  const { head, neck, waist, rightShoulder, leftShoulder } = anchors;
  const trunkHeight = waist[1] - neck[1];
  if (trunkHeight < 10 || neck[1] <= head[1] || rightShoulder[0] >= leftShoulder[0] ||
      Math.abs(leftShoulder[0] - rightShoulder[0]) < trunkHeight * 0.2) {
    throw new Error('骨格の基準になる関節を十分な確かさで検出できませんでした。');
  }
  const blend = (a, b, t) => a.map((value, axis) => lerp(value, b[axis], t));
  const bones = humanTemplate(canvas);
  const roles = new Map(bones.map(bone => [bone.roleId, bone.id]));
  const endpoints = new Map();
  const segment = (id, start, end) => {
    if (start && end && Math.hypot(start[0] - end[0], start[1] - end[1]) > 1) endpoints.set(id, [start, end]);
  };
  const [root, pelvis, spine, chest, neckBone, headBone] = bones;
  const crownBase = blend(head, neck, 0.72);
  const chestBase = blend(neck, waist, 0.37);
  const spineBase = blend(neck, waist, 0.8);
  const shoulderCenter = blend(neck, waist, 0.04);
  segment(root.id, [waist[0], waist[1] + Math.min(trunkHeight * 0.13, (image.height - waist[1]) * 0.5)], waist);
  segment(pelvis.id, waist, spineBase);
  segment(spine.id, spineBase, chestBase);
  segment(chest.id, chestBase, neck);
  segment(neckBone.id, neck, crownBase);
  segment(headBone.id, crownBase, head);
  for (const side of ['right', 'left']) {
    const shoulder = anchors[side + 'Shoulder'], elbow = anchors[side + 'Elbow'], wrist = anchors[side + 'Wrist'];
    const arm = part => roles.get(part + '.' + side);
    segment(arm('shoulder'), shoulderCenter, shoulder);
    if (endpoints.has(arm('shoulder'))) segment(arm('upperArm'), shoulder, elbow);
    if (endpoints.has(arm('upperArm'))) segment(arm('forearm'), elbow, wrist);
    if (endpoints.has(arm('forearm'))) segment(arm('hand'), wrist, hands[side]);
    const hip = anchors[side + 'Hip'], knee = anchors[side + 'Knee'], ankle = anchors[side + 'Ankle'];
    if (knee && knee[1] > hip[1] + trunkHeight * 0.2) segment(arm('thigh'), hip, knee);
    if (endpoints.has(arm('thigh')) && ankle && ankle[1] > knee[1] + trunkHeight * 0.2) {
      segment(arm('shin'), knee, ankle);
    }
    if (endpoints.has(arm('shin'))) segment(arm('toe'), ankle, feet[side]);
  }
  const included = new Set();
  for (const bone of bones) {
    if (endpoints.has(bone.id) && (bone.parentId === null || included.has(bone.parentId))) included.add(bone.id);
  }
  const state = {
    canvas,
    bones: bones.filter(bone => included.has(bone.id)),
    jointLinks: humanTemplateLinks(bones).map(group =>
      group.filter(key => included.has(key.split(':')[0]))).filter(group => group.length > 1),
  };
  if (!included.has(headBone.id)) throw new Error('頭と腰を結ぶ骨格を配置できませんでした。');
  const geometry = restGeometry(state);
  const targets = state.bones.flatMap(bone => endpoints.get(bone.id).map((point, i) =>
    [jointKey(bone.id, i === 0 ? 'start' : 'end'), point]));
  moveRestJoints(state, targets, { geometry });
  return { bones: state.bones, jointLinks: state.jointLinks, symmetryAxis: waist[0], partial: true };
}
