import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';
import { evaluateExactPose } from '../phase5/savedPoses.mjs';
import { poseWorld } from '../phase5/posePins.mjs';
import { prepareSkin, skinVertices } from '../phase6/mesh.mjs';
import { diagnoseMesh, visibleTriangles } from '../phase-r3/diagnostics.mjs';
import { along } from '../phase-r3/evidence.mjs';
import { probePoses, proposeIk } from '../phase-r3/poses.mjs';

export function motionSamples(project, geometry, chains, chain) {
  const direction = proposeIk(project, geometry, chain).direction;
  const samples = probePoses(project.present, geometry, chains, chain, direction, [15, 30, 45, 60, 75, 90]);
  for (const record of Object.values(project.savedPoseRecords ?? {})) {
    try {
      const result = evaluateExactPose(project.present, record);
      samples.push({ label: record.name, pose: result.trialPose, world: poseWorld(result, geometry.graph) });
    } catch {
      samples.push({ label: record.name, reason: '保存したポーズを現在の骨格で確認できません。', blocked: true });
    }
  }
  return samples;
}

function barycentric(point, a, b, c) {
  const dx = b[0] - a[0], dy = b[1] - a[1], ex = c[0] - a[0], ey = c[1] - a[1];
  const det = dx * ey - dy * ex;
  if (Math.abs(det) < 1e-8) return null;
  const x = point[0] - a[0], y = point[1] - a[1];
  const u = (x * ey - y * ex) / det, v = (dx * y - dy * x) / det;
  return u >= -1e-7 && v >= -1e-7 && u + v <= 1 + 1e-7 ? [1 - u - v, u, v] : null;
}

export function meshMapping(mesh, points) {
  const at = index => [points[index * 2], points[index * 2 + 1]];
  const faces = mesh.triangles.map(indices => {
    const posed = indices.map(at);
    const source = indices.map(index => [mesh.vertices[index].x, mesh.vertices[index].y]);
    return { posed, source };
  });
  function map(point, from, to) {
    const matches = [];
    for (const face of faces) {
      const weights = barycentric(point, ...face[from]);
      if (weights) matches.push(weights.reduce(([x, y], weight, i) =>
        [x + weight * face[to][i][0], y + weight * face[to][i][1]], [0, 0]));
    }
    if (!matches.length || matches.some(other => Math.hypot(other[0] - matches[0][0], other[1] - matches[0][1]) > 1e-5)) return null;
    return matches[0];
  }
  return { forward: point => map(point, 'source', 'posed'), inverse: point => map(point, 'posed', 'source') };
}

export function jointProbes(evidence, toImage) {
  const [start, joint, end] = evidence.points;
  const small = Math.min(Math.hypot(start[0] - joint[0], start[1] - joint[1]), Math.hypot(end[0] - joint[0], end[1] - joint[1]));
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (!length) return [];
  const normal = [-(end[1] - start[1]) / length, (end[0] - start[0]) / length];
  return [-0.16, -0.08, 0, 0.08, 0.16].flatMap(offset => {
    const shift = p => [p[0] + normal[0] * offset * small, p[1] + normal[1] * offset * small];
    const points = [shift(along(joint, start, 0.12)), shift(joint), shift(along(joint, end, 0.12))];
    return points.slice(1).flatMap((point, i) => {
      const prev = points[i];
      return [prev, point].every(evidence.visible) ? [{ rest: Math.hypot(point[0] - prev[0], point[1] - prev[1]),
        points: [toImage(prev), toImage(point)] }] : [];
    });
  });
}

export function evaluateMesh(part, asset, raster, mesh, geometry, samples, visible, probes) {
  const frame = imageTransform(part);
  const skin = prepareSkin(mesh, ({ x, y }) => imagePoint(frame, x, y), geometry.world);
  const active = visibleTriangles(part, asset, raster, mesh, visible);
  const diagnoses = diagnoseMesh({ mesh, skin }, samples, active);
  const points = new Float64Array(skin.points.length);
  return diagnoses.map((item, i) => {
    const world = samples[i].world;
    if (!world) return item;
    skinVertices(skin, world, points);
    const map = meshMapping(mesh, points);
    const ratios = probes.map(({ rest, points: pair }) => {
      const [a, b] = pair.map(map.forward);
      return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) / rest : NaN;
    });
    const restMoved = i === 0 && points.some((n, at) => Math.abs(n - skin.points[at]) > 1e-6);
    return { ...item, compression: ratios.length ? Math.min(1, ...ratios) : undefined,
      extension: ratios.length ? Math.max(1, ...ratios) : undefined,
      unsafe: item.unsafe || !active.size || ratios.some(value => !Number.isFinite(value)) || restMoved };
  });
}

export function improvement(before, after) {
  if (after.some(item => item.unsafe || item.blocked) || before.some(item => item.blocked)) return 0;
  const tested = before.map((item, i) => ({ old: item, next: after[i] }))
    .filter(({ old }) => old.compression !== undefined);
  if (!tested.some(({ old }) => old.requested >= 30 && old.actual >= 29.9)) return 0;
  if (tested.some(({ old, next }) => next.compression === undefined ||
    next.compression < old.compression - 0.01 || next.extension > Math.max(2, old.extension) + 0.01)) return 0;
  const worst = tested.reduce((value, item) => Math.min(value, item.old.compression), 1);
  return Math.min(...tested.map(item => item.next.compression)) - worst;
}
