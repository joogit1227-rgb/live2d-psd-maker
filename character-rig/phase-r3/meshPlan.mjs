import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';
import { generateMesh, gradientWeights, prepareSkin, skinVertices } from '../phase6/mesh.mjs';
import { along, sourcePoints } from './evidence.mjs';
import { distalBone } from '../phase5/posePins.mjs';

export const automaticVertexBudget = 512;
const sizes = [[4, 4], [4, 6], [6, 4], [6, 6], [4, 8], [8, 4], [6, 8], [8, 6], [8, 8]]
  .sort(([a, b], [c, d]) => (a + 1) * (b + 1) - (c + 1) * (d + 1));

function bendBand(start, joint, end, fraction) {
  const left = Math.hypot(start[0] - joint[0], start[1] - joint[1]);
  const right = Math.hypot(end[0] - joint[0], end[1] - joint[1]);
  const radius = Math.min(left, right) * fraction / 2;
  return [along(joint, start, radius / left), along(joint, end, radius / right)];
}

function crossesBand(frame, asset, focus, [a, b], columns, rows) {
  const [x, y] = imagePoint(frame, 0, 0);
  const width = focus ? focus.width / (columns - Number(focus.x > 0) - Number(focus.x + focus.width < asset.width)) : asset.width / columns;
  const height = focus ? focus.height / (rows - Number(focus.y > 0) - Number(focus.y + focus.height < asset.height)) : asset.height / rows;
  const [colX, colY] = imagePoint(frame, width, 0);
  const [rowX, rowY] = imagePoint(frame, 0, height);
  const dx = b[0] - a[0], dy = b[1] - a[1], squared = dx * dx + dy * dy;
  const column = Math.abs((colX - x) * dx + (colY - y) * dy);
  const row = Math.abs((rowX - x) * dx + (rowY - y) * dy);
  return Math.max(column, row) <= squared * 0.75;
}

export function* meshOptions(part, asset, evidence, geometry, remaining, focus, fractions = [0.3, 0.4, 0.55, 0.7]) {
  const frame = imageTransform(part);
  const [start, joint, end] = evidence.points;
  const { a, b } = evidence.chain;
  const distal = distalBone(evidence.chain, geometry);
  const tip = distal && sourcePoints(geometry, distal)[1];
  const distalIncluded = tip && [0.25, 0.5, 0.75].every(t => evidence.visible(along(end, tip, t)));
  const distalBand = distalIncluded ? bendBand(joint, end, tip, 0.4) : null;
  // Read each allowed density from smallest to largest. Try broader transitions only when the narrow transition is insufficient.
  for (const [columns, rows] of sizes) {
    if ((columns + 1) * (rows + 1) > remaining) break;
    for (const fraction of fractions) {
      const band = bendBand(start, joint, end, fraction);
      if (!crossesBand(frame, asset, focus, band, columns, rows)) continue;
      const mesh = generateMesh(part, asset, columns, rows, a.id, focus);
      for (const vertex of mesh.vertices) {
        const point = imagePoint(frame, vertex.x, vertex.y);
        const weights = gradientWeights(...band, a.id, b.id, point);
        vertex.weights = distalBand && weights.length === 1 && weights[0].boneId === b.id
          ? gradientWeights(...distalBand, b.id, distal.id, point) : weights;
      }
      const restPoint = vertex => imagePoint(frame, vertex.x, vertex.y);
      const skin = prepareSkin(mesh, restPoint, geometry.world);
      const rest = skinVertices(skin, geometry.world, new Float64Array(skin.points.length));
      if (rest.some((point, i) => Math.abs(point - skin.points[i]) > 1e-6)) continue;
      yield { mesh, skin, fraction, distal: distalIncluded ? distal.id : undefined };
    }
  }
}
