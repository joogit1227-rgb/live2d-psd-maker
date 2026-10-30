import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { chromium } from 'playwright';

import { listHopPreviews } from '../hopPreviewServer.mjs';
import { hopPreviewFixture } from '../../test/fixtures/hop-preview.mjs';
import { PROJECT_ROOT, STATE_ROOT, writeJson } from '../../src/utils.mjs';

// 「動きの確認」ページの実機確認（Playwright）。
// 実際に書き出したフレームがあればそれを、無ければテスト用データを使って、
// 画面が描けること・ずらしの有無で絵が変わること・数値が動くことを確かめる。

const qaRoot = fs.mkdtempSync(path.join(STATE_ROOT, 'hop-preview-qa-'));
const realRoot = path.join(STATE_ROOT, 'motion-preview');
let previewRoot = realRoot;
let source = 'real';
if (listHopPreviews({ root: realRoot }).length === 0) {
  previewRoot = path.join(qaRoot, 'preview');
  fs.mkdirSync(previewRoot, { recursive: true });
  hopPreviewFixture(previewRoot, { setId: 'hop' });
  source = 'fixture';
}

const webuiRoot = path.join(PROJECT_ROOT, 'webui');
const require = createRequire(import.meta.url);
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const port = Number(process.env.HOP_PREVIEW_QA_PORT || 4286);

// 確認用の置き場を差し替えて Vite を起動する。置き場は環境変数で切り替えるので、
// 同じ開発サーバーで「絵がある / 絵が無い」の両方を確かめられる。
async function startPreviewServer(root, listenPort) {
  const proc = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(listenPort), '--strictPort'], {
    cwd: webuiRoot,
    env: { ...process.env, LIVE2D4PSD_HOP_PREVIEW_ROOT: root },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${listenPort}`;
  let output = '';
  proc.stdout.on('data', (chunk) => { output += chunk; });
  proc.stderr.on('data', (chunk) => { output += chunk; });
  const deadline = Date.now() + 20000;
  while (true) {
    try { if ((await fetch(`${base}/hop.html`)).ok) return { proc, url: base }; } catch { /* starting */ }
    if (proc.exitCode !== null || Date.now() > deadline) throw new Error(`Vite did not start: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const emptyRoot = path.join(qaRoot, 'empty');
fs.mkdirSync(emptyRoot, { recursive: true });

const started = await startPreviewServer(previewRoot, port);
const server = started.proc;
const url = started.url;

function browserOptions() {
  // 端末に別ビルドの Chromium しか入っていない開発機向けの逃げ道。
  // 通常は `npx playwright install chromium` の結果をそのまま使う。
  const executablePath = process.env.HOP_PREVIEW_QA_CHROMIUM;
  return executablePath ? { executablePath } : {};
}

let browser;
const report = { ok: false, source, checks: {}, errors: [] };
try {
  const api = await fetch(`${url}/api/hop-preview`);
  assert.equal(api.status, 200);
  const { items } = await api.json();
  assert.ok(items.length >= 1, '確認用のセットが1つもありません');
  const set = items[0];
  assert.ok(set.frames.length >= 2);
  assert.ok(set.imagePxPerCanvasPx > 0);
  const frameResponse = await fetch(`${url}${set.frames[0].url}`);
  assert.equal(frameResponse.status, 200);
  assert.equal(frameResponse.headers.get('content-type'), 'image/png');
  const traversal = await fetch(`${url}/api/hop-preview/hop/..%2F..%2Fframes.json`);
  assert.equal(traversal.status, 404);
  report.checks.apiListsFramesAndBlocksTraversal = true;

  browser = await chromium.launch(browserOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => report.errors.push(String(error)));
  await page.goto(`${url}/hop.html`);
  await page.waitForFunction(() => document.querySelector('#stage-wrap')?.hidden === false);
  // コマ数が多いセット（毎秒60コマ）では画像の読み込みに少し時間がかかるので、
  // 「何秒 / 何秒」の表示が出るまで待ってから文言を確かめる。
  await page.waitForFunction(() => /秒/.test(document.querySelector('#status')?.textContent ?? ''), undefined, { timeout: 20000 });
  assert.match(await page.locator('#status').innerText(), /秒/);
  assert.equal(await page.locator('#preview-set').inputValue(), set.id);
  report.checks.pageLoadsRenderedFrames = true;

  // いちばん高く浮く時刻へ移動し、数値と絵が変わることを確かめる。
  const apex = set.frames.reduce((best, frame) => (frame.offsetPx > best.offsetPx ? frame : best), set.frames[0]).time;
  await page.locator('#time').fill(String(apex));
  await page.waitForFunction(() => /\+/.test(document.querySelector('#read-offset')?.textContent ?? ''));
  const liftedAir = await page.locator('#read-air').innerText();
  const liftedOffset = await page.locator('#read-offset').innerText();
  assert.match(liftedAir, /[1-9]\d*px/);
  const liftedCanvas = await page.evaluate(() => document.querySelector('#stage').toDataURL());
  report.checks.apexShowsPositiveLift = true;

  await page.locator('#lift').uncheck();
  await page.waitForFunction(() => /ずらしていません/.test(document.querySelector('#read-offset')?.textContent ?? ''));
  // 表示の状態が、チェックの意味のまま日本語で出ていること。
  assert.match(await page.locator('#read-mode').innerText(), /^いまの表示：/);
  assert.match(await page.locator('#read-mode').innerText(), /モデルの中の動きだけ/);
  const plainCanvas = await page.evaluate(() => document.querySelector('#stage').toDataURL());
  assert.notEqual(liftedCanvas, plainCanvas, 'ずらしの有無で絵が変わっていません');
  report.checks.liftToggleChangesPicture = true;

  await page.locator('#lift').check();
  await page.waitForFunction(() => /いまの表示：アプリ/.test(document.querySelector('#read-mode')?.textContent ?? ''));
  await page.locator('#reset').click();
  assert.equal(await page.locator('#read-time').innerText(), '0.00 秒');
  await page.locator('#play').click();
  await page.waitForFunction(() => document.querySelector('#play')?.getAttribute('aria-pressed') === 'true');
  await page.waitForFunction(() => !/^0\.00/.test(document.querySelector('#read-time')?.textContent ?? ''), undefined, { timeout: 5000 });
  await page.locator('#play').click();
  assert.equal(await page.locator('#play').getAttribute('aria-pressed'), 'false');
  report.checks.playbackMovesTime = true;

  await page.locator('#time').fill(String(apex));
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(qaRoot, 'desktop.png'), fullPage: true });

  // 絵が1つも無いときは、何をすればよいかを案内して操作を止める。
  const empty = await startPreviewServer(emptyRoot, port + 1);
  try {
    const emptyPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await emptyPage.goto(`${empty.url}/hop.html`);
    await emptyPage.waitForFunction(() => document.querySelector('#empty')?.hidden === false);
    assert.equal(await emptyPage.locator('#stage-wrap').isVisible(), false);
    // 触れない設定を並べても迷わせるだけなので、案内だけを出す。
    assert.equal(await emptyPage.locator('#panel').isHidden(), true, '絵が無いのに設定パネルが出ています');
    assert.equal(await emptyPage.locator('#empty').isVisible(), true);
    assert.equal(await emptyPage.locator('#play').isDisabled(), true);
    assert.match(await emptyPage.locator('#empty').innerText(), /PSD2Live/);
    await emptyPage.screenshot({ path: path.join(qaRoot, 'empty.png'), fullPage: true });
    report.checks.emptyStateExplainsMissingFrames = true;
  } finally {
    empty.proc.kill();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(qaRoot, 'mobile.png'), fullPage: true });
  report.checks.mobileNoOverflow = true;

  assert.deepEqual(report.errors, []);
  report.air = liftedAir;
  report.offset = liftedOffset;
  report.frames = set.frames.length;
  report.ok = true;
} finally {
  await browser?.close();
  server.kill();
  writeJson(path.join(qaRoot, 'report.json'), report);
  console.log(JSON.stringify({
    ...report,
    output: path.relative(PROJECT_ROOT, qaRoot).split(path.sep).join('/'),
  }, null, 2));
}
