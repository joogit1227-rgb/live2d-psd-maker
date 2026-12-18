import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';
import { meshWarnings, skinVertices } from '../phase6/mesh.mjs';

export function visibleTriangles(part, asset, raster, mesh, visible) {
  const frame = imageTransform(part), active = new Set();
  const stride = mesh.columns + 1;
  const xs = mesh.vertices.slice(0, stride).map(vertex => vertex.u);
  const ys = Array.from({ length: mesh.rows + 1 }, (_, row) => mesh.vertices[row * stride].v);
  for (let y = 0; y < raster.height; y++) for (let x = 0; x < raster.width; x++) {
    const u = (x + 0.5) / raster.width, v = (y + 0.5) / raster.height;
    if (!visible(imagePoint(frame, u * asset.width, v * asset.height))) continue;
    const column = xs.findIndex(edge => edge > u) - 1, row = ys.findIndex(edge => edge > v) - 1;
    if (column < 0 || row < 0) continue;
    const triangle = (u - xs[column]) / (xs[column + 1] - xs[column]) + (v - ys[row]) / (ys[row + 1] - ys[row]) > 1 ? 1 : 0;
    active.add(2 * (row * mesh.columns + column) + triangle);
  }
  return active;
}

function edgeRange(bind, posed, triangles, active) {
  let shortest = 1, longest = 1;
  for (const i of active) {
    const triangle = triangles[i];
    for (let j = 0; j < 3; j++) {
      const a = triangle[j] * 2, b = triangle[(j + 1) % 3] * 2;
      const distance = points => Math.hypot(points[a] - points[b], points[a + 1] - points[b + 1]);
      const ratio = distance(posed) / distance(bind);
      shortest = Math.min(shortest, ratio);
      longest = Math.max(longest, ratio);
    }
  }
  return [shortest, longest];
}

export function diagnoseMesh(option, samples, active) {
  const { skin, mesh } = option;
  const positions = new Float64Array(skin.points.length);
  return samples.map(({ world, ...sample }) => {
    if (!world) return sample;
    skinVertices(skin, world, positions);
    const { flipped, collapsed } = meshWarnings(skin, positions);
    const stretch = edgeRange(skin.points, positions, mesh.triangles, active);
    return { ...sample, flipped: flipped.filter(i => active.has(i)), collapsed: collapsed.filter(i => active.has(i)),
      invisibleWarnings: flipped.concat(collapsed).filter(i => !active.has(i)).length, stretch,
      unsafe: !positions.every(Number.isFinite) || stretch[0] < 0.25 || stretch[1] > 3 ||
        flipped.some(i => active.has(i)) || collapsed.some(i => active.has(i)) };
  });
}
