import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPngRgba } from '../../../src/psd.mjs';

const root = fileURLToPath(new URL('../../../.still2rig-psd/phase1-final/', import.meta.url));
const background = [244, 245, 248];
const angles = [0, 15, 30, 45, 60, 75, 90];
const read = (directory, name) => readPngRgba(join(root, directory, name + '.png'));
const texture = Object.fromEntries(['torso', 'limb', 'eye-open', 'eye-closed', 'uv-pattern']
  .map(name => [name, read('assets/audit/assets', name)]));

// Solve the barycentric coordinates geometrically for each pixel center.
// This oracle uses the analytically derived triangle, not evaluator output.
function triangle(angle) {
  const theta = angle * Math.PI / 180;
  const b = [8 * Math.cos(theta), 8 * Math.sin(theta)];
  const c = [-4 * Math.sin(theta), 4 + 4 * Math.cos(theta)];
  return { b, c, det: b[0] * c[1] - b[1] * c[0] };
}

function reference(angle, meshTexture, opacity) {
  const { b, c, det } = triangle(angle);
  const size = 512;
  const rgb = new Uint8Array(size * size * 3);
  function sourceOver(pixel, image, x, y) {
    if (x < 0 || y < 0 || x >= 8 || y >= 8) return;
    const offset = (Math.floor(y) * 8 + Math.floor(x)) * 4;
    const alpha = opacity * image.data[offset + 3] / 255;
    for (let channel = 0; channel < 3; channel++) {
      rgb[pixel + channel] = Math.round(image.data[offset + channel] * alpha + rgb[pixel + channel] * (1 - alpha));
    }
  }
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const pixel = (row * size + col) * 3;
      rgb.set(background, pixel);
      const x = (col + 0.5) / 8, y = (row + 0.5) / 8;
      sourceOver(pixel, texture.torso, x - 28, y - 20);
      const dx = x - 44, dy = y - 24;
      const u = (dx * c[1] - dy * c[0]) / det;
      const v = (b[0] * dy - b[1] * dx) / det;
      if (u >= 0 && v >= 0 && u + v <= 1) sourceOver(pixel, texture[meshTexture], 8 * u, 8 * v);
      sourceOver(pixel, texture[angle >= 45 ? 'eye-closed' : 'eye-open'], x - 33, y - 20);
    }
  }
  return rgb;
}

function compare(desktop, android, expected) {
  assert.deepEqual([desktop.width, desktop.height, android.width, android.height], [512, 512, 512, 512]);
  const metrics = { pixels: 0, interior: 0, desktopMismatch: 0, flutterMismatch: 0,
    crossMismatch: 0, desktopInteriorMismatch: 0, flutterInteriorMismatch: 0,
    crossInteriorMismatch: 0, firstInteriorMismatch: [],
    maxInteriorDesktop: 0, maxInteriorFlutter: 0, maxInteriorCross: 0 };
  function delta(left, leftIndex, right, rightIndex) {
    return Math.max(Math.abs(left[leftIndex] - right[rightIndex]),
      Math.abs(left[leftIndex + 1] - right[rightIndex + 1]),
      Math.abs(left[leftIndex + 2] - right[rightIndex + 2]));
  }
  // Exclude the clipped preview's rounded outer corners. Flag the one-pixel
  // neighborhood around theoretically known geometry and texture boundaries.
  for (let y = 16; y < 496; y++) {
    for (let x = 16; x < 496; x++) {
      const index = y * 512 + x;
      const wantIndex = index * 3;
      const d = delta(desktop.data, index * 4, expected, wantIndex);
      const f = delta(android.data, index * 4, expected, wantIndex);
      const cross = delta(desktop.data, index * 4, android.data, index * 4);
      metrics.pixels++;
      if (d > 3) metrics.desktopMismatch++;
      if (f > 3) metrics.flutterMismatch++;
      if (cross > 3) metrics.crossMismatch++;
      let boundary = false;
      for (const offset of [-513, -512, -511, -1, 1, 511, 512, 513]) {
        if (delta(expected, wantIndex, expected, (index + offset) * 3) > 0) { boundary = true; break; }
      }
      if (boundary) continue;
      metrics.interior++;
      metrics.maxInteriorDesktop = Math.max(metrics.maxInteriorDesktop, d);
      metrics.maxInteriorFlutter = Math.max(metrics.maxInteriorFlutter, f);
      metrics.maxInteriorCross = Math.max(metrics.maxInteriorCross, cross);
      if (d > 3) metrics.desktopInteriorMismatch++;
      if (f > 3) metrics.flutterInteriorMismatch++;
      if (cross > 3) metrics.crossInteriorMismatch++;
      if ((d > 3 || f > 3 || cross > 3) && metrics.firstInteriorMismatch.length < 4) {
        metrics.firstInteriorMismatch.push({ x, y, expected: [...expected.subarray(wantIndex, wantIndex + 3)],
          desktop: [...desktop.data.subarray(index * 4, index * 4 + 3)],
          flutter: [...android.data.subarray(index * 4, index * 4 + 3)] });
      }
    }
  }
  return metrics;
}

const rows = [];
for (const fixture of ['shared', 'pattern', 'opacity']) {
  for (const angle of angles) {
    const name = fixture + '-' + angle;
    rows.push({ fixture, angle, ...compare(read('desktop', name), read('android', name),
      reference(angle, fixture === 'pattern' ? 'uv-pattern' : 'limb', fixture === 'opacity' ? 0.5 : 1)) });
  }
}
writeFileSync(join(root, 'raster-results.json'), JSON.stringify(rows, null, 2));
for (const row of rows) {
  console.log(row.fixture, row.angle, 'cross/interior', row.crossMismatch, row.crossInteriorMismatch,
    'desktop interior', row.desktopInteriorMismatch, 'Flutter interior', row.flutterInteriorMismatch,
    'max cross interior', row.maxInteriorCross);
}
assert.ok(rows.every(row => row.desktopInteriorMismatch === 0 && row.flutterInteriorMismatch === 0
  && row.crossInteriorMismatch === 0), 'A renderer differs from the oracle inside a stable color region.');
