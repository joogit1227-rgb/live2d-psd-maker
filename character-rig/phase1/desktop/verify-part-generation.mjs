import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsdBuffer } from 'ag-psd';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';
import { localPoseEndpoint } from '../../phase4/poseEndpoint.mjs';
import { humanTemplate } from '../../phase4/rig.mjs';
import { checkedPng } from '../../phase2c/geminiImageClient.mjs';
import { partGenerationEndpoint } from '../../phase2c/partGenerationEndpoint.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const temp = await mkdtemp(path.join(os.tmpdir(), 'rig-part-browser-'));
const evidence = new URL('../../../.still2rig-psd/phase-r1-browser-' + new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 17) + '/', import.meta.url);
await mkdir(evidence, { recursive: true });

function fixture(width, height, color, alpha = 220) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) data.set([...color, alpha], (y * width + x) * 4);
  }
  return { width, height, data };
}

const png = encodePngRgba(fixture(96, 96, [40, 155, 180]));
const original = { name: '原画.png', mimeType: 'image/png', buffer: png };
const counts = [];
const fixtureKey = 'fixture-api-key-for-local-tests';
const replacementKey = 'replacement-key-for-local-tests';
const configured = [];
let connectionChecks = 0;
let storedKey = null, registrations = 0;
const completionInputs = [];
let maskCalls = 0;
const client = {
  async check() { connectionChecks++; return true; },
  async generate(job, task) {
    if (job.completionSource) {
      assert.equal(job.image, task.sourceImage);
      assert.equal(job.reference, undefined);
      completionInputs.push(task.sourceFile);
    }
    if (task.method === 'repair') {
      const mask = checkedPng(job.mask);
      assert.deepEqual([mask.width, mask.height], [job.imageWidth, job.imageHeight]);
      assert.ok(mask.data.some((value, index) => index % 4 === 0 && value === 255));
      maskCalls++;
    }
    if (job.stage === 'split') {
      assert.ok(job.reference);
      assert.ok(checkedPng(job.reference).data.some((value, index) => index % 4 === 3 && value > 0));
      assert.match(task.prompt, /2枚目の透過画像/);
    }
    counts.push(task.part);
    const usage = { input: 500, image: 1120, text: 10, thought: 20 };
    if (task.part === 'hair-2' && counts.filter(part => part === task.part).length === 1) {
      return { images: [], usage: null, error: 'この部位の画像が返りませんでした。' };
    }
    const encoded = encodePngRgba(fixture(job.imageWidth, job.imageHeight, [counts.length * 5 % 255, 58, 71])).toString('base64');
    const { width, height, sha256 } = checkedPng(encoded);
    return { images: [{ index: 0, width, height, background: false, data: encoded,
      source: { kind: 'gemini', model: 'gemini-nano-banana-3', template: task.template,
        sha256, inputSha256: job.inputSha256 } }], usage, error: null };
  },
};

const explorerFolders = [];
const server = await createServer({ root, configFile: false, plugins: [localPoseEndpoint(), partGenerationEndpoint({
  root: temp, maxCalls: 64, budget: 10,
  openFolder: async folder => { explorerFolders.push(folder); },
  credentials: {
    async read() { return storedKey; },
    async register() { storedKey = registrations++ ? replacementKey : fixtureKey; return true; },
    async remove() { storedKey = null; },
  },
  clientFactory(key) {
    assert.ok(key === fixtureKey || key === replacementKey);
    configured.push(key);
    return { ...client };
  },
})],
  server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let browser;
try {
  await server.listen();
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  const blocked = await fetch(base + '/api/character-rig/part-materials/session');
  assert.equal(blocked.status, 403);
  const invalidOrigin = await fetch(base + '/api/character-rig/part-materials/start', { method: 'POST',
    headers: { 'Sec-Fetch-Site': 'same-origin', Origin: 'http://example.invalid', 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(invalidOrigin.status, 403);

  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.context().addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('parts.rigproject', { create: true });
  });
  await page.goto(base + '/editor.html');
  const entry = page.locator('.editor-heading #ai-part-materials-preview');
  for (const width of [640, 800, 1440]) {
    await page.setViewportSize({ width, height: 950 });
    const box = await entry.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y < 110,
      'AIの入口が画面上部に収まる ' + width + 'px: ' + JSON.stringify(box));
  }
  await page.locator('#auto-rig-original').uncheck();
  await page.locator('#ai-part-materials-preview').click();
  assert.ok(await page.locator('#part-materials-original-step').isVisible());
  assert.equal(await page.locator('#part-materials-options-step').isVisible(), false);
  assert.equal(await page.locator('#part-materials-ai [aria-current="step"]').textContent(), '原画を開く');
  const picker = page.waitForEvent('filechooser');
  await page.locator('#part-materials-original').click();
  await (await picker).setFiles(original);
  await page.locator('#part-materials-source').filter({ hasText: original.name }).waitFor();
  assert.equal(await page.locator('#part-materials-original').isVisible(), false);
  const savedKey = page.waitForResponse(response => response.url().endsWith('/part-materials/credentials'));
  await page.locator('#part-materials-key-open').click();
  const credentialResponse = await savedKey;
  assert.deepEqual(credentialResponse.request().postDataJSON(), { action: 'register' });
  assert.deepEqual(await credentialResponse.json(), { available: true, updated: true });
  assert.equal(await page.locator('#part-materials input[type="password"]').count(), 0);
  assert.equal(connectionChecks, 0);
  assert.deepEqual(counts, []);
  await page.locator('#part-materials-options-step').waitFor();
  assert.equal(await page.locator('#part-materials-original').isVisible(), false);
  await page.getByText('原画を読み込みました。', { exact: true }).waitFor();
  assert.equal(await page.locator('#part-materials-ai [aria-current="step"]').textContent(), '作る部位を選ぶ');
  const production = page.locator('#open-production-guide');
  const guideAvailable = await production.count() > 0;
  if (guideAvailable) {
    await page.locator('#part-materials-close').click();
    await production.click();
    await page.locator('[data-production-stage="parts"]').getByRole('button', { name: 'AIでパーツ素材を作成する', exact: true }).click();
  }
  await page.locator('#part-materials-connection-tools summary').click();
  await page.locator('#part-materials-connection').click();
  await page.locator('#part-materials-connection-status').getByText('Geminiに接続できました。', { exact: true }).waitFor();
  assert.deepEqual(counts, []);
  assert.equal(connectionChecks, 1);
  await page.locator('#part-materials-individual').click();
  const choices = page.locator('#part-materials-part-choices');
  assert.equal(await page.locator('#part-materials-quote').isEnabled(), false);
  await choices.getByRole('checkbox', { name: '前髪', exact: true }).check();
  const frontHairSettings = page.locator('#part-materials-targets .part-materials-target')
    .filter({ has: page.getByText('前髪', { exact: true }) });
  assert.equal(await frontHairSettings.getByLabel('画像の作り方', { exact: true }).inputValue(), 'edit');
  await choices.getByRole('checkbox', { name: '後ろ髪', exact: true }).check();
  const leftEye = choices.getByRole('checkbox', { name: '左目', exact: true });
  await leftEye.check();
  const eyeSettings = page.locator('#part-materials-targets .part-materials-target').filter({ has: page.getByText('左目', { exact: true }) });
  assert.equal(await eyeSettings.getByLabel('画像の作り方', { exact: true }).inputValue(), 'edit');
  await eyeSettings.getByLabel('画像の作り方', { exact: true }).selectOption('edit');
  await leftEye.uncheck();
  await leftEye.check();
  assert.equal(await eyeSettings.getByLabel('画像の作り方', { exact: true }).inputValue(), 'edit');
  await leftEye.uncheck();
  await page.locator('#part-materials-selected-count').getByText('選択中の部位：2部位', { exact: true }).waitFor();
  await page.route('**/api/character-rig/part-materials/quote', route => route.fulfill({
    json: { allowed: false, model: 'gemini-nano-banana-3', calls: 2, outputMin: 2, outputMax: 2,
      outputFrom: 0.0672, reserve: 0.3072, usedCalls: 15, maxCalls: 16, used: 2.95, budget: 3 },
  }), { times: 1 });
  await page.locator('#part-materials-quote').click();
  await page.locator('#part-materials-start').waitFor();
  assert.equal(await page.locator('#part-materials-start').isEnabled(), false);
  const quoteLimit = page.locator('#part-materials-quote-limit');
  assert.match(await quoteLimit.textContent(), /送信は残り1回です。今回は2回必要です。/);
  assert.match(await quoteLimit.textContent(), /予算の残りは0\.0500 USD/);
  await page.locator('#part-materials-back').click();
  await page.locator('#part-materials-quote').click();
  await page.locator('#part-materials-start').waitFor();
  assert.equal(await page.locator('#part-materials-start').isEnabled(), true);
  assert.equal(await page.locator('#part-materials-options-step').isVisible(), false);
  assert.equal(await page.locator('#part-materials-ai [aria-current="step"]').textContent(), '料金を確認して生成');
  assert.match(await page.locator('#part-materials-price').textContent(), /2回送信予定/);
  assert.deepEqual(counts, []);
  await page.screenshot({ path: fileURLToPath(new URL('quote.png', evidence)) });
  await page.locator('#part-materials-back').click();
  await page.locator('#part-materials-options-step').waitFor();
  assert.deepEqual(counts, []);
  await page.locator('#part-materials-quote').click();
  await page.locator('#part-materials-start').click();
  await page.getByText('後ろ髪 · この部位の画像が返りませんでした。').waitFor();
  assert.equal(await page.locator('#part-materials-ai [aria-current="step"]').textContent(), '結果を確認して追加');
  assert.deepEqual(counts, ['hair-1', 'hair-2']);
  assert.equal(await page.locator('#layers button').count(), 0);
  await page.locator('#part-materials-retry').click();
  assert.equal(await page.locator('#part-materials-targets .part-materials-target').count(), 1);
  assert.equal(await choices.getByRole('checkbox', { name: '後ろ髪', exact: true }).isChecked(), true);
  assert.equal(await choices.getByRole('checkbox', { name: '前髪', exact: true }).isChecked(), false);
  assert.deepEqual(counts, ['hair-1', 'hair-2']);
  await page.locator('#part-materials-quote').click();
  await page.locator('#part-materials-start').click();
  await page.locator('#part-materials-list').getByRole('checkbox', { name: '後ろ髪' }).waitFor();
  assert.deepEqual(counts, ['hair-1', 'hair-2', 'hair-2']);
  await page.locator('#part-materials-list').getByRole('checkbox', { name: '前髪' }).check();
  await page.screenshot({ path: fileURLToPath(new URL('review.png', evidence)) });
  await page.locator('#part-materials-adopt').click();
  await page.getByText('1枚のパーツを取り込みました。', { exact: true }).waitFor();
  assert.equal(await page.locator('#layers button').count(), 1);
  await page.locator('#undo').click();
  assert.equal(await page.locator('#layers button').count(), 0);
  await page.locator('#redo').click();
  assert.equal(await page.locator('#layers button').count(), 1);
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
  const saved = await page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    return JSON.parse(await (await (await directory.getFileHandle('parts.rigproject')).getFile()).text());
  });
  const part = saved.present.parts[0];
  assert.equal(saved.assets[part.assetId].source.kind, 'gemini');
  assert.equal(saved.version, 3);
  saved.present.bones = humanTemplate(saved.present.canvas);
  saved.present.trialPose = [];
  saved.present.parts[0].boneId = saved.present.bones[0].id;
  await page.locator('#project-file').setInputFiles({ name: 'parts.rigproject', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved)) });
  await page.locator('#status').filter({ hasText: /プロジェクトを開きました。|操作できませんでした。/ }).waitFor();
  assert.equal(await page.locator('#status').textContent(), 'プロジェクトを開きました。');
  assert.equal(await page.locator('#layers button').count(), 1);

  const psd = writePsdBuffer({ width: 96, height: 96, children: [
    { name: '位置付きレイヤー', left: 11, top: 14, imageData: fixture(32, 20, [25, 133, 80]) },
  ] }, { noBackground: true, trimImageData: false });
  await page.locator('#import-layered-materials').click();
  await page.locator('#part-materials-psd:enabled').waitFor();
  await page.locator('#part-materials-psd').setInputFiles({ name: 'synthetic.psd', mimeType: 'application/octet-stream', buffer: psd });
  await page.getByText('1枚の候補を読み込みました。', { exact: true }).waitFor();
  await page.locator('#part-materials-adopt').click();
  await page.locator('#layers').getByRole('button', { name: '位置付きレイヤー' }).waitFor();
  assert.equal(await page.locator('#layers button').count(), 2);
  assert.deepEqual(errors, []);

  await page.locator('#layers').getByRole('button', { name: '前髪', exact: true }).click();
  await page.locator('#ai-split-part').click();
  await page.locator('#part-materials-split-detail').filter({ hasText: 'ボーン・メッシュ・ウェイトを再設定' }).waitFor();
  await page.locator('#part-materials-split-count').fill('3');
  await page.locator('#part-materials-quote').click();
  await page.locator('#part-materials-start').waitFor();
  assert.match(await page.locator('#part-materials-price').textContent(), /3回送信予定/);
  await page.locator('#part-materials-start').click();
  await page.locator('#part-materials-list').getByRole('checkbox', { name: '前髪 3', exact: true }).waitFor();
  for (const item of ['前髪 1', '前髪 2', '前髪 3']) {
    await page.locator('#part-materials-list').getByRole('checkbox', { name: item, exact: true }).check();
  }
  await page.locator('#part-materials-hide-source').check();
  await page.locator('#part-materials-adopt').click();
  await page.locator('#layers').getByRole('button', { name: '前髪（非表示）', exact: true }).waitFor();
  assert.equal(await page.locator('#layers button').count(), 5);
  await page.locator('#undo').click();
  assert.equal(await page.locator('#layers button').count(), 2);
  await page.locator('#redo').click();
  assert.equal(await page.locator('#layers button').count(), 5);
  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
  const splitProject = await page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    return JSON.parse(await (await (await directory.getFileHandle('parts.rigproject')).getFile()).text());
  });
  assert.equal(splitProject.present.parts.find(item => item.id === part.id).boneId, saved.present.bones[0].id);
  const children = splitProject.present.parts.filter(item => splitProject.assets[item.assetId].source?.parentPartId === part.id);
  assert.equal(children.length, 3);
  assert.ok(children.every(item => item.boneId == null && item.meshId == null));
  assert.ok(!JSON.stringify(splitProject).includes(fixtureKey));


  const ui = id => page.locator('#part-materials-' + id);
  async function generate() {
    await ui('quote').click();
    await ui('start').waitFor();
    await ui('start').click();
    await ui('review-title').waitFor();
  }

  await page.locator('#ai-part-materials-preview').click();
  await ui('body').click();
  const bodyChoices = ui('targets').getByRole('checkbox');
  for (const option of await bodyChoices.all()) await option.uncheck();
  await ui('targets').getByRole('checkbox', { name: '胴体', exact: true }).check();
  await ui('targets').getByRole('checkbox', { name: '衣服', exact: true }).check();
  await ui('prompt-settings').locator('summary').click();
  await ui('extra').fill('合成素材で位置を保つ');
  const quoted = page.waitForRequest(request => request.url().endsWith('/part-materials/quote'));
  await generate();
  assert.ok((await quoted).postDataJSON().targets.every(target => target.prompt.includes('合成素材で位置を保つ')));
  await ui('list').getByRole('checkbox', { name: '衣服' }).waitFor();
  await ui('select-all').click();
  await ui('adopt').click();
  await ui('review-title').getByText('身体パーツを2枚追加しました', { exact: true }).waitFor();

  await ui('continue-hair').click();
  await ui('preset').selectOption('simple');
  await ui('hair-details').locator('summary').click();
  await ui('hair-rows').locator('input[type="number"]').first().fill('2');
  await generate();
  await ui('list').getByRole('checkbox', { name: '前髪 2', exact: true }).waitFor();
  await ui('close').click();
  const beforeReuse = counts.length;
  await page.locator('#select-recent-parts').click();
  await ui('list').getByRole('checkbox', { name: '前髪 2', exact: true }).waitFor();
  assert.equal(counts.length, beforeReuse);
  await ui('select-all').click();
  await ui('adopt').click();
  await ui('review-title').getByText('素材を3枚追加しました', { exact: true }).waitFor();

  await ui('complete-parts').click();
  await ui('complete-list').waitFor();
  for (const option of await ui('complete-list').getByRole('checkbox').all()) await option.uncheck();
  await ui('complete-list').getByRole('checkbox').first().check();
  await generate();
  await ui('select-all').waitFor();
  assert.equal(completionInputs.length, 1);
  await ui('close').click();

  await page.locator('#save').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
  const savedText = await page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    return (await (await directory.getFileHandle('parts.rigproject')).getFile()).text();
  });
  const roundTrip = JSON.parse(savedText);
  assert.ok(roundTrip.present.parts.some(item => item.material?.partId === 'body-7'));
  assert.ok(roundTrip.present.parts.some(item => item.material?.partId === 'hair-1' && item.material.splitIndex === 2));
  assert.ok(!savedText.includes(fixtureKey));
  await page.locator('#project-file').setInputFiles({ name: 'round-trip.rigproject', mimeType: 'application/json',
    buffer: Buffer.from(savedText) });
  await page.locator('#status').filter({ hasText: 'プロジェクトを開きました。' }).waitFor();
  await page.locator('#select-recent-parts').click();
  await ui('select-all').waitFor();
  assert.equal(counts.length, beforeReuse + 1);
  await ui('close').click();

  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  const download = page.waitForEvent('download');
  await page.locator('#export').click();
  const artifact = await download;
  const runtime = JSON.parse(await readFile(await artifact.path(), 'utf8'));
  assert.equal(runtime.version, 1);
  assert.equal(runtime.character.parts.length, roundTrip.present.parts.length);
  assert.ok(!JSON.stringify(runtime).includes(fixtureKey));
  assert.ok(!JSON.stringify(runtime).includes('inputSha256'));
  await writeFile(new URL('r1-runtime.rigpreview', evidence), JSON.stringify(runtime));

  await page.locator('#ai-part-materials-preview').click();
  await ui('individual').click();
  await choices.getByRole('checkbox', { name: '左目', exact: true }).check();
  const repairSettings = ui('targets').locator('.part-materials-target').filter({ hasText: '左目' });
  await repairSettings.getByLabel('画像の作り方', { exact: true }).selectOption('repair');
  const binary = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < binary.length; i += 4) {
    binary[i] = binary[i + 1] = binary[i + 2] = i < binary.length / 2 ? 255 : 0;
    binary[i + 3] = 255;
  }
  await ui('mask').setInputFiles({ name: '補完範囲.png', mimeType: 'image/png',
    buffer: encodePngRgba({ width: 96, height: 96, data: binary }) });
  await generate();
  await ui('list').getByRole('checkbox', { name: '左目', exact: true }).waitFor();
  assert.equal(maskCalls, 1);
  await ui('close').click();

  const webp = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    canvas.getContext('2d').fillRect(2, 2, 8, 8);
    return canvas.toDataURL('image/webp').split(',')[1];
  });
  await page.locator('#parts-file').setInputFiles({ name: '透明.webp', mimeType: 'image/webp', buffer: Buffer.from(webp, 'base64') });
  await page.locator('#layers').getByRole('button', { name: '透明', exact: true }).waitFor();
  let scopedRepair = false;
  if (process.argv.includes('--scoped-repair')) {
    const raw = encodePngRgba(fixture(512, 512, [25, 140, 180]));
    const source = checkedPng(raw.toString('base64'));
    const before = counts.length;
    await page.evaluate(async ({ data, hash }) => {
      const { createPartMaterialDialog } = await import('/editorPartGeneration.mjs');
      const asset = { name: '試験素材.png', width: 512, height: 512, mime: 'image/png', data, sha256: hash };
      const current = { id: 'project-' + crypto.randomUUID(), original: asset, canvas: { width: 512, height: 512 }, hasParts: true, hasBones: true };
      const dialog = createPartMaterialDialog({ current: () => current, isRepairCurrent: () => true,
        async adoptRepair(scope, candidate) {
          window.r4MockAdopted = scope.id === candidate.repairSource?.id && scope.asset.sha256 === candidate.repairSource.sha256;
          return window.r4MockAdopted;
        } });
      const values = new Uint8Array(512 * 512);
      values[4] = 255;
      await dialog.openRepair({ id: 'part-' + crypto.randomUUID(), name: '左手の補完試験', partId: 'body-3', asset },
        { width: 512, height: 512, values });
    }, { data: raw.toString('base64'), hash: source.sha256 });
    await ui('scoped-repair').getByRole('img').waitFor();
    await ui('quote').click();
    await ui('start').waitFor();
    assert.match(await ui('price').textContent(), /選んだパーツ画像、表示した補完範囲/);
    assert.equal(counts.length, before);
    await ui('start').click();
    await ui('list').getByRole('checkbox', { name: '左手の補完試験', exact: true }).check();
    await ui('adopt').click();
    await page.waitForFunction(() => window.r4MockAdopted === true);
    assert.equal(counts.length, before + 1);
    scopedRepair = true;
  }
  assert.deepEqual(errors, []);
  assert.equal(page.context().pages().length, 1);
  console.log(JSON.stringify({ chrome: browser.version(), sameTab: true, mockImageCalls: counts.length,
    bodyHairClothes: true, priceApproval: true, individualRetry: true, splitWithUndoRedo: true,
    scopedReuse: true, completion: true, scopedRepair, maskCalls, savedAndOpened: true, pngPsdWebp: true, flutterExport: true,
    evidence: fileURLToPath(evidence) }));
} finally {
  await browser?.close();
  await server.close();
  await rm(temp, { recursive: true, force: true });
}
