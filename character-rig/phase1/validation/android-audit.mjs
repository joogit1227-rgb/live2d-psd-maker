import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const adb = join(process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe');
const serial = 'emulator-5554';
const app = 'local.live2d4psd.phase1_technical_probe';
const evidence = fileURLToPath(new URL('../../../.still2rig-psd/phase1-final/', import.meta.url));
const apk = join(evidence, 'android-probe', 'build', 'app', 'outputs', 'flutter-apk', 'app-debug.apk');
const output = join(evidence, 'android');
mkdirSync(output, { recursive: true });

function device(...args) {
  return execFileSync(adb, ['-s', serial, ...args], { timeout: 25000, maxBuffer: 20 * 1024 * 1024 });
}
function shell(...args) {
  return device('shell', '-n', '-T', ...args).toString('utf8').trim();
}

assert.equal(shell('getprop', 'sys.boot_completed'), '1');
assert.equal(shell('getprop', 'ro.build.version.sdk'), '35');
assert.match(device('install', '-r', apk).toString(), /Success/);
shell('am', 'force-stop', app);
assert.match(shell('am', 'start', '-W', '-n', app + '/.MainActivity'), /Status: ok/);
const pid = shell('pidof', '-s', app);
assert.match(pid, /^\d+$/);
const ticksPerSecond = Number(shell('getconf', 'CLK_TCK'));
assert.ok(Number.isSafeInteger(ticksPerSecond) && ticksPerSecond > 0);
function cpuClock() {
  const line = shell('run-as', app, 'cat', '/proc/' + pid + '/stat');
  const fields = line.slice(line.lastIndexOf(')') + 2).split(/\s+/);
  const ticks = Number(fields[11]) + Number(fields[12]);
  assert.ok(Number.isFinite(ticks));
  return { ticks, timestamp: Date.now() };
}
const samples = [];
let phase;
let stageCount = 0;
let result;
let rasterPath;
const deadline = Date.now() + 150000;
let lastMemory = 0;
let previousCpu;
try {
  while (Date.now() < deadline && !result) {
    const logs = device('logcat', '-d', '--pid', pid, '-s', 'flutter:I').toString('utf8');
    const stages = [...logs.matchAll(/AUDIT_STAGE ([a-z-]+)/g)];
    const ready = logs.match(/AUDIT_RASTER_READY ([^\r\n]+)/);
    if (ready) rasterPath = ready[1].trim();
    const complete = logs.match(/AUDIT_RESULT (\{[^\r\n]+\})/);
    if (complete) result = JSON.parse(complete[1]);
    if (stages.length > stageCount) {
      stageCount = stages.length;
      phase = stages.at(-1)[1];
      lastMemory = 0;
      previousCpu = { phase, ...cpuClock() };
    }
    if (phase && Date.now() - lastMemory >= 4700) {
      lastMemory = Date.now();
      const memory = shell('dumpsys', 'meminfo', pid);
      const pssKiB = Number(memory.match(/TOTAL PSS:\s*(\d+)/)?.[1]);
      const rssKiB = Number(memory.match(/TOTAL RSS:\s*(\d+)/)?.[1]);
      const status = shell('run-as', app, 'cat', '/proc/' + pid + '/status');
      const hwmKiB = Number(status.match(/VmHWM:\s*(\d+)/)?.[1]);
      const cpu = cpuClock();
      const duration = cpu.timestamp - previousCpu.timestamp;
      const cpuPercent = duration >= 1000 && previousCpu.phase === phase
        ? 100000 * (cpu.ticks - previousCpu.ticks) / (ticksPerSecond * duration) : undefined;
      samples.push({ phase, timestamp: cpu.timestamp, pssKiB, rssKiB, hwmKiB, cpuPercent });
      if (duration >= 1000) previousCpu = { phase, ...cpu };
      console.log(phase, 'PSS KiB', pssKiB, 'peak RSS KiB', hwmKiB);
    }
    if (!result) await setTimeout(1200);
  }
  assert.ok(result, 'The Flutter audit did not finish on the emulator');
  const summary = { ...result, serial, sdk: 35, samples };
  writeFileSync(join(evidence, 'android-performance.json'), JSON.stringify(summary, null, 2));
  assert.match(rasterPath, /^\/data\/(?:user\/0|data)\/local\.live2d4psd\.phase1_technical_probe\/(?:code_)?cache\/phase1-audit$/);
  for (const fixture of ['shared', 'pattern', 'opacity']) {
    for (const angle of [0, 15, 30, 45, 60, 75, 90]) {
      const filename = fixture + '-' + angle + '.png';
      const png = device('exec-out', 'run-as', app, 'cat', rasterPath + '/' + filename);
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      writeFileSync(join(output, filename), png);
    }
  }
  console.log(JSON.stringify({ ...summary, samples: samples.length }, null, 2));
} finally {
  shell('am', 'force-stop', app);
}
