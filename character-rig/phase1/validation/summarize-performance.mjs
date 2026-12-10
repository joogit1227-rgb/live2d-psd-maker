import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../../../.still2rig-psd/phase1-final/', import.meta.url);
const desktop = JSON.parse(readFileSync(new URL('desktop-performance.json', root)));
const android = JSON.parse(readFileSync(new URL('android-performance.json', root)));
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;

function cpuBetween(before, after) {
  const start = new Map(before.processInfo.map(item => [item.id, item.cpuTime]));
  const cpuSeconds = after.processInfo.reduce((sum, item) => {
    const previous = start.get(item.id);
    return sum + (previous === undefined ? 0 : Math.max(0, item.cpuTime - previous));
  }, 0);
  return 100000 * cpuSeconds / (after.timestamp - before.timestamp);
}

function desktopStage(matches) {
  const samples = desktop.samples.filter(item => matches.test(item.phase));
  const workingSets = samples.map(sample => sample.memory.reduce((sum, item) => sum + item.WorkingSet64, 0) / 2 ** 20);
  const gpu = samples.flatMap(item => (item.gpu ?? []).map(value => Number(value.split(',')[0]))).filter(Number.isFinite);
  return {
    cpuPercentOneCore: cpuBetween(samples[0], samples.at(-1)),
    workingSetMiB: workingSets,
    maxSampledWorkingSetMiB: Math.max(...workingSets),
    workingSetGrowthMiB: workingSets.at(-1) - workingSets[0],
    gpuWidePercent: gpu,
    gpuWideMean: gpu.length ? average(gpu) : null,
  };
}

function androidStage(phase) {
  const samples = android.samples.filter(item => item.phase === phase);
  const pss = samples.map(item => item.pssKiB / 1024).filter(Number.isFinite);
  const rss = samples.map(item => item.rssKiB / 1024).filter(Number.isFinite);
  const hwm = samples.map(item => item.hwmKiB / 1024).filter(Number.isFinite);
  const cpu = samples.map(item => item.cpuPercent).filter(Number.isFinite);
  return {
    cpuPercentOneCore: cpu.length ? average(cpu) : null,
    cpuSamples: cpu,
    pssMiB: pss,
    pssGrowthMiB: pss.length > 1 ? pss.at(-1) - pss[0] : null,
    peakSampledPssMiB: pss.length ? Math.max(...pss) : null,
    peakSampledRssMiB: rss.length ? Math.max(...rss) : null,
    processPeakRssMiB: hwm.length ? Math.max(...hwm) : null,
  };
}

const result = {
  desktop: {
    renderer: desktop.renderer,
    fps: 1000 / desktop.active.intervals.mean,
    active: desktop.active, resume: desktop.resume, pausedUpdateTicks: desktop.pausedPaintTicks,
    activeUsage: desktopStage(/^active-/), pausedUsage: desktopStage(/^idle-after-/),
    initial: desktopStage(/^idle-before-/),
  },
  android: {
    fps: 1000 / android.active.intervals.mean,
    active: android.active, resume: android.resume, pausedUpdateTicks: android.pausedPaintTicks,
    activeUsage: androidStage('active'), pausedUsage: androidStage('idle-after'),
    initial: androidStage('idle-before'), resumedUsage: androidStage('resume'),
  },
};
writeFileSync(new URL('performance-summary.json', root), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
