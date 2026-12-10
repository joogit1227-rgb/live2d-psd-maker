import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { chromium } from 'playwright';

import { listModels } from '../modelPreviewServer.mjs';
import { modelPreviewFixture } from '../../test/fixtures/model-preview.mjs';
import { HOP_OFFSET_KEYS } from '../../src/hopLift.mjs';
import { PROJECT_ROOT, STATE_ROOT, writeJson } from '../../src/utils.mjs';

// 「モデルの見た目」ページの実機確認（Playwright）。
// 完成した PSD があればそれを、無ければテスト用データを使って、レイヤーが
// 重なって描けること・持ち上げの有無で絵が変わること・数値が動くことを確かめる。

const qaRoot = fs.mkdtempSync(path.join(STATE_ROOT, 'model-preview-qa-'));
const realRoot = path.join(PROJECT_ROOT, 'assets', 'final', 'psd');
let modelRoot = realRoot;
let source = 'real';
if (listModels({ root: realRoot }).length === 0) {
  modelRoot = path.join(qaRoot, 'models');
  modelPreviewFixture(modelRoot, { id: 'fixture' });
  source = 'fixture';
}

const webuiRoot = path.join(PROJECT_ROOT, 'webui');
const require = createRequire(import.meta.url);
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
const port = Number(process.env.MODEL_PREVIEW_QA_PORT || 4287);

// 見る PSD の置き場を差し替えて Vite を起動する。置き場は環境変数で切り替えるので、
// 同じ開発サーバーで「モデルがある / 無い」の両方を確かめられる。
async function startPreviewServer(root, listenPort) {
  const proc = spawn(process.execPath, [vite, '--host', '127.0.0.1', '--port', String(listenPort), '--strictPort'], {
    cwd: webuiRoot,
    env: { ...process.env, LIVE2D4PSD_MODEL_PSD_ROOT: root },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${listenPort}`;
  let output = '';
  proc.stdout.on('data', (chunk) => { output += chunk; });
  proc.stderr.on('data', (chunk) => { output += chunk; });
  const deadline = Date.now() + 20000;
  while (true) {
    try { if ((await fetch(`${base}/model.html`)).ok) return { proc, url: base }; } catch { /* starting */ }
    if (proc.exitCode !== null || Date.now() > deadline) throw new Error(`Vite did not start: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const emptyRoot = path.join(qaRoot, 'empty');
fs.mkdirSync(emptyRoot, { recursive: true });

const started = await startPreviewServer(modelRoot, port);
const server = started.proc;
const url = started.url;

function browserOptions() {
  // 端末に別ビルドの Chromium しか入っていない開発機向けの逃げ道。
  const executablePath = process.env.MODEL_PREVIEW_QA_CHROMIUM;
  return executablePath ? { executablePath } : {};
}

// いちばん高く持ち上がる時刻（頂点）。
const apex = HOP_OFFSET_KEYS.reduce((best, key) => (key[1] > best[1] ? key : best), HOP_OFFSET_KEYS[0]);

let browser;
const report = { ok: false, source, checks: {}, errors: [] };
try {
  const api = await fetch(`${url}/api/model-preview`);
  assert.equal(api.status, 200);
  const { items } = await api.json();
  assert.ok(items.length >= 1, '見られるモデルが1つもありません');
  const item = items[0];
  assert.ok(item.layerCount >= 1);
  assert.ok(item.visibleLayerCount >= 1);

  const detailResponse = await fetch(`${url}/api/model-preview/${encodeURIComponent(item.id)}`);
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json();
  assert.equal(detail.layers.length, item.layerCount);
  const visible = detail.layers.filter((layer) => layer.visible);
  assert.ok(visible.length >= 1);

  const layerResponse = await fetch(`${url}${visible[0].url}`);
  assert.equal(layerResponse.status, 200);
  assert.equal(layerResponse.headers.get('content-type'), 'image/png');
  assert.ok((await layerResponse.arrayBuffer()).byteLength > 0);

  const traversal = await fetch(`${url}/api/model-preview/..%2F..%2Fsecret`);
  assert.equal(traversal.status, 404);
  report.checks.apiListsLayersAndBlocksTraversal = true;
  report.layerCount = item.layerCount;
  report.hiddenLayerCount = item.hiddenLayerCount;

  browser = await chromium.launch(browserOptions());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', (error) => report.errors.push(String(error)));
  await page.goto(`${url}/model.html`);
  await page.waitForFunction(() => document.querySelector('#stage-wrap')?.hidden === false);
  // レイヤーを全部読み終えるまで、時間の表示は出ない。
  await page.waitForFunction(() => /秒/.test(document.querySelector('#status')?.textContent ?? ''), undefined, { timeout: 30000 });
  assert.equal(await page.locator('#model-select').inputValue(), item.id);
  // レイヤーが重なって絵になっている（透明なままではない）。
  const painted = await page.evaluate(() => {
    const canvas = document.querySelector('#stage');
    const context = canvas.getContext('2d');
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    for (let at = 3; at < data.length; at += 4) if (data[at] > 0) opaque += 1;
    return opaque;
  });
  assert.ok(painted > 0, 'レイヤーが1枚も描かれていません');
  report.checks.pageDrawsStackedLayers = true;

  // いちばん高く持ち上がる時刻へ移動し、数値と絵が変わることを確かめる。
  await page.locator('#time').fill(String(apex[0]));
  await page.waitForFunction(() => /\+/.test(document.querySelector('#read-offset')?.textContent ?? ''));
  const liftedOffset = await page.locator('#read-offset').innerText();
  const liftedScreen = await page.locator('#read-screen').innerText();
  assert.equal(liftedOffset, `+${Math.round(apex[1])}px（キャンバス）`, '頂点のずらし量がアプリ側の計算と一致していません');
  assert.match(liftedScreen, /\+/);
  const liftedCanvas = await page.evaluate(() => document.querySelector('#stage').toDataURL());
  report.checks.apexShowsPositiveLift = true;

  await page.locator('#lift').uncheck();
  await page.waitForFunction(() => /ずらしていません/.test(document.querySelector('#read-screen')?.textContent ?? ''));
  assert.match(await page.locator('#read-mode').innerText(), /^いまの表示：/);
  assert.match(await page.locator('#read-mode').innerText(), /持ち上げていません/);
  const plainCanvas = await page.evaluate(() => document.querySelector('#stage').toDataURL());
  assert.notEqual(liftedCanvas, plainCanvas, '持ち上げの有無で絵が変わっていません');
  report.checks.liftToggleChangesPicture = true;

  await page.locator('#lift').check();
  await page.waitForFunction(() => /いまの表示：アプリ/.test(document.querySelector('#read-mode')?.textContent ?? ''));

  // 胸の揺れ（これから入れる動き）の下見: 着地の時刻で服が動き、数値が下向きに出ること。
  assert.equal(await page.locator('#bust').isChecked(), false, '胸の揺れが最初から入っています');
  assert.equal(await page.locator('#read-bust').innerText(), '見ていません');
  if (await page.locator('#bust').isEnabled()) {
    await page.locator('#time').fill('0.46');
    await page.waitForTimeout(120);
    const restAtLanding = await page.evaluate(() => document.querySelector('#stage').toDataURL());
    await page.locator('#bust').check();
    await page.waitForFunction(() => /px/.test(document.querySelector('#read-bust')?.textContent ?? ''));
    assert.match(await page.locator('#read-bust').innerText(), /下/, '着地で胸が下がっていません');
    const swayedAtLanding = await page.evaluate(() => document.querySelector('#stage').toDataURL());
    assert.notEqual(restAtLanding, swayedAtLanding, '胸の揺れの有無で絵が変わっていません');
    await page.screenshot({ path: path.join(qaRoot, 'bust.png'), fullPage: true });
    report.checks.bustPreviewChangesPicture = true;
    report.bustSway = await page.locator('#read-bust').innerText();
    await page.locator('#bust').uncheck();
    await page.waitForFunction(() => /見ていません/.test(document.querySelector('#read-bust')?.textContent ?? ''));
  } else {
    // 服（Topwear）が見つからないモデルでは、この下見は使えない。
    assert.equal(await page.locator('#bust-gain').isDisabled(), true);
    report.checks.bustPreviewDisabledWithoutShirt = true;
  }
  await page.locator('#reset').click();
  assert.equal(await page.locator('#read-time').innerText(), '0.00 秒');
  await page.locator('#play').click();
  await page.waitForFunction(() => document.querySelector('#play')?.getAttribute('aria-pressed') === 'true');
  await page.waitForFunction(() => !/^0\.00/.test(document.querySelector('#read-time')?.textContent ?? ''), undefined, { timeout: 5000 });
  await page.locator('#play').click();
  assert.equal(await page.locator('#play').getAttribute('aria-pressed'), 'false');
  report.checks.playbackMovesTime = true;

  // 画面の文言が、初めて使う人に通じる日本語になっていること。
  assert.match(await page.locator('#set-note').innerText(), /重ねています/);
  assert.match(await page.locator('#panel').innerText(), /実際のアプリと同じように持ち上げる/);

  await page.locator('#time').fill(String(apex[0]));
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(qaRoot, 'desktop.png'), fullPage: true });

  // モデルが1つも無いときは、何をすればよいかを案内して操作を止める。
  const empty = await startPreviewServer(emptyRoot, port + 1);
  try {
    const emptyPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await emptyPage.goto(`${empty.url}/model.html`);
    await emptyPage.waitForFunction(() => document.querySelector('#empty')?.hidden === false);
    assert.equal(await emptyPage.locator('#stage-wrap').isVisible(), false);
    assert.equal(await emptyPage.locator('#panel').isHidden(), true, 'モデルが無いのに設定パネルが出ています');
    assert.equal(await emptyPage.locator('#empty').isVisible(), true);
    assert.equal(await emptyPage.locator('#play').isDisabled(), true);
    // 案内はたたんだ手順の中にあるので、表示中の文と手順の両方を確かめる。
    assert.match(await emptyPage.locator('#empty-lead').innerText(), /PSD/);
    assert.match(await emptyPage.locator('#empty details').textContent(), /publish-final/);
    await emptyPage.screenshot({ path: path.join(qaRoot, 'empty.png'), fullPage: true });
    report.checks.emptyStateExplainsMissingPsd = true;
  } finally {
    empty.proc.kill();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(qaRoot, 'mobile.png'), fullPage: true });
  report.checks.mobileNoOverflow = true;

  assert.deepEqual(report.errors, []);
  report.model = item.id;
  report.offset = liftedOffset;
  report.screenOffset = liftedScreen;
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
