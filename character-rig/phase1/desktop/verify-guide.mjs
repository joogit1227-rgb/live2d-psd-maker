import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const evidence = new URL('../../../.still2rig-psd/rig-ui-research/', import.meta.url);
await mkdir(evidence, { recursive: true });
const out = name => fileURLToPath(new URL(name, evidence));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let browser;

const size = 160;
const original = { name: '合成原画.png', mimeType: 'image/png',
  buffer: encodePngRgba({ width: size, height: size, data: new Uint8Array(size * size * 4).fill(220) }) };

async function open(available = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const context = page.context(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  context.on('page', tab => tab.on('pageerror', error => errors.push(error.message)));
  await context.addInitScript(() => {
    window.showOpenFilePicker = undefined;
    window.saveRequests = 0;
    window.showSaveFilePicker = async () => {
      window.saveRequests++;
      return (await navigator.storage.getDirectory()).getFileHandle('guide.rigproject', { create: true });
    };
  });
  await context.route('**/api/character-rig/pose', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { available } }) : route.fulfill({ status: 503, json: { status: 'unavailable' } }));
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html?measure');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('原画やパーツを取り込めます'));
  return controls(page, errors);
}

function controls(page, errors) {
  return {
    page, errors,
    task: key => page.locator('[data-work-task="' + key + '"]').click(),
    act: key => page.locator('[data-work-action="' + key + '"]').click(),
    status: text => page.waitForFunction(value => document.querySelector('#work-state').textContent.includes(value), text),
    message: text => page.waitForFunction(value => document.querySelector('#status').textContent.includes(value), text),
    async save() {
      await page.locator('#save').click();
      await page.waitForFunction(() => !document.querySelector('#save').disabled &&
        document.querySelector('#status').textContent.includes('保存しました'));
      return page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        return JSON.parse(await (await (await root.getFileHandle('guide.rigproject')).getFile()).text());
      });
    },
  };
}

async function openSampleFrom(page) {
  const opened = page.context().waitForEvent('page');
  await page.locator('#work-sample').click();
  const sample = await opened;
  await sample.waitForFunction(() => document.querySelector('#status')?.textContent.includes('設定済みサンプルを開きました'));
  assert.match(await sample.title(), /設定済みサンプル/);
  assert.equal(await sample.locator('#dirty').textContent(), '');
  assert.equal(await sample.locator('#layers button').count(), 11);
  assert.equal(await sample.evaluate(() => window.opener), null);
  return sample;
}

async function checkPracticeStep(page, selector, hint) {
  const target = page.locator(selector);
  assert.equal(await target.getAttribute('data-work-next'), 'practice');
  assert.equal(await page.locator('#work-guide [data-work-next]').count(), 1);
  assert.match(await page.locator('#work-help').textContent(), hint);
  assert.equal(await target.evaluate(node => getComputedStyle(node).animationName), 'work-next-pulse');
  assert.match(await target.evaluate(node => getComputedStyle(node).backgroundColor), /^rgb\((170, 36, 44|137, 30, 37)\)$/);
}

async function checkNextButton(page, selector) {
  const target = page.locator(selector);
  assert.equal(await target.getAttribute('data-work-next'), 'action');
  assert.equal(await page.locator('[data-work-next]').count(), 1);
  assert.equal(await target.evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(170, 36, 44)');
}

async function fromOriginal() {
  const { page, errors, task, act, status, message, save } = await open();
  assert.equal(await page.locator('#work-tasks button').count(), 9);
  assert.equal(await page.locator('#work-tasks small').filter({ hasText: '提供予定' }).count(), 3);
  await task('bones');
  await checkNextButton(page, '#human-template');
  assert.equal(await page.locator('#bone-tree button').count(), 0);
  await task('physics');
  await status('提供予定');
  assert.equal(await page.locator('#work-actions button').count(), 0);
  await task('mesh');
  await status('前提不足');
  await act('materials');
  await page.locator('#auto-rig-original').uncheck();
  await page.locator('#original-file').setInputFiles(original);
  await status('下絵のみ');
  await checkNextButton(page, '[data-mode="polygon"]');
  assert.equal(await page.locator('#dirty').textContent(), '未保存');
  const sample = await openSampleFrom(page);
  assert.equal(await page.locator('#unsaved').isVisible(), false);
  assert.equal(await page.evaluate(() => window.saveRequests), 0);
  assert.equal(await page.locator('#dirty').textContent(), '未保存');
  assert.equal(await page.locator('#layers button').count(), 0);
  assert.equal(await page.locator('#undo').isEnabled(), true);
  await sample.close();
  await status('下絵のみ');
  await page.locator('[data-mode="polygon"]').click();
  assert.equal(await page.locator('[data-work-next]').count(), 0);
  await page.locator('#actual').click();
  const box = await page.locator('canvas').boundingBox();
  for (const [x, y] of [[20, 20], [130, 20], [130, 130], [20, 130]]) {
    await page.mouse.click(box.x + (box.width - size) / 2 + x, box.y + (box.height - size) / 2 + y);
  }
  await checkNextButton(page, '#close-outline');
  await page.locator('#close-outline').click();
  await checkNextButton(page, '#accept-outline');
  await page.locator('#accept-outline').click();
  await message('切り抜いたパーツを追加');
  await act('return');
  await status('前提不足');
  await act('bones');
  assert.equal(await page.locator('[data-work-action="auto-fit-human"]').count(), 0);
  await act('human-template');
  await status('20本');
  await act('binding');
  await page.locator('#bone-tree').getByRole('button', { name: '左上腕', exact: true }).click();
  await checkNextButton(page, '#bind-parts');
  await act('bind-parts');
  await status('1枚設定済み');
  await task('mesh');
  await act('rigid-part');
  await status('選択パーツは対象外');
  const previous = await save();
  assert.equal(previous.present.parts[0].guideRigid, true);
  await page.locator('#project-file').setInputFiles({ name: 'guide.rigproject', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(previous)) });
  await message('プロジェクトを開きました');
  await task('mesh');
  await page.locator('#layers button').first().click();
  await status('選択パーツは対象外');
  await act('include-mesh');
  await act('mesh-create');
  await status('格子作成済み');
  await act('mesh-weights');
  await page.locator('#mesh-bone-1').selectOption({ label: '左前腕' });
  await act('mesh-gradient');
  await status('に配分済み');
  await page.locator('#undo').click();
  await status('格子作成済み');
  await page.locator('#redo').click();
  await status('に配分済み');
  assert.deepEqual(errors, []);
  await page.close();
}

async function productionOverview() {
  const { page, errors, act, message, save } = await open();
  const overview = page.locator('#open-production-guide');
  const dialog = page.locator('#production-guide');
  const next = dialog.locator('#production-next-name');
  const start = dialog.locator('#production-next-action');
  const close = dialog.getByRole('button', { name: '閉じる', exact: true });
  const stage = id => dialog.locator('[data-production-stage="' + id + '"]');
  const state = id => stage(id).locator('[data-production-state]').textContent();
  assert.equal(await overview.textContent(), '制作全体の流れ');
  await overview.click();
  assert.equal(await next.textContent(), '原画・素材取り込み');
  for (const id of ['hair', 'expression', 'motion']) {
    assert.match(await stage(id).textContent(), /提供予定/);
    assert.equal(await stage(id).getByRole('button').count(), 0);
  }
  assert.equal(await stage('binding').getByRole('button').textContent(), '原画・素材取り込みへ');
  await close.click();
  assert.equal(await page.locator('#dirty').textContent(), '');

  await page.locator('#auto-rig-original').uncheck();
  await page.locator('#original-file').setInputFiles(original);
  await message('原画を読み込みました');
  await page.locator('[data-rig-mode="bones"]').click();
  await page.locator('#human-template').click();
  await overview.click();
  assert.equal(await state('materials'), '設定済み');
  assert.equal(await state('bones'), '設定済み');
  assert.equal(await state('parts'), '未設定');
  assert.equal(await next.textContent(), 'パーツ作成');
  await page.screenshot({ path: out('production-guide.png') });
  await stage('parts').locator('summary').click();
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('[data-production-stage="parts"] img')];
    return images.length === 2 && images.every(image => image.naturalWidth > 0);
  });
  await start.click();
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await page.locator('[data-mode="polygon"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#cut-source').inputValue(), 'original');
  assert.equal(await page.evaluate(() => window.saveRequests), 0);

  await page.locator('#actual').click();
  const box = await page.locator('canvas').boundingBox();
  for (const [x, y] of [[20, 20], [80, 20], [80, 100], [20, 100]]) {
    await page.mouse.click(box.x + (box.width - size) / 2 + x, box.y + (box.height - size) / 2 + y);
  }
  await act('close-outline');
  await act('accept-outline');
  await message('切り抜いたパーツを追加');
  await overview.click();
  assert.equal(await state('parts'), '設定済み');
  assert.equal(await next.textContent(), 'パーツとボーンの割り当て');
  await dialog.locator('#production-goal').selectOption('still');
  assert.equal(await next.textContent(), 'Flutter用書き出し');
  assert.match(await stage('bones').textContent(), /任意/);
  await dialog.locator('#production-goal').selectOption('rig');
  await start.click();
  await page.locator('#bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
  await act('bind-parts');
  await overview.click();
  assert.equal(await state('binding'), '設定済み');
  assert.equal(await next.textContent(), 'ポーズ作成');
  await close.click();
  await page.locator('#undo').click();
  await overview.click();
  assert.equal(await next.textContent(), 'パーツとボーンの割り当て');
  await close.click();
  await page.locator('#redo').click();
  const saved = await save();
  await page.locator('#project-file').setInputFiles({ name: 'guide.rigproject', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(saved)) });
  await message('プロジェクトを開きました');
  await page.setViewportSize({ width: 800, height: 900 });
  const button = await overview.boundingBox();
  assert.ok(button && button.x >= 0 && button.x + button.width <= 800, JSON.stringify(button));
  await overview.click();
  assert.equal(await state('binding'), '設定済み');
  assert.equal(await next.textContent(), 'ポーズ作成');
  assert.deepEqual(errors, []);
  await page.context().close();
}

async function automaticFallback() {
  const { page, errors, task, act, message } = await open(true);
  await page.locator('#auto-rig-original').uncheck();
  await page.locator('#original-file').setInputFiles(original);
  await message('原画を読み込みました');
  await task('bones');
  assert.equal(await page.locator('.work-primary').getAttribute('data-work-action'), 'auto-fit-human');
  await act('auto-fit-human');
  await message('自動配置を利用できません');
  assert.equal(await page.locator('.work-primary').getAttribute('data-work-action'), 'fit-human-template');
  assert.deepEqual(errors, []);
  await page.close();
}

async function sample() {
  const start = await open(true);
  await checkPracticeStep(start.page, '[data-work-task="materials"]', /1\/3.*素材・パーツ編集/);
  await start.task('materials');
  await checkPracticeStep(start.page, '#work-sample', /2\/3.*設定済みサンプルを開く/);
  await start.page.screenshot({ path: out('work-guide-practice.png') });
  const { page, errors, task, act, status, save } = controls(await openSampleFrom(start.page), start.errors);
  await checkPracticeStep(page, '[data-work-task="pose"]', /3\/3.*IK・ポーズ設定/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('[data-work-task="pose"]').evaluate(node => getComputedStyle(node).animationName), 'none');
  assert.equal(await page.locator('[data-work-task="pose"]').getAttribute('data-work-next'), 'practice');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await task('pose');
  await status('IK 4か所・ポーズ 3件');
  await checkPracticeStep(page, '[data-work-action="start-ik"]', /手足を動かす/);
  await act('start-ik');
  assert.equal(await page.locator('#work-guide [data-work-next="practice"]').count(), 0);
  await page.locator('#ik-guides').check();
  await page.locator('#ik-contact-both').click();
  const canvas = page.locator('canvas');
  const handles = async () => JSON.parse(await canvas.getAttribute('data-ik-handles'));
  const before = await handles(), waist = before.find(handle => handle.key === 'pelvis');
  const rect = await canvas.boundingBox();
  await page.mouse.move(rect.x + waist.screen[0], rect.y + waist.screen[1]);
  await page.mouse.down();
  await page.mouse.move(rect.x + waist.screen[0], rect.y + waist.screen[1] + 20, { steps: 8 });
  await page.mouse.up();
  const after = await handles();
  assert.ok(after.find(handle => handle.key === 'pelvis').point[1] > waist.point[1]);
  for (const pin of before.filter(handle => handle.pinned)) {
    const pinned = after.find(handle => handle.key === pin.key);
    assert.ok(Math.hypot(pinned.point[0] - pin.point[0], pinned.point[1] - pin.point[1]) < 1e-6);
  }
  await page.locator('#ik-unpin-all').click();
  await task('bones');
  await page.locator('#bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.querySelector('#work-notices').textContent.includes('合わない保存ポーズ'));
  await page.locator('#undo').click();
  await page.waitForFunction(() => !document.querySelector('#work-notices').textContent.includes('合わない保存ポーズ'));
  await task('bones');
  await page.locator('#bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#remove-bone').click();
  await page.waitForFunction(() => document.querySelector('#work-notices').textContent.includes('左腕のメッシュで使用中'));
  await page.locator('#work-notices').getByRole('button', { name: 'メッシュ・ウェイト設定へ', exact: true }).click();
  await status('左腕に配分済み');
  await task('pose');
  await act('saved-poses');
  await page.locator('#pose-saved-list').selectOption('practice-pose-1');
  await page.locator('#pose-apply-saved').click();
  const project = await save();
  assert.equal(Object.keys(project.meshRecords).length, 4);
  assert.equal(project.present.savedPoses.length, 3);
  assert.ok(project.present.trialPose.some(pose => pose.rotationDeg === -58));
  await task('export');
  const waiting = page.waitForEvent('download');
  await act('export');
  const download = await waiting;
  assert.ok(download.suggestedFilename().endsWith('.rigpreview'));
  await status('現内容の出力を開始済み');
  await task('pose');
  await page.locator('#reset-pose').click();
  await task('export');
  await status('書き出し可');
  await page.locator('#undo').click();
  await status('現内容の出力を開始済み');
  await task('pose');
  await act('start-ik');
  await page.screenshot({ path: out('work-guide-sample.png') });
  await page.locator('#ik-contact-both').click();
  const pinnedBefore = await handles();
  const secondSample = await openSampleFrom(page);
  assert.equal(await page.locator('#unsaved').isVisible(), false);
  assert.equal(await page.locator('#dirty').textContent(), '未保存');
  assert.deepEqual(await handles(), pinnedBefore);
  await secondSample.close();
  await page.setViewportSize({ width: 800, height: 900 });
  const sampleButton = await page.locator('#work-sample').boundingBox();
  assert.ok(sampleButton && sampleButton.x + sampleButton.width <= 800, JSON.stringify(sampleButton));
  assert.deepEqual(errors, []);
  await start.page.context().close();
}

try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome' });
  await fromOriginal();
  await productionOverview();
  await automaticFallback();
  await sample();
  const report = { chrome: browser.version(), originalToMesh: true, sample: true,
    waistWithGuides: true, optionalPartRoundTrip: true, editUndo: true, exportState: true,
    automaticFallback: true, meshReferenceWarning: true, sampleOpensWithoutSaving: true,
    visiblePracticeSteps: true, reducedMotion: true, productionOverview: true };
  await writeFile(out('work-guide-results.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  await server.close();
}
