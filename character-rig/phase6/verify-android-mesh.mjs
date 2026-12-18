import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { readPngRgba } from '../../src/psd.mjs';
import { createScene } from '../phase1/desktop/scene.mjs';
import { readRuntime } from '../phase2a/stage-runtime.mjs';

const [runtimeFile, serial = 'emulator-5554', apkOverride, evidenceOverride, materialMode] = process.argv.slice(2);
const textured = materialMode === '--textured';
assert.match(serial, /^emulator-\d+$/);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const device = (...args) => execFileSync(adb, ['-s', serial, ...args], { timeout: 45000, maxBuffer: 24 * 1024 * 1024 });
const shell = (...args) => device('shell', '-n', '-T', ...args).toString('utf8').trim();
const app = 'local.live2d4psd.phase2a_rig_preview';
const apk = apkOverride ?? fileURLToPath(new URL('../../.still2rig-psd/phase2a-android/build/app/outputs/flutter-apk/app-debug.apk', import.meta.url));
const evidence = evidenceOverride ? pathToFileURL(resolve(evidenceOverride) + sep) : new URL('../../.still2rig-psd/phase6-qa/', import.meta.url);
await mkdir(evidence, { recursive: true });
const { character, images } = await readRuntime(runtimeFile);
const scene = createScene(character);

function triangleSampler(draw) {
  const { positions, uvs, indices } = draw.mesh;
  const triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3);
    const [ax, ay] = positions[a], [bx, by] = positions[b], [cx, cy] = positions[c];
    const dx = bx - ax, dy = by - ay, ex = cx - ax, ey = cy - ay;
    const det = dx * ey - dy * ex;
    if (Math.abs(det) > 1e-8) triangles.push({ a, b, c, ax, ay, dx, dy, ex, ey, det });
  }
  return (x, y) => {
    const coordinates = [];
    for (const { a, b, c, ax, ay, dx, dy, ex, ey, det } of triangles) {
      const u = ((x - ax) * ey - (y - ay) * ex) / det;
      const v = ((y - ay) * dx - (x - ax) * dy) / det;
      if (u < 0 || v < 0 || u + v >= 1) continue;
      coordinates.push([0, 1].map(i => uvs[a][i] * (1 - u - v) + uvs[b][i] * u + uvs[c][i] * v));
    }
    return coordinates;
  };
}

const textures = new Map();
for (const asset of character.assets) {
  const path = new URL('android-texture-' + asset.id + '.png', evidence);
  await writeFile(path, images.get(asset.path));
  textures.set(asset.id, readPngRgba(fileURLToPath(path)));
}

const expected = pose => {
  const layers = scene.evaluate({ pose }).draws.map(draw => {
    const image = textures.get(draw.assetId);
    const sample = draw.mesh ? triangleSampler(draw) : (x, y) => {
      const dx = x - draw.pose.x, dy = y - draw.pose.y;
      const c = Math.cos(draw.pose.angle), s = Math.sin(draw.pose.angle);
      return [[(dx * c + dy * s) / draw.scaleX / image.width, (dy * c - dx * s) / draw.scaleY / image.height]];
    };
    return { image, sample, opacity: draw.opacity };
  });
  return (x, y) => {
    let rgb = [244, 245, 248], painted = false;
    for (const { image, sample, opacity } of layers) for (const [u, v] of sample(x, y)) {
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const offset = (Math.floor(v * image.height) * image.width + Math.floor(u * image.width)) * 4;
      const alpha = image.data[offset + 3] / 255 * opacity;
      painted ||= alpha > 0;
      rgb = rgb.map((value, i) => value * (1 - alpha) + image.data[offset + i] * alpha);
    }
    return { rgb, painted };
  };
};

const dumpPath = '/data/local/tmp/phase6-layout-' + process.pid + '.xml';
const dump = () => {
  shell('uiautomator', 'dump', dumpPath);
  return shell('cat', dumpPath);
};
const bounds = (xml, label) => xml.match(new RegExp('<node\\b[^>]*content-desc="' + label + '"[^>]*>'))?.[0]
  ?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number);
const distance = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

async function verifyFrame(name, pose, [left, top, right, bottom]) {
  const path = new URL('android-' + name + '.png', evidence);
  await writeFile(path, device('exec-out', 'screencap', '-p'));
  const screen = readPngRgba(fileURLToPath(path));
  const sx = character.canvas.width / (right - left), sy = character.canvas.height / (bottom - top);
  const predict = expected(pose);
  let pixels = 0, painted = 0, mismatches = 0, paintedMismatches = 0, maxDelta = 0;
  for (let y = top + 15; y < bottom - 15; y += 4) for (let x = left + 15; x < right - 15; x += 4) {
    const wx = (x - left + 0.5) * sx, wy = (y - top + 0.5) * sy;
    const want = predict(wx, wy);
    const edges = [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([dx, dy]) => {
      const nearby = predict(wx + dx * sx * 1.5, wy + dy * sy * 1.5);
      if (!textured) return distance(want.rgb, nearby.rgb) > 0;
      // Allow low gradients in textured art, while avoiding steep changes at fractional Android layout bounds.
      return want.painted !== nearby.painted || distance(want.rgb, nearby.rgb) > 2;
    });
    if (edges) continue;
    const offset = (y * screen.width + x) * 4;
    const delta = distance(want.rgb, screen.data.subarray(offset, offset + 3));
    pixels++;
    painted += Number(want.painted);
    mismatches += Number(delta > 3);
    paintedMismatches += Number(want.painted && delta > 3);
    maxDelta = Math.max(maxDelta, delta);
  }
  const ratio = (pixels - mismatches) / pixels;
  return { name, pixels, painted, mismatches, paintedMismatches, ratio, maxDelta };
}

assert.equal(shell('getprop', 'sys.boot_completed'), '1');
assert.match(device('install', '-r', apk).toString(), /Success/);
shell('am', 'force-stop', app);
assert.match(shell('am', 'start', '-W', '-n', app + '/.MainActivity'), /Status: (ok|timeout)/);
try {
  let box, xml, trial;
  for (let attempt = 0; attempt < 7 && !(box && trial); attempt++) {
    xml = dump();
    box = bounds(xml, '読み込んだパーツの配置');
    trial = bounds(xml, '試験ポーズ');
    if (!(box && trial)) await setTimeout(350);
  }
  assert.ok(box && trial, 'Canvas and trial-pose button were not found');
  const rest = await verifyFrame('rest', [], box);
  shell('input', 'tap', String(Math.round((trial[0] + trial[2]) / 2)), String(Math.round((trial[1] + trial[3]) / 2)));
  await setTimeout(400);
  const posed = await verifyFrame('trial', character.trialPose, box);
  const result = { serial, avd: device('emu', 'avd', 'name').toString().split(/\r?\n/)[0].trim(), rest, posed };
  await writeFile(new URL('android-results.json', evidence), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  for (const frame of [rest, posed]) {
    assert.ok(frame.pixels > 500 && frame.painted > 100 && frame.ratio > 0.995 &&
      (!textured || (frame.painted - frame.paintedMismatches) / frame.painted > 0.995),
      JSON.stringify(frame));
  }
} finally {
  shell('rm', '-f', dumpPath);
}
