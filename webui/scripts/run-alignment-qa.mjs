import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { alignmentFixture } from '../../test/fixtures/expression-alignment.mjs';
import { createAlignment, loadAlignment } from '../../src/expressionAlignment.mjs';
import { PROJECT_ROOT, STATE_ROOT, sha256File, writeJson } from '../../src/utils.mjs';

const qaRoot = fs.mkdtempSync(path.join(STATE_ROOT, 'alignment-ui-qa-'));
const sourceDir = path.join(qaRoot, 'PSD');
const root = path.join(qaRoot, 'sessions');
alignmentFixture(sourceDir, { bodyLayers: 34 });
const initial = createAlignment({ sourceDir, root });
const hashes = Object.fromEntries(fs.readdirSync(sourceDir).map((name) => [name, sha256File(path.join(sourceDir, name))]));
const webuiRoot = path.join(PROJECT_ROOT, 'webui');
const require = createRequire(import.meta.url);
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const port = Number(process.env.ALIGNMENT_QA_PORT || 4284);
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: webuiRoot, env: { ...process.env, LIVE2D4PSD_ALIGNMENTS_ROOT: root }, windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.on('data', (chunk) => { serverOutput += chunk; });
server.stderr.on('data', (chunk) => { serverOutput += chunk; });
let browser;
const report = { ok: false, checks: {}, errors: [] };
try {
  const deadline = Date.now() + 20000;
  while (true) {
    try { if ((await fetch(`${url}/alignment.html`)).ok) break; } catch { /* starting */ }
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`Vite did not start: ${serverOutput}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  page.on('pageerror', (error) => report.errors.push(String(error)));
  await page.goto(`${url}/alignment.html`);
  await page.waitForFunction(() => document.querySelector('#workspace')?.hidden === false);
  assert.match(await page.locator('#source').innerText(), /body.psd/);
  for (const [id, value] of Object.entries({ dx: '2.5', dy: '-1.25', scale: '115', rotation: '12' })) await page.locator(`#${id}`).fill(value);
  await page.locator('#part').selectOption('chin');
  await page.locator('#dx').fill('-3');
  await page.locator('#dy').fill('4');
  await page.locator('#chin').check();
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('保存 1：'));
  let saved = loadAlignment(initial.id, { root });
  assert.deepEqual(saved.parts.open.adjustment, { dx: 2.5, dy: -1.25, scale: 1.15, rotation: 12 });
  assert.deepEqual(saved.parts.chin.adjustment, { dx: -3, dy: 4, scale: 1, rotation: 0 });
  assert.equal(saved.parts.smile.adjustment.dx, 0);
  assert.equal(saved.chinEnabled, true);
  report.checks.independentSavedAdjustments = true;
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#workspace')?.hidden === false);
  assert.equal(await page.locator('#dx').inputValue(), '2.5');
  assert.equal(await page.locator('#scale').inputValue(), '115');
  await page.locator('#part').selectOption('chin');
  assert.equal(await page.locator('#dx').inputValue(), '-3');
  assert.equal(await page.locator('#chin').isChecked(), true);
  report.checks.reloadPersistsAdjustments = true;
  await page.locator('#mouth').selectOption('normal');
  await page.locator('#full').check();
  await page.locator('#full').uncheck();
  const box = await page.locator('#edited').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10, { steps: 4 });
  await page.mouse.up();
  assert.notEqual(await page.locator('#dx').inputValue(), '-3');
  const moved = Number(await page.locator('#dx').inputValue());
  await page.locator('#edited').press('ArrowRight');
  assert.ok(Math.abs(Number(await page.locator('#dx').inputValue()) - moved - 1) < 0.00001);
  report.checks.dragAndKeyboard = true;
  await page.locator('#reload').click();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('保存 1 を'));
  assert.equal(await page.locator('#dx').inputValue(), '-3');
  await page.locator('#scale').fill('0');
  await page.locator('#save').click();
  assert.equal(loadAlignment(initial.id, { root }).revision, 1);
  report.checks.invalidInputBlocked = true;
  await page.locator('#scale').fill('100');
  await page.locator('#part').selectOption('open');
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('保存 2：'));
  await page.locator('#export-psd').click();
  await page.waitForFunction(() => document.querySelector('#export-result')?.hidden === false);
  const download = await page.request.get(new URL(await page.locator('#export-download').getAttribute('href'), url).href);
  assert.equal(download.status(), 200);
  assert.match(download.headers()['content-disposition'], /38layers.psd/);
  assert.equal((await download.body()).subarray(0, 4).toString('ascii'), '8BPS');
  const comparison = await page.request.get(new URL(await page.locator('#export-comparison').getAttribute('href'), url).href);
  assert.equal(comparison.status(), 200);
  assert.match(comparison.headers()['content-type'], /image\/jpeg/);
  report.checks.expressionPsdExportAndDownload = true;
  await page.screenshot({ path: path.join(qaRoot, 'desktop.png'), fullPage: true });
  const conflict = await page.request.post(`${url}/api/alignments/${initial.id}`, {
    data: { expectedRevision: 0, adjustments: {}, previewMouth: 'open', chinEnabled: false },
  });
  assert.equal(conflict.status(), 400);
  const crossOrigin = await page.request.post(`${url}/api/alignments`, { headers: { Origin: 'https://example.com' }, data: {} });
  assert.equal(crossOrigin.status(), 403);
  report.checks.conflictAndOrigin = true;
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(qaRoot, 'mobile.png'), fullPage: true });
  report.checks.mobileNoOverflow = true;
  for (const [name, hash] of Object.entries(hashes)) assert.equal(sha256File(path.join(sourceDir, name)), hash);
  assert.deepEqual(report.errors, []);
  saved = loadAlignment(initial.id, { root });
  assert.equal(saved.revision, 2);
  report.checks.originalPsdUnchanged = true;
  report.ok = true;
} finally {
  await browser?.close();
  server.kill();
  writeJson(path.join(qaRoot, 'report.json'), report);
  console.log(JSON.stringify({ ...report, output: path.relative(PROJECT_ROOT, qaRoot).split(path.sep).join('/') }, null, 2));
}
