// WebUI Playwright QA（Live2D レイヤー編集ビュー）。
// 生成済みの Live2D fixture ジョブを一覧から選び、レイヤー一覧・必須表示・
// 可視性切替・PSD 再生成・ポーズ分割の「情報なし」表示・コンソールエラーなし・
// モバイル非横溢を検証する。
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { chromium } from 'playwright';
import { buildPsd } from '../../src/psd.mjs';
import { loadLayerContract } from '../../src/utils.mjs';

const webuiRoot = path.resolve(import.meta.dirname, '..');
const repositoryRoot = path.resolve(webuiRoot, '..');
const outputRoot = path.join(repositoryRoot, '.still2rig-psd', 'webui-qa');
const jobsRoot = path.join(outputRoot, 'jobs');
const fixtureJobId = 'qa-generated-preview';
const fixtureJobRoot = path.join(jobsRoot, fixtureJobId);
const fixturePsd = path.join(fixtureJobRoot, 'output', `${fixtureJobId}.psd`);
const qaRoot = path.join(outputRoot, 'qa');
const port = Number(process.env.WEBUI_QA_PORT || 4281);
const baseUrl = `http://127.0.0.1:${port}`;
const require = createRequire(import.meta.url);
const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const python = process.platform === 'win32' ? 'python' : 'python3';

await fs.mkdir(qaRoot, { recursive: true });

// 1) Live2D ソース層（test/generate_fixture.py）を生成して PSD を組み立てる。
const layersDir = path.join(fixtureJobRoot, 'processed', 'layers');
await fs.rm(fixtureJobRoot, { recursive: true, force: true });
const fixtureLayers = spawnSync(python, [
  path.join(repositoryRoot, 'test', 'generate_fixture.py'),
  '--output', layersDir,
], { encoding: 'utf8' });
if (fixtureLayers.status !== 0) throw new Error(fixtureLayers.stderr || 'fixture generation failed');

const contract = loadLayerContract();
const buildReportFile = path.join(fixtureJobRoot, 'reports', 'psd-build.json');
await fs.mkdir(path.dirname(fixturePsd), { recursive: true });
const build = buildPsd({ layerDir: layersDir, output: fixturePsd, reportFile: buildReportFile, contract });
const relativePsd = path.relative(repositoryRoot, fixturePsd).split(path.sep).join('/');
await fs.writeFile(path.join(fixtureJobRoot, 'job.json'), `${JSON.stringify({
  schemaVersion: 1,
  jobId: fixtureJobId,
  createdAt: '2026-01-01T00:00:00.000Z',
  state: 'production-structure-ready',
  result: { contract: 'live2d', productionReady: true, psd: relativePsd },
}, null, 2)}\n`);
await fs.writeFile(path.join(fixtureJobRoot, 'processed', 'layers.json'), `${JSON.stringify({
  schemaVersion: 1,
  source: 'png-layers',
  canvas: [96, 96],
  layers: build.layerOrder.map((name) => ({ name: `${name.toLowerCase()}.png`, dropped: false })),
}, null, 2)}\n`);

// 2) Vite dev server を起動する。
const server = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: webuiRoot,
  env: { ...process.env, STILL2RIG_PSD_JOBS_ROOT: jobsRoot },
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('vite server timed out')), 15000);
  const tryConnect = async () => {
    try {
      const response = await fetch(`${baseUrl}/index.html`);
      if (response.ok) { clearTimeout(timer); resolve(); }
      else setTimeout(tryConnect, 250);
    } catch { setTimeout(tryConnect, 250); }
  };
  void tryConnect();
});
const browser = await chromium.launch();
const report = {};
const consoleErrors = [];
const mobileConsoleErrors = [];
let exitCode = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    const select = document.querySelector('#generated-psd-select');
    return select && !select.disabled && select.options.length > 1;
  }, null, { timeout: 20000 });
  const optionValues = await page.$$eval('#generated-psd-select option', (elements, jobId) => elements
    .map((option) => ({ value: option.value, text: option.textContent?.trim() ?? '' }))
    .filter((option) => option.text.startsWith(jobId)), fixtureJobId);
  report.generatedListed = optionValues.length > 0;
  if (optionValues[0]) {
    await page.selectOption('#generated-psd-select', optionValues[0].value);
  }
  await page.waitForFunction(() => document.querySelectorAll('#layer-list li').length > 0, null, { timeout: 15000 });

  const requiredText = await page.$eval('#layer-required', (node) => node.textContent ?? '').catch(() => '');
  report.requiredOk = /必須レイヤーはすべて揃っています/.test(requiredText);

  const layerNames = await page.$$eval('#layer-list li .layer-name', (nodes) => nodes.map((node) => node.textContent?.trim() ?? ''));
  report.layerNames = layerNames;
  report.hasFace = layerNames.some((name) => name.startsWith('Face'));
  report.hasMouth = layerNames.some((name) => name.startsWith('Mouth'));
  report.hasRebuildButton = await page.$('#layer-rebuild') !== null;

  // 可視性トグル: 先頭レイヤーの checkbox を外すと dataset.visible が変わる。
  const firstCheckbox = await page.$('#layer-list li input[type=checkbox]');
  const before = await page.$$eval('#layer-list li', (nodes) => nodes.map((node) => node.dataset.visible));
  await firstCheckbox?.uncheck();
  await page.waitForTimeout(500);
  const after = await page.$$eval('#layer-list li', (nodes) => nodes.map((node) => node.dataset.visible));
  report.visibilityToggleWorks = JSON.stringify(before) !== JSON.stringify(after);

  // PSD 再生成（rebuild → runQa で qa-report.json も更新）
  await page.click('#layer-rebuild');
  await page.waitForFunction(() => /PSDを再生成しました/.test(document.querySelector('#layer-required')?.textContent ?? ''), null, { timeout: 20000 });
  report.rebuildWorks = true;
  report.qaReportUpdated = await fs.access(path.join(fixtureJobRoot, 'reports', 'qa-report.json')).then(() => true).catch(() => false);

  // ポーズ分割: fixture には pose 情報が無い → 「ありません」表示
  await page.click('#pose-panel summary').catch(() => {});
  await page.waitForTimeout(600);
  const poseText = await page.$eval('#pose-body', (node) => node.textContent ?? '').catch(() => '');
  report.posePanelShowsNone = /ポーズ分割情報がありません/.test(poseText);

  report.noConsoleErrors = consoleErrors.length === 0;
  report.consoleErrors = consoleErrors;

  // モバイル幅: 横溢しないこと
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  mobile.on('console', (message) => { if (message.type() === 'error') mobileConsoleErrors.push(message.text()); });
  mobile.on('pageerror', (error) => mobileConsoleErrors.push(String(error)));
  await mobile.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await mobile.waitForTimeout(1500);
  const layout = await mobile.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  report.mobileNoHorizontalOverflow = layout.scrollWidth <= layout.innerWidth + 1;
  report.mobileConsoleErrors = mobileConsoleErrors;
  report.noMobileConsoleErrors = mobileConsoleErrors.length === 0;

  report.pass = Boolean(
    report.generatedListed
    && report.requiredOk
    && report.hasFace
    && report.hasMouth
    && report.hasRebuildButton
    && report.visibilityToggleWorks
    && report.rebuildWorks
    && report.qaReportUpdated
    && report.posePanelShowsNone
    && report.noConsoleErrors
    && report.mobileNoHorizontalOverflow
    && report.noMobileConsoleErrors,
  );
  if (!report.pass) exitCode = 1;
} catch (error) {
  report.pass = false;
  report.error = String(error);
  exitCode = 1;
} finally {
  await fs.writeFile(path.join(qaRoot, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  await browser?.close();
  server.kill('SIGTERM');
}
process.exit(exitCode);
