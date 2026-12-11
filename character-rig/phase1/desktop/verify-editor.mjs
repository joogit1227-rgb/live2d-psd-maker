import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = new URL('../../../.still2rig-psd/phase2a-test/', import.meta.url);
await mkdir(out, { recursive: true });
const outPath = name => fileURLToPath(new URL(name, out));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null } });
let browser;
try {
  await server.listen(0);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1260, height: 820 } });
  const session = await browser.newBrowserCDPSession();
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory())
      .getFileHandle('editor-test.rigproject', { create: true });
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('editor-test.rigproject')];
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html');
  await page.locator('canvas').waitFor();
  const click = id => page.locator('#' + id).click();
  const value = name => page.locator('#part-fields [name="' + name + '"]').inputValue();
  const field = name => page.locator('#part-fields [name="' + name + '"]');
  async function set(name, value) { await field(name).fill(String(value)); await field(name).blur(); }
  const status = text => page.waitForFunction(value => document.querySelector('#status').textContent.includes(value), text);
  const stored = async () => {
    const text = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      return (await (await root.getFileHandle('editor-test.rigproject')).getFile()).text();
    });
    return { data: JSON.parse(text), bytes: Buffer.byteLength(text) };
  };
  async function runtime(name) {
    const downloaded = page.waitForEvent('download');
    await click('export');
    await (await downloaded).saveAs(outPath(name));
  }
  function png(size, shade, solid = false) {
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < data.length; i += 4) {
      const x = (i / 4) % size, y = Math.floor(i / (4 * size));
      data[i] = solid ? 224 : (x + shade * 29) % 256;
      data[i + 1] = solid ? 119 : (y + shade * 47) % 256;
      data[i + 2] = solid ? 48 : (x * y + shade) % 256;
      data[i + 3] = x > size / 16 && y > size / 16 ? 255 : 0;
    }
    return encodePngRgba({ width: size, height: size, data });
  }
  async function memory() {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const ids = processInfo.map(process => process.id).filter(Number.isInteger);
    const command = '$p = @(Get-Process -Id ' + ids.join(',') +
      ' -ErrorAction SilentlyContinue); ($p | Measure-Object WorkingSet64 -Sum).Sum';
    return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim()) / 2 ** 20;
  }
  const original = { name: '原画.png', mimeType: 'image/png', buffer: png(320, 5) };
  const webp = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 36;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#238ac6';
    ctx.fillRect(2, 3, 22, 23);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.locator('#original-file').setInputFiles(original);
  await status('原画を読み込みました');
  await page.locator('#parts-file').setInputFiles([
    { name: 'しっぽ.png', mimeType: 'image/png', buffer: png(72, 4, true) },
    { name: '耳.webp', mimeType: 'image/webp', buffer: Buffer.from(webp) },
  ]);
  await status('2枚のパーツ');
  await click('group');
  await page.getByRole('button', { name: '耳', exact: true }).click();
  await field('groupId').selectOption({ label: 'グループ 1' });
  assert.equal(await page.locator('#layers .child').count(), 1);
  await field('groupId').selectOption('');
  const workspace = await page.locator('canvas').boundingBox();
  await click('actual');
  const start = [workspace.x + workspace.width / 2 + 9, workspace.y + workspace.height / 2 + 8];
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0] + 9, start[1] - 6, { steps: 5 });
  await page.mouse.up();
  assert.equal(Number(await value('x')), 169);
  assert.equal(Number(await value('y')), 154);
  await click('undo');
  assert.equal(Number(await value('x')), 160);
  await click('redo');
  assert.equal(Number(await value('x')), 169);
  async function drag(from, to) {
    const client = ([x, y]) => [workspace.x + workspace.width / 2 + x - 160,
      workspace.y + workspace.height / 2 + y - 160];
    await page.mouse.move(...client(from));
    await page.mouse.down();
    await page.mouse.move(...client(to), { steps: 4 });
    await page.mouse.up();
  }
  await drag([169, 112], [211, 154]);
  assert.ok(Math.abs(Number(await value('rotationDeg')) - 90) < 0.02);
  await click('undo');
  await drag([187, 172], [196, 181]);
  assert.ok(Math.abs(Number(await value('scaleX')) - 1.5) < 0.02);
  await click('undo');
  await set('x', 115);
  await set('y', 120);
  await set('rotationDeg', 90);
  await set('scaleX', 2);
  await set('scaleY', 1.5);
  await field('flipX').check();
  await set('opacity', 65);
  await click('save');
  await status('保存しました');
  const before = await stored();
  const selected = before.data.present.parts.at(-1).id;
  await set('pivotX', 4);
  await click('save');
  await status('保存しました');
  const after = await stored();
  const affine = part => [part.x + part.pivotY * part.transform.scaleY, part.y + part.pivotX * part.transform.scaleX];
  assert.deepEqual(affine(before.data.present.parts.at(-1)), affine(after.data.present.parts.at(-1)));
  await page.locator('#original-layer').selectOption('front');
  await click('down');
  await click('delete');
  await click('undo');
  await page.getByRole('button', { name: '耳', exact: true }).click();
  assert.equal(await value('rotationDeg'), '90');
  await click('redo');
  assert.equal(await page.getByRole('button', { name: '耳', exact: true }).count(), 0);
  await click('undo');
  await page.getByRole('button', { name: '耳', exact: true }).click();
  await field('locked').check();
  assert.ok(await field('rotationDeg').isDisabled());
  await field('locked').uncheck();
  await click('actual');
  const canvasBox = await page.locator('canvas').boundingBox();
  const center = [canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2];
  await runtime('first.rigpreview');
  await page.mouse.move(...center);
  await page.mouse.wheel(0, -220);
  await page.waitForFunction(() => document.querySelector('#zoom').value !== '100％');
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(center[0] + 75, center[1] + 30);
  await page.mouse.up();
  await page.keyboard.up('Space');
  await runtime('first-panned.rigpreview');
  const { readFile } = await import('node:fs/promises');
  assert.deepEqual(await readFile(outPath('first.rigpreview')), await readFile(outPath('first-panned.rigpreview')));
  await click('fit');
  await page.screenshot({ path: outPath('editor.png') });
  await click('save');
  await status('保存しました');
  const saved = await stored();
  assert.equal(saved.data.present.parts.find(part => part.id === selected).name, '耳');
  await set('name', '未保存の名前');
  const warning = page.waitForEvent('dialog');
  const leaving = page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  const exitDialog = await warning;
  assert.equal(exitDialog.type(), 'beforeunload');
  await exitDialog.dismiss();
  await leaving;
  await click('new');
  await page.getByRole('button', { name: 'キャンセル', exact: true }).click();
  assert.equal(await value('name'), '未保存の名前');
  await click('open');
  await page.getByRole('button', { name: '変更を破棄', exact: true }).click();
  await status('プロジェクトを開きました');
  assert.deepEqual(await stored(), saved);
  await page.getByRole('button', { name: '耳', exact: true }).click();
  assert.equal(await value('scaleX'), '2');

  // Exercise cancelling a real FileSystemWritableFileStream after it has accepted bytes.
  assert.equal(await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle('editor-test.rigproject');
    const prior = await (await file.getFile()).text();
    const writer = await file.createWritable();
    await writer.write('incomplete transaction');
    await writer.abort();
    return await (await file.getFile()).text() === prior;
  }), true);

  await click('new');
  const loads = Array.from({ length: 30 }, (_, index) => ({
    name: '素材-' + index + '.png', mimeType: 'image/png', buffer: png(256, index),
  }));
  const idleMemory = await memory();
  await page.locator('#parts-file').setInputFiles(loads);
  await status('30枚のパーツ');
  const loadedMemory = await memory();
  await click('save');
  await status('保存しました');
  const load = await stored();
  for (let index = 0; index < 35; index++) await set('x', 300 + index);
  const editingMemory = await memory();
  await click('save');
  const savingMemorySample = await memory();
  await status('保存しました');
  const edited = await stored();
  assert.equal(edited.data.past.length - load.data.past.length, 35);
  assert.deepEqual(edited.data.assets, load.data.assets);
  assert.ok(edited.bytes > load.bytes);
  await click('delete');
  await click('undo');
  await page.getByRole('button', { name: '素材-29', exact: true }).click();
  assert.equal(await value('x'), '334');
  await click('redo');
  assert.equal(await page.getByRole('button', { name: '素材-29', exact: true }).count(), 0);
  await click('undo');
  await runtime('second.rigpreview');
  await click('save');
  await status('保存しました');
  await click('open');
  await status('プロジェクトを開きました');
  assert.equal(await page.locator('#layers button').count(), 30);
  const reopenedMemory = await memory();
  const result = { firstProjectBytes: saved.bytes, loadProjectBytes: load.bytes,
    editedProjectBytes: edited.bytes, extraHistoryEntries: 35, assets: 30,
    memoryMiB: { idleMemory, loadedMemory, editingMemory, savingMemorySample, reopenedMemory } };
  assert.deepEqual(issues, []);
  await writeFile(outPath('browser-result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
