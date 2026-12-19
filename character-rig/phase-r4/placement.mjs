import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';
import { checkSourcePlacement } from '../phase-r2/placement.mjs';
import { along, sourcePoints, visibleAt } from '../phase-r3/evidence.mjs';

const sided = new Set(['shoulder', 'upperArm', 'forearm', 'hand', 'thigh', 'shin', 'toe']);
const oppositeRole = role => role.replace(/\.(left|right)$/, (_, side) => side === 'left' ? '.right' : '.left');

export function partRoles(tag) {
  return tag.roles.map(role => sided.has(role) ? `${role}.${tag.side}` : role);
}

function pixel(raster, x, y) {
  if (x < 0 || x >= raster.width || y < 0 || y >= raster.height) return { alpha: 0, tone: 0 };
  const i = (y * raster.width + x) * 4;
  const [r, g, b, alpha] = raster.data.subarray(i, i + 4);
  return { alpha, tone: (r + 2 * g + b) / 4 };
}

function contour(raster, x, y, center) {
  const around = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([dx, dy]) => pixel(raster, x + dx, y + dy));
  return around.some(value => value.alpha < 48 || Math.abs(value.tone - center.tone) >= 32);
}

export function shapeSamples(source) {
  const result = [];
  for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
    const center = pixel(source, x, y);
    if (center.alpha >= 160 && contour(source, x, y, center)) result.push([x, y]);
  }
  const stride = Math.max(1, Math.ceil(result.length / 240));
  return result.filter((_, index) => index % stride === 0);
}

export function placementEvidence(original, source, part, tag, rig, samples, mask, occluded = () => false) {
  const visible = visibleAt(part, source, mask);
  const frame = imageTransform(part);
  const expected = partRoles(tag).map(role => rig?.roles.get(role)).filter(Boolean);
  const boneCoverage = bone => {
    if (!bone) return 0;
    const [a, b] = sourcePoints(rig.geometry, bone);
    return [0.25, 0.5, 0.75].filter(t => visible(along(a, b, t))).length / 3;
  };
  const joint = expected.length ? Math.min(...expected.map(boneCoverage)) : 0;
  const opposite = expected.length ? Math.max(...expected.map(bone => {
    const other = oppositeRole(bone.roleId);
    return other === bone.roleId ? 0 : boneCoverage(rig.roles.get(other));
  })) : 0;
  let hits = 0, known = 0;
  if (original) for (const [x, y] of samples) {
    const point = imagePoint(frame, (x + 0.5) * source.imageWidth / source.width, (y + 0.5) * source.imageHeight / source.height);
    if (!visible(point) || occluded(point)) continue;
    const xx = Math.floor(point[0] * original.width / original.imageWidth);
    const yy = Math.floor(point[1] * original.height / original.imageHeight);
    const p = pixel(original, xx, yy);
    if (p.alpha < 48) { known++; continue; }
    known++;
    if ([[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) =>
      contour(original, xx + dx, yy + dy, pixel(original, xx + dx, yy + dy)))) hits++;
  }
  const outline = known ? hits / known : 0;
  return { joint, opposite, outline, known, score: outline * 0.7 + joint * 0.3,
    supported: checkSourcePlacement(original, source, part).supported };
}

export function placementTrials(part, original, matched) {
  if (!original) return [];
  const dx = original.imageWidth / original.width * 2, dy = original.imageHeight / original.height * 2;
  return [matched, { x: part.x - dx }, { x: part.x + dx }, { y: part.y - dy }, { y: part.y + dy },
    ...[-3, 3].map(delta => ({ transform: { ...part.transform, rotationDeg: part.transform.rotationDeg + delta } })),
    { transform: { ...part.transform, scaleX: part.transform.scaleX * 1.04, scaleY: part.transform.scaleY * 1.04 } }].filter(Boolean);
}
