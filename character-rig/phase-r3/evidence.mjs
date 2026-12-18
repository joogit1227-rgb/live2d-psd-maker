import { classifyPart } from '../phase-r2/parts.mjs';
import { checkSourcePlacement } from '../phase-r2/placement.mjs';
import { placementKey } from '../phase-r2/state.mjs';
import { imageLocalPoint } from '../phase3a/mask.mjs';
import { jointKey } from '../phase4/rig.mjs';

const encoder = new TextEncoder();
const alphaThreshold = 32;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

export async function signature(value) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(canonical(value))));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export const along = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

export function sourceAlphaBounds(width, height, readStrip) {
  let left = width, top = height, right = 0, bottom = 0;
  for (let start = 0; start < height; start += 128) {
    const rows = Math.min(128, height - start), rgba = readStrip(start, rows);
    for (let row = 0; row < rows; row++) for (let x = 0; x < width; x++) {
      if (rgba[(row * width + x) * 4 + 3] < 8) continue;
      left = Math.min(left, x);
      top = Math.min(top, start + row);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, start + row + 1);
    }
  }
  if (!right || (left === 0 && top === 0 && right === width && bottom === height)) return undefined;
  left = Math.max(0, left - 1);
  top = Math.max(0, top - 1);
  return { x: left, y: top, width: Math.min(width, right + 1) - left, height: Math.min(height, bottom + 1) - top };
}

export function visibleAt(part, raster, mask) {
  return (point) => {
    const [x, y] = imageLocalPoint(part, ...point).map(Math.floor);
    const { imageWidth, imageHeight, width, height, data } = raster;
    if (x < 0 || y < 0 || x >= imageWidth || y >= imageHeight) return false;
    const offset = (Math.floor(y / imageHeight * height) * width + Math.floor(x / imageWidth * width)) * 4 + 3;
    const alpha = data[offset];
    return (mask ? alpha * mask[y * imageWidth + x] / 255 : alpha) >= alphaThreshold;
  };
}

export function sourcePoints(geometry, bone) {
  return ['start', 'end'].map(end => geometry.points.get(jointKey(bone.id, end)));
}

function supportedJoint(visible, start, joint, end) {
  if (![0.2, 0.45, 0.7, 0.9].every(t => visible(along(joint, start, t)) && visible(along(joint, end, t)))) return false;
  // Check the path crossing the joint at pixel spacing, including the joint itself.
  return [start, end].every(point => {
    const samples = Math.max(4, Math.ceil(Math.hypot(point[0] - joint[0], point[1] - joint[1]) * 0.22));
    return Array.from({ length: samples + 1 }, (_, i) => i).every(i => visible(along(joint, point, i / samples * 0.22)));
  });
}

export function deformationEvidence(project, part, geometry, chains, raster, originalRaster, mask) {
  const state = project.present;
  const asset = project.assets[part.assetId], original = project.assets[state.original?.assetId];
  const record = state.assembly?.parts[part.id];
  const tag = classifyPart(part, asset, original);
  const held = reason => ({ mode: 'held', tag, reason });
  if (part.locked || part.guideRigid || part.boneId || (record?.binding && record.binding !== part.boneId)) {
    return { mode: 'preserved', tag, reason: '今の追従設定を使用します。' };
  }
  if (tag.kind === 'fixed') return { mode: 'fixed', tag };
  if (tag.stale) return held('この素材を作った原画と現在の原画が異なります。');
  if (!geometry || !raster || raster.imageWidth !== asset.width || raster.imageHeight !== asset.height) {
    return held('現在の骨格と素材の画像を確認してください。');
  }
  const currentPlacement = record?.placement === placementKey(part);
  const placed = currentPlacement && (record.manualPlacement || (record.placedFor && record.placedFor === original?.sha256));
  if (!placed && asset.source?.kind !== 'psd' && !checkSourcePlacement(originalRaster, raster, part).supported) {
    return held('組み立てで素材の位置を確認してください。');
  }
  const visible = visibleAt(part, raster, mask);
  if (tag.kind === 'rigid' || tag.kind === 'swing') {
    // Rigid assignments from assembly are protected above. Avoid binding broad or ambiguous art by its label alone.
    return held('追従させる範囲を組み立てで確認してください。');
  }
  const chain = chains.find(item => !item.reason && item.a && item.b &&
    item.a.roleId === `${tag.roles[0]}.${tag.side}` && item.b.roleId === `${tag.roles[1]}.${tag.side}`);
  if (!chain) return held('曲げる場所を一つに絞れませんでした。');
  const [start, joint] = sourcePoints(geometry, chain.a);
  const [, end] = sourcePoints(geometry, chain.b);
  if (!supportedJoint(visible, start, joint, end)) return held('関節の両側に続く絵が見つかりませんでした。');
  const other = chains.find(item => item.a?.roleId === chain.a.roleId.replace(/\.(left|right)$/, (_, side) => side === 'left' ? '.right' : '.left'));
  if (other?.b) {
    const [oppositeStart, oppositeEnd] = sourcePoints(geometry, other.b);
    if ([0.25, 0.5, 0.75].every(t => visible(along(oppositeStart, oppositeEnd, t)))) {
      return held('左右の関節に素材が重なっています。');
    }
  }
  return { mode: 'mesh', tag, chain, points: [start, joint, end], visible };
}

export async function partInputSignature(project, part, value, geometry) {
  const asset = project.assets[part.assetId], original = project.assets[project.present.original?.assetId];
  const mask = project.masks?.[part.cutout?.maskId];
  const tiles = [...new Set([...Object.values(mask?.seed ?? {}), ...Object.values(mask?.overrides ?? {})])].sort();
  const { bones, jointLinks, poseLimits, ikPins, ikBends, groundGuide, trialPose, canvas } = project.present;
  // Assets and masks are validated on project import. Include the mask tile contents as the ID alone can be reused.
  return signature([1, part.id, part.name, placementKey(part), part.material, part.locked, part.guideRigid,
    part.boneId, asset.sha256, asset.width, asset.height, asset.source, original?.sha256,
    mask, tiles.map(id => [id, project.tiles[id]]), canvas, bones, jointLinks, poseLimits,
    ikPins, groundGuide, trialPose, geometry && value.chain?.key,
    value.chain && ikBends?.[value.chain.key]]);
}
