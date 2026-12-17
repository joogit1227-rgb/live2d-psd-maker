import { editProject, makePart, newProject, readImage } from '../../phase2a/project.mjs';
import { humanTemplate, mapPoint, restGeometry } from '../../phase4/rig.mjs';
import { humanTemplateLinks } from '../../phase4/fitHumanTemplate.mjs';
import { presetPose } from '../../phase5/posePresets.mjs';
import { identifyPoseRig, snapshotPose } from '../../phase5/savedPoses.mjs';
import { generateMesh, gradientWeights } from '../../phase6/mesh.mjs';

// The practice character is drawn from the stock skeleton, using synthetic shapes.
export async function createPracticeProject() {
  const canvas = { width: 440, height: 540 };
  const bones = humanTemplate(canvas);
  const jointLinks = humanTemplateLinks(bones);
  const { world } = restGeometry({ bones, jointLinks });
  const byRole = new Map(bones.map(bone => [bone.roleId, bone]));
  const assets = [], parts = [], meshRecords = {};
  const source = new OffscreenCanvas(canvas.width, canvas.height), composite = source.getContext('2d');

  const point = (bone, fraction = 0) => mapPoint(world.get(bone.id), bone.length * fraction, 0);
  async function add(name, bone, [left, top, width, height], draw, bend) {
    const image = new OffscreenCanvas(width, height), context = image.getContext('2d');
    context.translate(-left, -top);
    draw(context);
    composite.drawImage(image, left, top);
    const asset = await readImage(new File([await image.convertToBlob({ type: 'image/png' })], name + '.png'));
    const [x, y] = point(bone);
    const part = { ...makePart(asset, canvas), x, y, pivotX: x - left, pivotY: y - top, boneId: bone.id };
    if (bend) {
      const grid = generateMesh(part, asset, 4, 10, bone.id);
      const first = point(bone, 0.5), second = point(bend, 0.5);
      const vertices = grid.vertices.map(vertex => ({ ...vertex, weights: gradientWeights(
        first, second, bone.id, bend.id, [left + vertex.x, top + vertex.y],
      ) }));
      part.meshId = grid.id;
      meshRecords[grid.id] = { ...grid, vertices };
    }
    assets.push(asset);
    parts.push(part);
  }

  function capsule(context, points, width, color) {
    context.lineWidth = width;
    context.strokeStyle = color;
    context.lineCap = context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(...points[0]);
    for (const vertex of points.slice(1)) context.lineTo(...vertex);
    context.stroke();
  }
  function bounds(points, radius) {
    const corners = [0, 1].map(axis => points.map(p => p[axis]));
    const [left, top] = corners.map(values => Math.floor(Math.min(...values) - radius));
    const [right, bottom] = corners.map(values => Math.ceil(Math.max(...values) + radius));
    return [left, top, right - left, bottom - top];
  }
  function rect(context, x, y, width, height, radius, color) {
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(x, y, width, height, radius);
    context.fill();
  }

  for (const [side, name, outline, fill] of [
    ['right', '右', '#9b5425', '#efaa57'], ['left', '左', '#1c6884', '#70cbd7'],
  ]) {
    for (const [roles, limb, extremity, width] of [
      [['upperArm', 'forearm', 'hand'], '腕', '手', 31],
      [['thigh', 'shin', 'toe'], '脚', '靴', 43],
    ]) {
      const [upper, lower, tip] = roles.map(role => byRole.get(role + '.' + side));
      const points = [upper, lower, tip].map(bone => point(bone));
      await add(name + limb, upper, bounds(points, width / 2 + 2), context => {
        capsule(context, points, width, outline);
        capsule(context, points, width - 8, fill);
        capsule(context, points.slice(0, 2), width - 17, outline);
      }, lower);
      const tipPoints = [point(tip), point(tip, 1)];
      await add(name + extremity, tip, bounds(tipPoints, 17), context => capsule(context, tipPoints, 26, outline));
    }
  }
  await add('腰のパーツ', byRole.get('pelvis'), [175, 225, 90, 49],
    context => rect(context, 179, 229, 82, 40, 14, '#314962'));
  await add('胴体', bones.find(bone => bone.name === '胸'), [169, 112, 102, 133], context => {
    rect(context, 175, 120, 90, 114, 22, '#263e59');
    rect(context, 188, 135, 64, 77, 14, '#b8d2dc');
    rect(context, 202, 158, 36, 20, 9, '#405b73');
    rect(context, 209, 164, 22, 7, 4, '#efac56');
  });
  await add('頭', byRole.get('head'), [174, 25, 93, 88], context => {
    rect(context, 179, 31, 82, 76, 23, '#233c57');
    rect(context, 188, 40, 64, 51, 15, '#d7e9ed');
    rect(context, 199, 56, 42, 18, 6, '#253d59');
    rect(context, 205, 62, 8, 6, 3, '#6dcbd7');
    rect(context, 227, 62, 8, 6, 3, '#6dcbd7');
  });
  const original = await readImage(new File([await source.convertToBlob({ type: 'image/png' })], '練習用の原画.png'));
  const state = { canvas, bones, parts, jointLinks, trialPose: [],
    original: { assetId: original.id, visible: false, opacity: 0.5, layer: 'back' } };
  const key = await identifyPoseRig(state);
  const saved = [
    ['基本姿勢', {}],
    ['左肘を曲げる', { trialPose: [{ boneId: byRole.get('forearm.left').id, rotationDeg: -58 }] }],
    ['膝を曲げる', presetPose(state, 'squat')],
  ].map(([name, pose], i) => ['practice-pose-' + i, snapshotPose({ ...state, ...pose }, key, name)]);
  const sample = editProject(newProject(), next => Object.assign(next, state, { savedPoses: saved.map(([id]) => id) }),
    [...assets, original], {}, Object.fromEntries(saved), meshRecords);
  return { ...sample, past: [] };
}
