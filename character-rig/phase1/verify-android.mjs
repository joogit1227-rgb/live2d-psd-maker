import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readPngRgba } from '../../src/psd.mjs';

const serial = process.argv[2] ?? 'emulator-5554';
assert.match(serial, /^emulator-\d+$/, 'Use an Android emulator for this check.');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
assert.ok(sdk, 'Set ANDROID_HOME before running this check.');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const app = 'local.live2d4psd.phase1_rig_preview';
const apk = fileURLToPath(new URL('../../.still2rig-psd/phase1-android/build/app/outputs/flutter-apk/app-debug.apk', import.meta.url));
const evidence = new URL('../../.still2rig-psd/phase1-android/evidence/', import.meta.url);
mkdirSync(evidence, { recursive: true });

function device(...args) {
  return execFileSync(adb, ['-s', serial, ...args], { timeout: 45000, maxBuffer: 24 * 1024 * 1024 });
}

function shell(...args) {
  return device('shell', '-n', '-T', ...args).toString('utf8').trim();
}

function nodes() {
  const path = '/data/local/tmp/phase1-preview-window-' + process.pid + '.xml';
  try {
    assert.match(shell('uiautomator', 'dump', path), /dumped to/);
    return shell('cat', path).match(/<node\b[^>]*>/g) ?? [];
  } finally {
    shell('rm', '-f', path);
  }
}

function findNode(items, label) {
  return items.find(node => [...node.matchAll(/(?:text|content-desc)="([^"]*)"/g)]
    .some(match => match[1].split('&#10;').includes(label)));
}

function bounds(node) {
  const match = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  assert.ok(match, 'Visible Android control was not found.');
  return match.slice(1).map(Number);
}

async function findScreen(label = '関節と表情のプレビュー') {
  for (let attempt = 0; attempt < 5; attempt++) {
    const items = nodes();
    if (findNode(items, label)) return items;
    await setTimeout(500);
  }
  assert.fail('Android preview did not report: ' + label);
}

function tap(rect, fraction = 0.5) {
  const [left, top, right, bottom] = rect;
  shell('input', 'tap', String(Math.round(left + (right - left) * fraction)), String(Math.round((top + bottom) / 2)));
}

function capture(name) {
  const path = new URL(name + '.png', evidence);
  writeFileSync(path, device('exec-out', 'screencap', '-p'));
  return readPngRgba(fileURLToPath(path));
}

function sample(image, area, x, y) {
  const [left, top, right, bottom] = area;
  const column = Math.floor(left + x * (right - left) / 64);
  const row = Math.floor(top + y * (bottom - top) / 64);
  const offset = (row * image.width + column) * 4;
  return [...image.data.subarray(offset, offset + 3)];
}

function near(actual, expected) {
  assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 3),
    'Android pixel ' + actual.join(',') + ', expected ' + expected.join(','));
}

assert.equal(shell('getprop', 'sys.boot_completed'), '1');
assert.equal(shell('getprop', 'ro.build.version.sdk'), '35');
assert.match(device('install', '-r', apk).toString(), /Success/);
shell('am', 'force-stop', app);
assert.match(shell('am', 'start', '-W', '-n', app + '/.MainActivity'), /Status: ok/);
let items = await findScreen();
const area = bounds(findNode(items, '関節と表情のプレビュー'));
const background = [244, 245, 248];
const eye = [29, 43, 62];
const limb = [233, 139, 84];
const initial = capture('0ms');
near(sample(initial, area, 36.5, 21.5), eye);
near(sample(initial, area, 34.5, 23.5), eye);
near(sample(initial, area, 28.5, 23.5), background);
near(sample(initial, area, 47.5, 26.5), limb);

tap(bounds(findNode(items, '500 ms')));
items = await findScreen('関節の角度 90°');
const moved = capture('500ms');
near(sample(moved, area, 36.5, 21.5), background);
near(sample(moved, area, 36.5, 23.5), eye);
near(sample(moved, area, 47.5, 26.5), background);
near(sample(moved, area, 42.5, 28.5), limb);
near(sample(moved, area, 39.5, 25.5), background);
const meshSwitch = bounds(findNode(items, 'メッシュで変形する'));
tap(meshSwitch);
await setTimeout(400);
near(sample(capture('90-rigid'), area, 39.5, 25.5), limb);
tap(meshSwitch);

tap(bounds(findNode(items, '目を閉じる')));
await setTimeout(400);
near(sample(capture('90-open'), area, 36.5, 21.5), eye);
items = await findScreen('関節の角度 90°');
const slider = items.find(node => node.includes('class="android.widget.SeekBar"'));
const [thumbLeft, thumbTop, thumbRight, thumbBottom] = bounds(slider);
const thumbY = Math.round((thumbTop + thumbBottom) / 2);
shell('input', 'swipe',
  String(Math.round((thumbLeft + thumbRight) / 2)), String(thumbY),
  String(Math.round((area[0] + area[2]) / 2)), String(thumbY), '450');
items = await findScreen();
assert.ok(items.some(node => /関節の角度 [1-8]\d°/.test(node)), 'The slider did not change the angle');
tap(bounds(findNode(items, '500 ms')));
await findScreen('関節の角度 90°');
shell('input', 'keyevent', 'KEYCODE_HOME');
assert.match(shell('am', 'start', '-W', '-n', app + '/.MainActivity'), /Status: ok/);
await findScreen('関節の角度 90°');
near(sample(capture('resumed'), area, 42.5, 28.5), limb);
console.log(serial + ': Android Canvas presets, slider, eye, weighted pixels and background/resume passed.');
