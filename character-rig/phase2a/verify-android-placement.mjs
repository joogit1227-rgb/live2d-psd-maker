import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readPngRgba } from '../../src/psd.mjs';
import { readRuntime } from './stage-runtime.mjs';

const serial = process.argv[3] ?? 'emulator-5554';
assert.match(serial, /^emulator-\d+$/);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const device = (...args) => execFileSync(adb, ['-s', serial, ...args], { timeout: 45000, maxBuffer: 24 * 1024 * 1024 });
const shell = (...args) => device('shell', '-n', '-T', ...args).toString('utf8').trim();
const app = 'local.live2d4psd.phase2a_rig_preview';
const apk = fileURLToPath(new URL('../../.still2rig-psd/phase2a-android/build/app/outputs/flutter-apk/app-debug.apk', import.meta.url));
const disjoint = process.argv.includes('--disjoint');
const name = disjoint ? basename(process.argv[2], '.rigpreview').replace(/[^a-z0-9-]/gi, '-') : 'placement';
const evidence = new URL(disjoint ? '../../.still2rig-psd/phase3a-qa/' : '../../.still2rig-psd/phase2a-test/', import.meta.url);
const { character, images } = await readRuntime(process.argv[2]);
await mkdir(evidence, { recursive: true });
const textures = new Map();
for (const asset of character.assets) {
  const temp = new URL(asset.id + '.png', evidence);
  await writeFile(temp, images.get(asset.path));
  textures.set(asset.id, readPngRgba(fileURLToPath(temp)));
}

assert.equal(shell('getprop', 'sys.boot_completed'), '1');
assert.equal(shell('getprop', 'ro.build.version.sdk'), '35');
assert.match(device('install', '-r', apk).toString(), /Success/);
shell('am', 'force-stop', app);
assert.match(shell('am', 'start', '-W', '-n', app + '/.MainActivity'), /Status: ok/);
const uiDump = '/data/local/tmp/phase2a-layout-' + process.pid + '.xml';
let bounds;
try {
  for (let attempt = 0; attempt < 6 && !bounds; attempt++) {
    shell('uiautomator', 'dump', uiDump);
    const xml = shell('cat', uiDump);
    assert.match(xml, /パーツの配置確認/u);
    const canvas = xml.match(/<node\b[^>]*content-desc="読み込んだパーツの配置"[^>]*>/u)?.[0];
    bounds = canvas?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number);
    if (!bounds) await setTimeout(400);
  }
} finally {
  shell('rm', '-f', uiDump);
}
assert.ok(bounds, 'Flutter placement view failed to start');
const [left, top, right, bottom] = bounds;
const screenPath = new URL('android-' + name + '.png', evidence);
await writeFile(screenPath, device('exec-out', 'screencap', '-p'));
const screen = readPngRgba(fileURLToPath(screenPath));
const layers = character.parts.toSorted((a, b) => a.drawOrder - b.drawOrder);
let sampled = 0, inspected = 0, matches = 0, overlap = 0, overlapMatches = 0, alphaMatches = 0;

function expectedPixel(x, y) {
  let rgb = [244, 245, 248], painted = 0, alpha = false;
  for (const part of layers) {
    if (!part.visible || !part.opacity) continue;
    const texture = textures.get(part.assetId);
    const { rotationDeg = 0, scaleX = 1, scaleY = 1, flipX = false } = part.transform ?? {};
    const theta = rotationDeg * Math.PI / 180;
    const sine = Math.sin(theta), cosine = Math.cos(theta);
    const dx = x - part.x, dy = y - part.y;
    const u = Math.floor((cosine * dx + sine * dy) / (flipX ? -scaleX : scaleX) + part.pivotX);
    const v = Math.floor((-sine * dx + cosine * dy) / scaleY + part.pivotY);
    if (u < 0 || v < 0 || u >= texture.width || v >= texture.height) continue;
    const pixel = 4 * (v * texture.width + u);
    const blend = part.opacity * texture.data[pixel + 3] / 255;
    if (blend > 0) painted++;
    if (blend > 0 && blend < 1) alpha = true;
    rgb = rgb.map((value, channel) => value * (1 - blend) + texture.data[pixel + channel] * blend);
  }
  return { rgb, painted, alpha };
}

for (let row = top + 17; row < bottom - 16; row += 4) {
  for (let col = left + 17; col < right - 16; col += 4) {
    const x = (col + 0.5 - left) * character.canvas.width / (right - left);
    const y = (row + 0.5 - top) * character.canvas.height / (bottom - top);
    const { rgb, painted, alpha } = expectedPixel(x, y);
    if (!painted) continue;
    sampled++;
    const stable = [-0.6, 0, 0.6].every(dx => [-0.6, 0, 0.6].every(dy => {
      const adjacent = expectedPixel(x + dx, y + dy);
      return adjacent.painted === painted && adjacent.rgb.every((color, channel) =>
        Math.abs(rgb[channel] - color) <= 4);
    }));
    if (!stable) continue;
    inspected++;
    if (painted > 1) overlap++;
    const offset = 4 * (row * screen.width + col);
    if (!rgb.every((value, channel) => Math.abs(value - screen.data[offset + channel]) <= 4)) continue;
    matches++;
    if (painted > 1) overlapMatches++;
    if (alpha) alphaMatches++;
  }
}
// Screen semantics are integral pixels, so sampled locations close to a
// texture-pixel boundary may round into the neighboring texel.
assert.ok(inspected > 50 && matches / inspected > 0.97, JSON.stringify({ inspected, matches, overlap, overlapMatches, alphaMatches }));
assert.ok(alphaMatches > 10);
if (!disjoint) {
  assert.ok(overlapMatches > 4 && overlapMatches / overlap > 0.95, 'Layer overlap differs');
}
const result = { serial, bounds, sampled, inspected, matches, overlap, overlapMatches, alphaMatches };
await writeFile(new URL(disjoint ? 'android-' + name + '.json' : 'android-result.json', evidence), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
