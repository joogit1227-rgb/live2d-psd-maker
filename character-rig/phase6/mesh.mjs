import { localPoint } from '../phase4/rig.mjs';

export const maxMeshVertices = 4096;
export const maxMeshTriangles = 8192;
export const maxSceneVertices = 32768;
export const maxMeshInfluences = 4;

function gridAxis(size, count, start, end) {
  const before = Number(start > 0), after = Number(end < size);
  const middle = count - before - after;
  if (middle < 1) throw new Error('絵のある範囲の分割が足りません。');
  return [...(before ? [0] : []), ...Array.from({ length: middle + 1 }, (_, i) => start + (end - start) * i / middle),
    ...(after ? [size] : [])];
}

export function meshGrid(width, height, columns, rows, focus) {
  if (![columns, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 63)) {
    throw new Error('横・縦の分割数は1〜63です。');
  }
  const { x = 0, y = 0, width: spanX = width, height: spanY = height } = focus ?? {};
  if (focus !== undefined && (!focus || ![x, y, spanX, spanY].every(Number.isInteger) ||
      x < 0 || y < 0 || spanX <= 0 || spanY <= 0 || x + spanX > width || y + spanY > height ||
      Object.keys(focus).length !== 4 || !['x', 'y', 'width', 'height'].every(key => Object.hasOwn(focus, key)))) {
    throw new Error('メッシュの範囲が元の画像からはみ出しています。');
  }
  const xs = focus && gridAxis(width, columns, x, x + spanX);
  const ys = focus && gridAxis(height, rows, y, y + spanY);
  const vertices = [], triangles = [];
  for (let row = 0; row <= rows; row++) {
    for (let column = 0; column <= columns; column++) {
      const u = column / columns, v = row / rows;
      const localX = xs ? xs[column] : u * width, localY = ys ? ys[row] : v * height;
      vertices.push({ x: localX, y: localY, u: focus ? localX / width : u, v: focus ? localY / height : v });
      if (row < rows && column < columns) {
        const a = row * (columns + 1) + column, b = a + columns + 1;
        triangles.push([a, a + 1, b], [a + 1, b + 1, b]);
      }
    }
  }
  return { vertices, triangles };
}

export function normalizedWeights(weights) {
  if (weights.some(({ value }) => !Number.isFinite(value) || value < 0)) throw new Error('影響度は0以上の数値です。');
  const positive = weights.filter(({ value }) => value > 0);
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  if (!Number.isFinite(total) || total === 0 || positive.length > maxMeshInfluences ||
      new Set(positive.map(item => item.boneId)).size !== positive.length) {
    throw new Error('異なるボーンを1〜4本選び、影響度を入力してください。');
  }
  return positive.map(({ boneId, value }) => ({ boneId, value: value / total })).filter(({ value }) => value > 0);
}

export function generateMesh(part, asset, columns, rows, boneId, focus) {
  if (!boneId) throw new Error('影響を与えるボーンを選んでください。');
  const { vertices, triangles } = meshGrid(asset.width, asset.height, columns, rows, focus);
  return { id: 'mesh-' + crypto.randomUUID(), partId: part.id, assetId: asset.id, columns, rows, ...(focus && { focus }),
    vertices: vertices.map(vertex => ({ ...vertex, weights: [{ boneId, value: 1 }] })), triangles };
}

export function meshBoneIds(mesh) {
  return new Set(mesh.vertices.flatMap(vertex => vertex.weights.map(weight => weight.boneId)));
}

export function gradientWeights(start, end, first, second, point) {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  const span = dx * dx + dy * dy;
  if (!(span > 1e-12) || !Number.isFinite(span) || first === second) {
    throw new Error('位置が異なる2本のボーンを選んでください。');
  }
  const mix = Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / span));
  return normalizedWeights([{ boneId: first, value: 1 - mix }, { boneId: second, value: mix }]);
}

export function triangleArea(points, a, b, c) {
  return (points[b] - points[a]) * (points[c + 1] - points[a + 1]) -
    (points[b + 1] - points[a + 1]) * (points[c] - points[a]);
}

export function prepareSkin(mesh, restPoint, rest) {
  const points = new Float64Array(mesh.vertices.length * 2);
  const influences = mesh.vertices.map((vertex, index) => {
    const point = restPoint(vertex);
    if (!point.every(Number.isFinite)) throw new Error('メッシュ頂点の位置が範囲を超えています。');
    points.set(point, 2 * index);
    return vertex.weights.filter(weight => weight.value > 0).map(({ boneId, value }) => {
      const [x, y] = localPoint(rest.get(boneId), ...point);
      return { boneId, value, x, y };
    });
  });
  const indices = new Uint32Array(mesh.triangles.flat());
  const areas = Float64Array.from(mesh.triangles, ([a, b, c]) => triangleArea(points, a * 2, b * 2, c * 2));
  return { influences, points, indices, areas, positions: new Float32Array(points.length),
    uvs: new Float32Array(mesh.vertices.flatMap(({ u, v }) => [u, v])) };
}

export function skinVertices(skin, world, output = skin.positions) {
  if (world === undefined) { output.set(skin.points); return output; }
  const transforms = new Map();
  for (let i = 0; i < skin.influences.length; i++) {
    let x = 0, y = 0;
    for (const influence of skin.influences[i]) {
      const { boneId, value } = influence;
      let transform = transforms.get(boneId);
      if (!transform) {
        const pose = world.get(boneId);
        transform = { x: pose.x, y: pose.y, c: Math.cos(pose.angle), s: Math.sin(pose.angle) };
        transforms.set(boneId, transform);
      }
      x += value * (transform.x + transform.c * influence.x - transform.s * influence.y);
      y += value * (transform.y + transform.s * influence.x + transform.c * influence.y);
    }
    output[i * 2] = x;
    output[i * 2 + 1] = y;
  }
  return output;
}

export function meshWarnings(skin, positions = skin.positions) {
  const flipped = [], collapsed = [];
  for (let i = 0; i < skin.areas.length; i++) {
    const j = i * 3, { indices } = skin;
    const area = triangleArea(positions, indices[j] * 2, indices[j + 1] * 2, indices[j + 2] * 2);
    const rest = skin.areas[i];
    if (!Number.isFinite(area) || Math.abs(area) <= Math.max(1e-8, Math.abs(rest) * 1e-5)) collapsed.push(i);
    else if (Math.sign(area) !== Math.sign(rest)) flipped.push(i);
  }
  return { flipped, collapsed };
}
