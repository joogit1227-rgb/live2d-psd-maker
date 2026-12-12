import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { readPngRgba } from '../../src/psd.mjs';
import { createScene } from '../phase1/desktop/scene.mjs';
import { readRuntime } from '../phase2a/stage-runtime.mjs';

const [runtimeFile, serial = 'emulator-5554', mode] = process.argv.slice(2);
assert.match(serial, /^emulator-\d+$/);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
const adb = join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const device = (...args) => execFileSync(adb, ['-s', serial, ...args], { timeout: 45000, maxBuffer: 24 * 1024 * 1024 });
const shell = (...args) => device('shell', '-n', '-T', ...args).toString('utf8').trim();
const app = 'local.live2d4psd.phase2a_rig_preview';
const apk = fileURLToPath(new URL('../../.still2rig-psd/phase2a-android/build/app/outputs/flutter-apk/app-debug.apk', import.meta.url));
const evidence = new URL('../../.still2rig-psd/phase4-qa/', import.meta.url);
const key = basename(runtimeFile, '.rigpreview').replace(/[^a-z0-9-]/gi, '-');
const { character, images } = await readRuntime(runtimeFile);
const screenshot = async name => {
  const path = new URL('android-' + key + '-' + name + '.png', evidence);
  await writeFile(path, device('exec-out', 'screencap', '-p'));
  return readPngRgba(fileURLToPath(path));
};

assert.equal(shell('getprop', 'sys.boot_completed'), '1');
assert.equal(shell('getprop', 'ro.build.version.sdk'), '35');
assert.match(device('install', '-r', apk).toString(), /Success/);
shell('am', 'force-stop', app);
const launch = shell('am', 'start', '-W', '-n', app + '/.MainActivity');
// The emulator can deliver the first frame after Activity Manager's deadline.
// Verify startup by the actual canvas or collected frame timings below.
assert.match(launch, /Status: (ok|timeout)/);
const pid = shell('pidof', app);
assert.match(pid, /^\d+$/);

async function benchmark() {
  const readPss = () => Number(shell('dumpsys', 'meminfo', pid).match(/TOTAL PSS:\s*(\d+)/)?.[1]);
  await setTimeout(2700);
  const activePssKiB = readPss();
  let marker;
  for (let attempt = 0; attempt < 18 && !marker; attempt++) {
    await setTimeout(1000);
    marker = device('logcat', '-d', '--pid=' + pid, '-s', 'flutter').toString('utf8')
      .match(/RIG_FK_BENCH (\{.+\})/)?.[1];
  }
  assert.ok(marker, 'No Android Flutter timing data');
  const values = JSON.parse(marker);
  assert.equal(values.bones, character.bones.length);
  assert.equal(values.parts, character.parts.length);
  const idle = await screenshot('idle');
  const idlePssKiB = readPss();
  await setTimeout(1500);
  assert.deepEqual((await screenshot('idle-after')).data, idle.data, 'Idle picture should remain stable');
  return { serial, ...values, activePssKiB, idlePssKiB };
}

async function verifyUi() {
  const dumpPath = '/data/local/tmp/phase4-layout-' + process.pid + '.xml';
  const dump = () => {
    shell('uiautomator', 'dump', dumpPath);
    return shell('cat', dumpPath);
  };
  const boundsOf = (xml, label) => xml.match(new RegExp('<node\\b[^>]*content-desc="' + label + '"[^>]*>'))?.[0]
    ?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number);
  const tap = ([left, top, right, bottom], horizontal = 0.5) =>
    shell('input', 'tap', String(Math.round(left + (right - left) * horizontal)), String(Math.round((top + bottom) / 2)));
  const textures = new Map();
  for (const asset of character.assets) {
    const path = new URL(asset.id + '.png', evidence);
    await writeFile(path, images.get(asset.path));
    textures.set(asset.id, readPngRgba(fileURLToPath(path)));
  }
  const scene = createScene(character);
  let xml, box;
  try {
    for (let attempt = 0; attempt < 6 && !box; attempt++) {
      xml = dump();
      box = boundsOf(xml, '読み込んだパーツの配置');
      if (!box) await setTimeout(400);
    }
    assert.ok(box, 'FK canvas not found');
    const [left, top, right, bottom] = box;
    const rows = screen => {
      const pixels = Buffer.from(screen.data.buffer, screen.data.byteOffset, screen.data.byteLength);
      return Buffer.concat(Array.from({ length: bottom - top }, (_, y) =>
        pixels.subarray(4 * ((top + y) * screen.width + left), 4 * ((top + y) * screen.width + right))));
    };
    const testPixels = (screen, pose) => {
      const draws = scene.evaluate({ pose }).draws;
      const expected = (x, y) => {
        let rgb = [244, 245, 248], painted = false;
        for (const draw of draws) {
          const texture = textures.get(draw.assetId);
          const { x: originX, y: originY, angle } = draw.pose;
          const dx = x - originX, dy = y - originY;
          const u = Math.floor((Math.cos(angle) * dx + Math.sin(angle) * dy) / draw.scaleX);
          const v = Math.floor((-Math.sin(angle) * dx + Math.cos(angle) * dy) / draw.scaleY);
          if (u < 0 || u >= texture.width || v < 0 || v >= texture.height) continue;
          const offset = 4 * (v * texture.width + u);
          const alpha = draw.opacity * texture.data[offset + 3] / 255;
          painted ||= alpha > 0;
          rgb = rgb.map((value, channel) => value * (1 - alpha) + texture.data[offset + channel] * alpha);
        }
        return { rgb, painted };
      };
      let compared = 0, matches = 0;
      for (let row = top + 20; row < bottom - 20; row += 5) {
        for (let col = left + 20; col < right - 20; col += 5) {
          const x = (col + 0.5 - left) * character.canvas.width / (right - left);
          const y = (row + 0.5 - top) * character.canvas.height / (bottom - top);
          const { rgb, painted } = expected(x, y);
          if (!painted || ![-1, 0, 1].every(dx => [-1, 0, 1].every(dy =>
            expected(x + dx, y + dy).rgb.every((color, i) => Math.abs(rgb[i] - color) <= 3)))) continue;
          compared++;
          const offset = 4 * (row * screen.width + col);
          if (rgb.every((color, i) => Math.abs(color - screen.data[offset + i]) <= 5)) matches++;
        }
      }
      assert.ok(compared > 20 && matches / compared > 0.97, JSON.stringify({ compared, matches }));
      return { compared, matches };
    };
    const initial = await screenshot('initial');
    tap(boundsOf(xml, '試験ポーズ'));
    xml = dump();
    const trial = await screenshot('trial');
    assert.ok(!rows(trial).equals(rows(initial)), 'The trial pose should differ from the rest pose');
    const slider = boundsOf(xml, '\\d+%');
    assert.ok(slider, 'FK rotation slider not found');
    tap(slider, 0.68);
    xml = dump();
    const rotated = await screenshot('rotated');
    assert.ok(!rows(rotated).equals(rows(trial)), 'The rotation slider should change the trial pose');
    tap(boundsOf(xml, '選択ボーンを戻す'));
    xml = dump();
    const resetBone = await screenshot('reset-bone');
    const selected = character.bones[0].id;
    const expectedReset = character.trialPose.filter(item => item.boneId !== selected);
    const reset = expectedReset.length === character.trialPose.length
      ? null : testPixels(resetBone, expectedReset);
    if (!reset) assert.ok(rows(resetBone).equals(rows(trial)), 'Reset should restore the trial pixels');
    tap(boundsOf(xml, '初期姿勢'));
    dump();
    assert.ok(rows(await screenshot('reset-all')).equals(rows(initial)), 'Rest pose should restore the initial pixels');
    return { serial, initial: testPixels(initial, []), trial: testPixels(trial, character.trialPose),
      ...(reset && { reset }), sliderAndResets: true };
  } finally {
    shell('rm', '-f', dumpPath);
  }
}

const result = mode === '--benchmark' ? await benchmark() : await verifyUi();
await writeFile(new URL('android-' + key + '.json', evidence), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
