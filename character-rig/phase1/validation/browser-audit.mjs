import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../../../', import.meta.url));
const evidence = join(repo, '.still2rig-psd', 'phase1-final');
const assets = join(evidence, 'assets', 'audit');
const pixi = join(repo, 'character-rig', 'phase1', 'desktop', 'node_modules', 'pixi.js', 'lib', 'index.mjs');
const desktop = join(repo, 'character-rig', 'phase1', 'desktop');
const actualPreview = '/';
const browserModule = '/@fs/' + join(repo, 'character-rig', 'phase1', 'validation', 'browser-probe.mjs').replaceAll('\\', '/');
const angles = [0, 15, 30, 45, 60, 75, 90];
mkdirSync(join(evidence, 'desktop'), { recursive: true });

const server = await createServer({
  root: desktop, configFile: false, server: { host: '127.0.0.1', port: 0, watch: null, fs: { allow: [repo] } },
  resolve: { alias: { 'pixi.js': pixi } }, optimizeDeps: { include: ['pixi.js'] },
  plugins: [{
    name: 'phase1-audit-content',
    configureServer(vite) {
      vite.middlewares.use((req, response, next) => {
        if (req.url === '/phase1-probe') {
          response.setHeader('Content-Type', 'text/html');
          response.end('<!doctype html><link rel="icon" href="data:,"><style>body{margin:0}canvas{display:block}</style><main></main>');
          return;
        }
        const match = req.url?.match(/^\/audit-assets\/((?:assets\/)?[a-z0-9-]+\.(?:png|json))$/);
        if (!match) return next();
        const path = join(assets, match[1]);
        if (!existsSync(path)) { response.statusCode = 404; response.end(); return; }
        response.setHeader('Content-Type', path.endsWith('.png') ? 'image/png' : 'application/json');
        createReadStream(path).pipe(response);
      });
    },
  }],
});

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const p = q => sorted[Math.ceil(q * sorted.length) - 1];
  return { count: sorted.length, mean: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}

let browser;
try {
  await server.listen(0);
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1160, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + actualPreview);
  await page.getByRole('button', { name: '0 ms', exact: true }).click();
  for (const angle of angles) {
    await page.locator('#rotation').evaluate((element, value) => {
      element.value = String(value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    }, angle);
    await page.getByRole('checkbox', { name: '目を閉じる' }).setChecked(angle >= 45);
    await page.locator('canvas').screenshot({ path: join(evidence, 'desktop', 'shared-' + angle + '.png') });
  }
  await page.goto(base + '/phase1-probe');
  const startProbe = name => page.evaluate(async ({ modulePath, name }) => {
    const { createProbe } = await import(modulePath);
    window.auditProbe?.close();
    window.auditProbe = await createProbe(name, document.querySelector('main'));
    return window.auditProbe.renderer;
  }, { modulePath: browserModule, name });
  for (const fixture of ['pattern', 'opacity']) {
    await startProbe(fixture);
    for (const angle of angles) {
      await page.evaluate(angle => window.auditProbe.draw(angle, angle >= 45 ? 'closed' : 'open'), angle);
      await page.locator('canvas').screenshot({ path: join(evidence, 'desktop', fixture + '-' + angle + '.png') });
    }
  }
  assert.deepEqual(errors, []);
  if (process.argv.includes('--raster-only')) process.stdout.write('Desktop PNG captures complete.\n');
  else {
    await page.goto(base + '/phase1-probe');
    const renderer = await startProbe('load');
    const cdp = await browser.newBrowserCDPSession();
    const samples = [];
    async function snapshot(phase) {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      const ids = processInfo.map(item => item.id).filter(Number.isSafeInteger);
      const command = '$ids=@(' + ids.join(',') + '); @(Get-Process -Id $ids -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PeakWorkingSet64) | ConvertTo-Json -Compress';
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-Command', command], { timeout: 10000 });
      const memory = [JSON.parse(stdout)].flat();
      let gpu;
      try {
        const { stdout } = await exec('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'], { timeout: 4000 });
        gpu = stdout.trim().split(/\r?\n/);
      } catch { /* A GPU-wide counter is optional. */ }
      samples.push({ phase, timestamp: Date.now(), processInfo, memory, gpu });
    }
    await snapshot('idle-before-start');
    await setTimeout(6000);
    await snapshot('idle-before-end');
    await page.evaluate(() => window.auditProbe.play(5000));
    const playback = page.evaluate(() => window.auditProbe.play(55000));
    await snapshot('active-start');
    for (let i = 1; i <= 5; i++) {
      await setTimeout(8000);
      await snapshot('active-' + i);
    }
    const active = await playback;
    await snapshot('idle-after-start');
    const renders = await page.evaluate(() => window.auditProbe.renders());
    await setTimeout(8000);
    const pausedPaintTicks = await page.evaluate(() => window.auditProbe.renders()) - renders;
    await snapshot('idle-after-end');
    const resume = await page.evaluate(() => window.auditProbe.play(10000));
    const results = { renderer,
      active: { intervals: stats(active.intervalMs), drawCpu: stats(active.drawCpuMs) },
      resume: { intervals: stats(resume.intervalMs), firstTickMs: resume.firstTickMs },
      pausedPaintTicks, samples };
    writeFileSync(join(evidence, 'desktop-performance.json'), JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ ...results, samples: samples.length }, null, 2));
  }
} finally {
  await browser?.close();
  await server.close();
}
