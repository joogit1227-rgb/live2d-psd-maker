import { imageTransform } from '../phase1/desktop/scene.mjs';

export const tileSize = 64;
const tileArea = tileSize ** 2;
const unset = 256;
const key = (x, y) => x + ',' + y;
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const onSegment = (a, b, c) => Math.abs(cross(a, b, c)) < 1e-9 &&
  c.every((value, axis) => value >= Math.min(a[axis], b[axis]) && value <= Math.max(a[axis], b[axis]));

function intersects(a, b, c, d) {
  return (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
    onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
}

export function verifyPolygon(points, { width, height }) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 512) {
    throw new Error('頂点を3〜512個指定してください。');
  }
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
        p[0] < 0 || p[1] < 0 || p[0] > width || p[1] > height) {
      throw new Error('頂点は元画像の範囲内に置いてください。');
    }
  }
  let area = 0;
  for (const [i, a] of points.entries()) {
    const b = points[(i + 1) % points.length];
    if (a[0] === b[0] && a[1] === b[1]) throw new Error('同じ位置に頂点が重なっています。');
    const previous = points[(i + points.length - 1) % points.length];
    if (onSegment(previous, a, b) || onSegment(a, b, previous)) throw new Error('輪郭が折り返しています。');
    area += a[0] * b[1] - a[1] * b[0];
    for (let j = i + 2; j < points.length; j++) {
      if (i === 0 && j === points.length - 1) continue;
      if (intersects(a, b, points[j], points[(j + 1) % points.length])) throw new Error('輪郭が自己交差しています。');
    }
  }
  if (Math.abs(area) < 1e-9) throw new Error('輪郭に面積がありません。');
}

// Evaluate half-open scanlines at pixel centers, including only their left edge.
export function rasterPolygon(points, { width, height }) {
  const alpha = new Uint8Array(width * height);
  const edges = points.map((a, i) => [a, points[(i + 1) % points.length]])
    .filter(([a, b]) => a[1] !== b[1]);
  const top = Math.max(0, Math.ceil(Math.min(...points.map(p => p[1])) - 0.5));
  const bottom = Math.min(height, Math.ceil(Math.max(...points.map(p => p[1])) - 0.5));
  for (let y = top; y < bottom; y++) {
    const center = y + 0.5;
    const nodes = [];
    for (const [a, b] of edges) {
      if ((a[1] > center) === (b[1] > center)) continue;
      nodes.push(a[0] + (center - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    }
    nodes.sort((a, b) => a - b);
    for (let i = 0; i < nodes.length; i += 2) {
      const left = Math.max(0, Math.ceil(nodes[i] - 0.5));
      const right = Math.min(width, Math.ceil(nodes[i + 1] - 0.5));
      alpha.fill(255, y * width + left, y * width + right);
    }
  }
  return alpha;
}

// A tile stores runs of identical 8-bit coverage or 256 for an unedited pixel.
export function encodeTile(values) {
  let result = '';
  for (let i = 0; i < tileArea;) {
    const value = values[i];
    let end = i + 1;
    while (end < tileArea && values[end] === value) end++;
    result += String.fromCharCode((end - i - 1) >> 8, (end - i - 1) & 255, value >> 8, value & 255);
    i = end;
  }
  return btoa(result);
}

export function decodeTile(text, seed = false) {
  if (typeof text !== 'string' || !text.length || text.length > Math.ceil(tileArea * 4 / 3) * 4) {
    throw new Error('マスクタイルが不正です。');
  }
  const data = atob(text);
  const values = new Uint16Array(tileArea);
  let offset = 0;
  if (!data.length || data.length % 4 || data.length > tileArea * 4) throw new Error('マスクタイルが不正です。');
  for (let i = 0; i < data.length; i += 4) {
    const length = data.charCodeAt(i) * 256 + data.charCodeAt(i + 1) + 1;
    const value = data.charCodeAt(i + 2) * 256 + data.charCodeAt(i + 3);
    if (value > (seed ? 255 : unset) || offset + length > tileArea) throw new Error('マスクタイルの値が不正です。');
    values.fill(value, offset, offset + length);
    offset += length;
  }
  if (offset !== tileArea) throw new Error('マスクタイルの寸法が不正です。');
  return values;
}

function mapTiles(map, tiles, size, visit) {
  for (const [pos, id] of Object.entries(map)) {
    const [left, top] = pos.split(',').map(n => Number(n) * tileSize);
    const tile = decodeTile(tiles[id]);
    for (let y = 0; y < Math.min(tileSize, size.height - top); y++) {
      for (let x = 0; x < Math.min(tileSize, size.width - left); x++) {
        visit((top + y) * size.width + left + x, tile[y * tileSize + x]);
      }
    }
  }
}

export function renderMask(mask, tiles, size) {
  let values;
  const polygon = mask?.polygon ? rasterPolygon(mask.polygon, size) : null;
  if (mask?.seed) {
    values = new Uint8Array(size.width * size.height);
    mapTiles(mask.seed, tiles, size, (i, value) => { values[i] = value; });
  } else if (polygon && !mask.outside) {
    values = polygon;
  } else {
    values = new Uint8Array(size.width * size.height).fill(255);
  }
  if (polygon && values !== polygon) {
    for (let i = 0; i < values.length; i++) {
      if (Boolean(polygon[i]) === mask.outside) values[i] = 0;
    }
  }
  if (mask) mapTiles(mask.overrides, tiles, size, (i, value) => { if (value !== unset) values[i] = value; });
  return values;
}

export function tileChanges(values, size, { tiles = {}, previous = {}, region, seed = false, baseline } = {}) {
  const bounds = region ?? { x: 0, y: 0, width: size.width, height: size.height };
  const map = { ...previous };
  const additions = {};
  const existing = new Map(Object.entries(tiles).map(([id, data]) => [data, id]));
  const defaultValue = seed ? 0 : unset;
  for (let top = Math.floor(bounds.y / tileSize) * tileSize; top < bounds.y + bounds.height; top += tileSize) {
    for (let left = Math.floor(bounds.x / tileSize) * tileSize; left < bounds.x + bounds.width; left += tileSize) {
      const position = key(left / tileSize, top / tileSize);
      const tile = map[position] ? decodeTile(tiles[map[position]]) : new Uint16Array(tileArea).fill(defaultValue);
      let changed = false;
      const yEnd = Math.min(top + tileSize, bounds.y + bounds.height, size.height);
      const xEnd = Math.min(left + tileSize, bounds.x + bounds.width, size.width);
      for (let y = Math.max(top, bounds.y); y < yEnd; y++) {
        for (let x = Math.max(left, bounds.x); x < xEnd; x++) {
          const index = y * size.width + x;
          const value = values[index];
          if (value === unset || baseline?.[index] === value) continue;
          const at = (y - top) * tileSize + x - left;
          if (tile[at] !== value) { tile[at] = value; changed = true; }
        }
      }
      if (!changed) continue;
      const encoded = encodeTile(tile);
      let id = existing.get(encoded);
      if (!id) {
        id = 'tile-' + crypto.randomUUID();
        existing.set(encoded, id);
        additions[id] = encoded;
      }
      map[position] = id;
    }
  }
  return { map, additions };
}

export function maskBounds(values, { width, height }) {
  let left = width, top = height, right = 0, bottom = 0;
  for (let i = 0; i < values.length; i++) {
    if (!values[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    if (x < left) left = x;
    if (y < top) top = y;
    if (x >= right) right = x + 1;
    if (y >= bottom) bottom = y + 1;
  }
  return right ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

export function unite(a, b) {
  if (!a || !b) return a ?? b;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y };
}

export function imageLocalPoint(part, x, y) {
  const { pose, scaleX, scaleY } = imageTransform(part);
  const dx = x - pose.x, dy = y - pose.y;
  const c = Math.cos(pose.angle), s = Math.sin(pose.angle);
  return [(dx * c + dy * s) / scaleX, (-dx * s + dy * c) / scaleY];
}

export function strokeSegment(values, size, from, to, { radius, hardness, strength, erase }, edits) {
  const { width, height } = size;
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const lengthSq = dx * dx + dy * dy;
  const x = Math.max(0, Math.floor(Math.min(from[0], to[0]) - radius));
  const y = Math.max(0, Math.floor(Math.min(from[1], to[1]) - radius));
  const right = Math.min(width, Math.ceil(Math.max(from[0], to[0]) + radius));
  const bottom = Math.min(height, Math.ceil(Math.max(from[1], to[1]) + radius));
  let changed = false;
  for (let row = y; row < bottom; row++) {
    for (let col = x; col < right; col++) {
      const t = lengthSq ? Math.max(0, Math.min(1, ((col + 0.5 - from[0]) * dx + (row + 0.5 - from[1]) * dy) / lengthSq)) : 0;
      const distance = Math.hypot(col + 0.5 - from[0] - t * dx, row + 0.5 - from[1] - t * dy) / radius;
      if (distance > 1) continue;
      const factor = strength * (distance <= hardness ? 1 : (1 - distance) / (1 - hardness));
      const i = row * width + col;
      const value = Math.round(values[i] + ((erase ? 0 : 255) - values[i]) * factor);
      if (value === values[i]) continue;
      values[i] = value;
      if (edits) edits[i] = value;
      changed = true;
    }
  }
  return changed ? { x, y, width: right - x, height: bottom - y } : null;
}

export function adjustMask(values, { width, height }, kind, radius = 1) {
  if (kind === 'invert') return values.map(value => 255 - value);
  if (!Number.isInteger(radius) || radius < 1 || radius > 16) throw new Error('調整幅は1〜16 pxです。');
  // Separable square dilation/erosion and box blur, with zero coverage outside.
  function pass(input, horizontal) {
    const output = new Uint8Array(input.length);
    const length = horizontal ? width : height, stride = horizontal ? 1 : width;
    for (let i = 0; i < input.length; i++) {
      const along = horizontal ? i % width : Math.floor(i / width);
      let value = kind === 'shrink' ? 255 : 0;
      for (let d = -radius; d <= radius; d++) {
        const sample = along + d < 0 || along + d >= length ? 0 : input[i + d * stride];
        if (kind === 'grow') value = Math.max(value, sample);
        else if (kind === 'shrink') value = Math.min(value, sample);
        else value += sample;
      }
      output[i] = kind === 'blur' ? Math.round(value / (2 * radius + 1)) : value;
    }
    return output;
  }
  return pass(pass(values, true), false);
}

export function maskedAlpha(alpha, coverage) { return Math.round(alpha * coverage / 255); }

export function croppedPlacement(part, rect) {
  return { ...part, pivotX: part.pivotX - rect.x, pivotY: part.pivotY - rect.y };
}
