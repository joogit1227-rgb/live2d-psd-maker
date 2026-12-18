import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';

function sampleColor(data, width, x, y) {
  const i = (y * width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

export function rasterBounds(raster) {
  if (!raster) return null;
  let left = raster.width, top = raster.height, right = 0, bottom = 0;
  for (let y = 0; y < raster.height; y++) for (let x = 0; x < raster.width; x++) {
    if (raster.data[(y * raster.width + x) * 4 + 3] < 32) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  return left < right && top < bottom ? { left, top, right, bottom } : null;
}

export function placedBounds(part, asset, raster) {
  const extent = rasterBounds(raster);
  if (!extent && raster) return null;
  const shape = extent ?? { left: 0, top: 0, right: asset.width, bottom: asset.height };
  const sx = raster ? asset.width / raster.width : 1, sy = raster ? asset.height / raster.height : 1;
  const frame = imageTransform(part);
  const points = [shape.left, shape.right].flatMap(x => [shape.top, shape.bottom].map(y => imagePoint(frame, x * sx, y * sy)));
  return { left: Math.min(...points.map(p => p[0])), top: Math.min(...points.map(p => p[1])),
    right: Math.max(...points.map(p => p[0])), bottom: Math.max(...points.map(p => p[1])) };
}

function colorSamples(raster) {
  const bounds = rasterBounds(raster);
  if (!bounds) return [];
  const gap = Math.max(1, Math.floor(Math.sqrt((bounds.right - bounds.left) * (bounds.bottom - bounds.top) / 110)));
  const points = [];
  for (let y = bounds.top; y < bounds.bottom; y += gap) for (let x = bounds.left; x < bounds.right; x += gap) {
    const color = sampleColor(raster.data, raster.width, x, y);
    if (color[3] >= 192) points.push({ x: x + 0.5, y: y + 0.5, color });
  }
  const stride = Math.max(1, Math.ceil(points.length / 48));
  return points.filter((_, index) => index % stride === 0);
}

export function matchImagePlacement(original, source, part) {
  if (!original || !source) return null;
  const samples = colorSamples(source);
  const palette = new Set(samples.map(({ color }) => color.slice(0, 3).map(value => value >> 5).join(':')));
  if (samples.length < 9 || palette.size < 3) return null;
  const ux = original.width / original.imageWidth, uy = original.height / original.imageHeight;
  const sx = source.imageWidth / source.width, sy = source.imageHeight / source.height;
  const frame = imageTransform(part);
  const offsets = samples.map(({ x, y, color }) => {
    const point = imagePoint(frame, x * sx, y * sy);
    return [(point[0] - part.x) * ux, (point[1] - part.y) * uy, color];
  });
  function score(x, y, scale) {
    let sum = 0, coverage = 0;
    for (const [dx, dy, color] of offsets) {
      const xx = Math.floor(x + dx * scale), yy = Math.floor(y + dy * scale);
      if (xx < 0 || xx >= original.width || yy < 0 || yy >= original.height) continue;
      const index = (yy * original.width + xx) * 4;
      if (original.data[index + 3] < 128) continue;
      coverage++;
      const difference = Math.max(Math.abs(color[0] - original.data[index]), Math.abs(color[1] - original.data[index + 1]),
        Math.abs(color[2] - original.data[index + 2]));
      sum += Math.max(0, 1 - difference / 100);
    }
    return coverage >= offsets.length * 0.85 ? sum / offsets.length : 0;
  }
  const step = Math.max(2, Math.floor(Math.max(original.width, original.height) / 48));
  const seeds = [];
  for (const scale of [1, 0.75, 1.25]) {
    for (let y = 0.5; y < original.height; y += step) for (let x = 0.5; x < original.width; x += step) {
      seeds.push({ x, y, scale, score: score(x, y, scale) });
    }
  }
  seeds.sort((a, b) => b.score - a.score);
  if (seeds[0].score < 0.48) return null;
  const refined = new Map();
  const nominal = { x: part.x * ux, y: part.y * uy, scale: 1 };
  const use = [nominal, ...seeds.slice(0, 16)];
  for (const seed of use) {
    for (let dy = -step; dy <= step; dy++) for (let dx = -step; dx <= step; dx++) {
      const x = seed.x + dx, y = seed.y + dy, { scale } = seed;
      const key = x + '/' + y + '/' + scale;
      if (!refined.has(key)) refined.set(key, { x, y, scale, score: score(x, y, scale) });
    }
  }
  const ranked = [...refined.values(), ...seeds].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const alternative = ranked.find(item => Math.hypot(best.x - item.x, best.y - item.y) > Math.max(2, step * 1.25) ||
    Math.abs(best.scale - item.scale) > 0.1);
  if (best.score < 0.81 || (alternative && best.score - alternative.score < 0.08)) return null;
  return { x: best.x / ux, y: best.y / uy, transform: { ...part.transform,
    scaleX: part.transform.scaleX * best.scale, scaleY: part.transform.scaleY * best.scale } };
}

export function checkSourcePlacement(original, source, part) {
  if (!original || !source) return { checked: 0, supported: false };
  const ox = original.width / original.imageWidth, oy = original.height / original.imageHeight;
  const sx = source.imageWidth / source.width, sy = source.imageHeight / source.height;
  const frame = imageTransform(part);
  const samples = colorSamples(source);
  let hits = 0, direct = 0, inside = 0;
  for (const { x, y, color } of samples) {
    const [px, py] = imagePoint(frame, x * sx, y * sy);
    const xx = Math.floor(px * ox), yy = Math.floor(py * oy);
    if (xx < 0 || yy < 0 || xx >= original.width || yy >= original.height) continue;
    inside++;
    const close = (x, y, tolerance) => {
      if (x < 0 || y < 0 || x >= original.width || y >= original.height) return false;
      const index = (y * original.width + x) * 4;
      return original.data[index + 3] >= 128 && Math.max(
        Math.abs(original.data[index] - color[0]), Math.abs(original.data[index + 1] - color[1]),
        Math.abs(original.data[index + 2] - color[2])) <= tolerance;
    };
    if (close(xx, yy, 38)) direct++;
    if (close(xx, yy, 24) || close(xx - 1, yy, 24) || close(xx + 1, yy, 24) ||
        close(xx, yy - 1, 24) || close(xx, yy + 1, 24)) hits++;
  }
  return { checked: samples.length, supported: samples.length >= 9 && inside >= samples.length * 0.95 && direct >= samples.length * 0.48 && hits >= samples.length * 0.73 };
}
