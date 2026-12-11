import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba, readPngRgba } from '../../../src/psd.mjs';
import { readRuntime } from '../../phase2a/stage-runtime.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = new URL('../../../.still2rig-psd/phase3a-qa/', import.meta.url);
await mkdir(data, { recursive: true });
const output = name => fileURLToPath(new URL(name, data));
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
const perf = process.argv.includes('--performance');
const soak = process.argv.find(arg => arg.startsWith('--soak-ms='));
const soakMs = soak ? Number(soak.split('=')[1]) : 15 * 60_000;
let browser;

function synthetic(size) {
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      pixels[i] = x < size / 2 ? 23 : 195;
      pixels[i + 1] = y < size / 2 ? 130 : 86;
      pixels[i + 2] = y < size / 3 ? 197 : 44;
      pixels[i + 3] = x < 8 || y < 8 ? 0 : y < size / 2 ? 153 : 255;
    }
  }
  return encodePngRgba({ width: size, height: size, data: pixels });
}

async function start() {
  await server.listen(0);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1320, height: 870 } });
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('qa.rigproject', { create: true });
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('qa.rigproject')];
    window.samples = [];
    document.addEventListener('rig-tool-timing', event => window.samples.push(event.detail));
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html?measure');
  await page.locator('canvas').waitFor();
  return page;
}

function controls(page) {
  const click = id => page.locator('#' + id).click();
  const mode = id => page.locator('[data-mode="' + id + '"]').click();
  const status = value => page.waitForFunction(text => document.querySelector('#status').textContent.includes(text), value);
  const stored = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await (await root.getFileHandle('qa.rigproject')).getFile();
    return { bytes: file.size, project: JSON.parse(await file.text()) };
  });
  async function save() {
    await click('save');
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    return stored();
  }
  async function value(name, value) {
    const field = page.locator('#part-fields [name="' + name + '"]');
    await field.fill(String(value)); await field.blur();
  }
  async function runtime(name) {
    const download = page.waitForEvent('download');
    await click('export');
    await (await download).saveAs(output(name));
  }
  async function coords(size, fit = false) {
    const box = await page.locator('canvas').boundingBox();
    const zoom = fit ? Math.min((box.width - 36) / size, (box.height - 36) / size, 8) : 1;
    return point => [box.x + (box.width - size * zoom) / 2 + point[0] * zoom,
      box.y + (box.height - size * zoom) / 2 + point[1] * zoom];
  }
  return { click, mode, status, save, value, runtime, coords };
}

function canvasPoint(part, [u, v]) {
  const theta = part.transform.rotationDeg * Math.PI / 180;
  const x = (u - part.pivotX) * part.transform.scaleX * (part.transform.flipX ? -1 : 1);
  const y = (v - part.pivotY) * part.transform.scaleY;
  return [part.x + x * Math.cos(theta) - y * Math.sin(theta), part.y + x * Math.sin(theta) + y * Math.cos(theta)];
}

function localPoint(part, x, y) {
  const theta = -part.transform.rotationDeg * Math.PI / 180;
  const dx = x - part.x, dy = y - part.y;
  return [(dx * Math.cos(theta) - dy * Math.sin(theta)) / (part.transform.flipX ? -part.transform.scaleX : part.transform.scaleX) + part.pivotX,
    (dx * Math.sin(theta) + dy * Math.cos(theta)) / part.transform.scaleY + part.pivotY];
}

async function verifyRuntime(parent, result) {
  const before = await readRuntime(output(parent));
  const after = await readRuntime(output(result));
  const source = before.character.parts[0];
  assert.equal(after.character.parts.length, 2);
  const renders = [];
  for (const data of [before, after]) {
    const layers = [];
    for (const part of data.character.parts) {
      const image = data.character.assets.find(asset => asset.id === part.assetId);
      const path = output(part.id + '.png');
      await writeFile(path, data.images.get(image.path));
      const rgba = readPngRgba(path);
      layers.push({ part, rgba });
    }
    renders.push(layers);
  }
  let samples = 0, half = 0, rotated = 0;
  function compare(world) {
    const colors = renders.map(layers => layers.map(({ part, rgba }) => {
      const [u, v] = localPoint(part, ...world).map(Math.floor);
      if (u < 0 || v < 0 || u >= rgba.width || v >= rgba.height) return null;
      const i = (v * rgba.width + u) * 4;
      return rgba.data[i + 3] ? [...rgba.data.subarray(i, i + 4)] : null;
    }).filter(Boolean));
    assert.deepEqual(colors[0], colors[1]);
    if (colors[0][0]) {
      samples++;
      if (colors[0][0][3] < 255) half++;
      return true;
    }
    return false;
  }
  for (let y = 0; y < renders[0][0].rgba.height; y++) {
    for (let x = 0; x < renders[0][0].rgba.width; x++) compare(canvasPoint(source, [x + 0.5, y + 0.5]));
  }
  for (let y = 0.5; y < 256; y += 1) {
    for (let x = 0.5; x < 256; x += 1) {
      const local = localPoint(source, x, y);
      if (local.some(value => Math.abs(value - Math.round(value)) < 1e-7)) continue;
      if (compare([x, y])) rotated++;
    }
  }
  assert.ok(samples > 1000 && half > 1000 && rotated > 1000);
  return { samples, half, rotated };
}

async function functional(page) {
  const c = controls(page);
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  await page.locator('#original-file').setInputFiles({ name: '半透明原画.png', mimeType: 'image/png', buffer: synthetic(256) });
  await c.status('原画を読み込みました');
  const v1 = await c.save();
  assert.equal(v1.project.version, 1);
  await c.click('open');
  await c.status('プロジェクトを開きました');
  await c.click('actual');
  const screen = await c.coords(256);
  const originalView = await page.locator('canvas').screenshot();
  const center = screen([128, 128]);
  await page.mouse.move(...center);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(center[0] + 40, center[1] - 15);
  await page.mouse.up();
  await page.keyboard.up('Space');
  assert.notDeepEqual(await page.locator('canvas').screenshot(), originalView);
  await c.click('actual');
  await c.mode('polygon');
  await page.locator('#cut-name').fill('上腕');
  for (const point of [[30, 35], [225, 35], [225, 221], [30, 221]]) await page.mouse.click(...screen(point));
  assert.ok(await page.locator('#save').isDisabled());
  await c.mode('mask');
  assert.equal(await page.locator('[data-mode="polygon"]').getAttribute('aria-pressed'), 'true');
  await c.click('close-outline');
  await c.click('accept-outline');
  await c.status('切り抜いた');
  await c.mode('place');
  await page.locator('#original-visible').uncheck();
  await c.value('pivotX', 128);
  await c.value('pivotY', 128);
  await c.value('rotationDeg', 29);
  await c.value('scaleX', 1.21);
  await c.value('scaleY', 0.76);
  await page.locator('#part-fields [name="flipX"]').check();
  const savedParent = (await c.save()).project.present.parts[0];
  await c.runtime('parent.rigpreview');
  await page.mouse.click(...screen([-80, -80]));
  await page.locator('canvas').screenshot({ path: output('before.png') });
  await page.getByRole('button', { name: '上腕', exact: true }).click();
  await c.mode('polygon');
  await page.locator('#cut-source').selectOption('part');
  for (const point of [[21, 23], [128, 23], [128, 246], [21, 246]]) {
    await page.mouse.click(...screen(canvasPoint(savedParent, point)));
  }
  await c.click('close-outline');
  await c.click('split-outline');
  await c.status('内側と外側に分割');
  await c.mode('place');
  await page.mouse.click(...screen([-80, -80]));
  await page.locator('canvas').screenshot({ path: output('after.png') });
  await c.runtime('split.rigpreview');
  const numeric = await verifyRuntime('parent.rigpreview', 'split.rigpreview');
  const first = readPngRgba(output('before.png')), second = readPngRgba(output('after.png'));
  let maxImageDiff = 0, imageDiffs = 0, interiorDiffs = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    const diff = Math.max(...[0, 1, 2].map(j => Math.abs(first.data[i + j] - second.data[i + j])));
    if (diff > 4) {
      imageDiffs++;
      const [u, v] = localPoint(savedParent, (i / 4) % first.width + 0.5 - (first.width - 256) / 2,
        Math.floor(i / 4 / first.width) + 0.5 - (first.height - 256) / 2);
      const boundary = [30, 128, 225].some(edge => Math.abs(u - edge) <= 1.25) ||
        [35, 221].some(edge => Math.abs(v - edge) <= 1.25);
      if (!boundary) interiorDiffs++;
    }
    maxImageDiff = Math.max(maxImageDiff, diff);
  }
  assert.equal(interiorDiffs, 0, JSON.stringify({ maxImageDiff, imageDiffs, interiorDiffs }));

  const split = await c.save();
  await c.click('undo');
  assert.equal(await page.locator('#layers button').count(), 1);
  assert.deepEqual((await c.save()).project.present.parts, [savedParent]);
  await c.click('redo');
  assert.equal(await page.locator('#layers button').count(), 2);
  const restored = await c.save();
  assert.deepEqual(restored.project.present, split.project.present);
  assert.equal(Object.values(restored.project.assets)[0].sha256, Object.values(v1.project.assets)[0].sha256);
  await page.getByRole('button', { name: /内側$/ }).click();
  await c.mode('polygon');
  await c.click('edit-outline');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#dirty').textContent(), '');
  await c.mode('mask');
  await page.locator('#edit-view').selectOption('overlay');
  await page.locator('#overlay-color').fill('#ff8a2b');
  await page.locator('#brush-action').selectOption('erase');
  const spot = screen(canvasPoint(savedParent, [80, 110]));
  await page.mouse.move(...spot);
  await page.mouse.down();
  await page.mouse.move(spot[0] + 14, spot[1] + 8, { steps: 3 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await page.locator('#dirty').textContent(), '');
  await page.mouse.move(...spot);
  await page.mouse.down();
  await page.mouse.move(spot[0] + 22, spot[1] + 7, { steps: 8 });
  await page.mouse.up();
  const painted = await c.save();
  assert.equal(painted.project.past.length - split.project.past.length, 1);
  assert.ok(Object.keys(painted.project.tiles).length > 0);
  const child = painted.project.present.parts[0];
  const editedMask = painted.project.masks[child.cutout.maskId];
  await c.mode('polygon');
  await c.click('edit-outline');
  const vertex = screen(canvasPoint(savedParent, editedMask.polygon[0]));
  await page.mouse.move(...vertex);
  await page.mouse.down();
  await page.mouse.move(vertex[0] + 7, vertex[1] - 4, { steps: 4 });
  await page.mouse.up();
  await c.click('accept-outline');
  const revised = (await c.save()).project;
  const newMask = revised.masks[revised.present.parts[0].cutout.maskId];
  assert.notDeepEqual(newMask.polygon, editedMask.polygon);
  assert.deepEqual(newMask.overrides, editedMask.overrides);
  assert.deepEqual(newMask.seed, editedMask.seed);
  await c.mode('overlap');
  await c.click('mask-grow');
  await page.locator('#solo-part').check();
  await page.screenshot({ path: output('editor.png') });
  await c.mode('mask');
  await c.click('mask-reset');
  await c.save();
  await c.click('open');
  await c.status('プロジェクトを開きました');
  assert.equal(await page.locator('#layers button').count(), 2);
  assert.deepEqual(issues, []);
  return { ...numeric, maxImageDiff, boundaryImageDiffs: imageDiffs, interiorImageDiffs: interiorDiffs, projectBytes: painted.bytes };
}

async function loadFixture(page, size, count) {
  const module = '/@fs/' + fileURLToPath(new URL('../../phase2a/project.mjs', import.meta.url)).replaceAll('\\', '/');
  const file = synthetic(size).toString('base64');
  await page.evaluate(async ({ module, file, size, count }) => {
    const { newProject, makePart, readImage, editProject, recordMask, newMask, serializeProject, base64ToBytes } = await import(module);
    const asset = await readImage(new File([base64ToBytes(file)], '負荷試験原画.png'));
    const rows = [];
    const step = Math.floor(size / Math.ceil(Math.sqrt(count)));
    for (let i = 0; i < count; i++) {
      const x = (i % 7) * step, y = Math.floor(i / 7) * step;
      const right = Math.min(size, x + step - 8), bottom = Math.min(size, y + step - 8);
      if (x >= right || y >= bottom) throw new Error('Invalid benchmark geometry');
      const points = [[x, y], [right, y], [right, bottom], [x, bottom]];
      rows.push(recordMask(newMask(asset.id, points), { ...makePart(asset, { width: size, height: size }), name: '素材 ' + i }));
    }
    const project = editProject(newProject(), state => {
      state.canvas = { width: size, height: size };
      state.original = { assetId: asset.id, layer: 'back', visible: false, opacity: 1 };
      state.parts = rows.map(row => row.part);
    }, [asset], { masks: Object.assign({}, ...rows.map(row => row.masks)), tiles: {} });
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('qa.rigproject', { create: true });
    const stream = await handle.createWritable();
    await stream.write(serializeProject(project)); await stream.close();
  }, { module, file, size, count });
}

async function memory(session) {
  const { processInfo } = await session.send('SystemInfo.getProcessInfo');
  const ids = processInfo.map(p => p.id).filter(Number.isInteger);
  const command = '$p = @(Get-Process -Id ' + ids.join(',') +
    ' -ErrorAction SilentlyContinue); ($p | Measure-Object WorkingSet64 -Sum).Sum';
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' }).trim()) / 2 ** 20;
}

async function performanceTest(page) {
  const c = controls(page);
  const session = await browser.newBrowserCDPSession();
  const results = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [size, count] of [[1024, 30], [2048, 50]]) {
    const idle = await memory(session);
    await loadFixture(page, size, count);
    let clock = performance.now();
    await c.click('open'); await c.status('プロジェクトを開きました');
    const openingMs = performance.now() - clock;
    const afterLoad = await memory(session);
    const canvas = page.locator('canvas');
    const textures = async () => canvas.evaluate(canvas => ({ source: Number(canvas.dataset.sourceTextures),
      masked: Number(canvas.dataset.maskedTextures), maskedPixels: Number(canvas.dataset.maskedPixels) }));
    const loadTextures = await textures();
    assert.equal(loadTextures.source, 1);
    assert.equal(loadTextures.masked, count);
    assert.ok(loadTextures.maskedPixels < size * size * 2);
    await c.mode('polygon');
    await page.locator('#cut-source').selectOption('original');
    const screen = await c.coords(size, true);
    for (const point of [[size * 0.3, size * 0.3], [size * 0.4, size * 0.31], [size * 0.4, size * 0.4],
      [size * 0.31, size * 0.41]]) await page.mouse.click(...screen(point));
    await c.click('close-outline');
    const vertex = screen([size * 0.3, size * 0.3]);
    await page.mouse.move(...vertex); await page.mouse.down();
    await page.mouse.move(vertex[0] - 9, vertex[1] - 7, { steps: 12 }); await page.mouse.up();
    clock = performance.now();
    await c.click('accept-outline'); await c.status('切り抜いた');
    const generationMs = performance.now() - clock;
    await c.mode('mask');
    await page.locator('#brush-action').selectOption('erase');
    const stroke = async (row, shift) => {
      const [x, y] = screen([size * 0.34, size * 0.34 + row]);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 90 + shift, y + 15, { steps: 8 });
      await page.mouse.up();
    };
    for (let i = 0; i < 10; i++) await stroke(i * 3, i);
    await c.click('undo'); await c.click('redo');
    const duringEdit = await memory(session);
    const firstSave = await c.save();
    const duringSave = await memory(session);
    let cycles = 0, maxMemory = Math.max(afterLoad, duringEdit, duringSave), savingMs = 0, reopeningMs = 0;
    const until = performance.now() + (size === 2048 ? soakMs : 0);
    do {
      await c.mode('mask');
      const partIndex = Math.floor(cycles / 2) % count;
      await page.getByRole('button', { name: '素材 ' + partIndex, exact: true }).click();
      await page.locator('#brush-action').selectOption(cycles % 2 ? 'add' : 'erase');
      const step = Math.floor(size / Math.ceil(Math.sqrt(count)));
      const px = (partIndex % 7) * step + Math.floor(step / 2);
      const py = Math.floor(partIndex / 7) * step + Math.floor(step / 2);
      const [x, y] = screen([px, py]);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 18, y + 12, { steps: 8 });
      await page.mouse.up();
      await c.click('undo'); await c.click('redo');
      clock = performance.now();
      await c.save();
      savingMs = Math.max(savingMs, performance.now() - clock);
      clock = performance.now();
      await c.click('open'); await c.status('プロジェクトを開きました');
      reopeningMs = Math.max(reopeningMs, performance.now() - clock);
      maxMemory = Math.max(maxMemory, await memory(session));
      cycles++;
      if (cycles % 5 === 0) {
        console.log(JSON.stringify({ size, soakCycles: cycles, maxMemory }));
      }
      if (performance.now() < until) await wait(Math.min(4000, until - performance.now()));
    } while (performance.now() < until);
    const final = await c.save();
    const times = await page.evaluate(() => window.samples.splice(0));
    const p95 = mode => {
      const sorted = times.filter(time => time.mode === mode).map(time => time.ms).sort((a, b) => a - b);
      assert.ok(sorted.length > 0);
      return sorted[Math.ceil(sorted.length * 0.95) - 1];
    };
    await c.click('new');
    await page.waitForFunction(() => document.querySelector('#layers').children.length === 0);
    const closed = await textures();
    assert.deepEqual(closed, { source: 0, masked: 0, maskedPixels: 0 });
    const result = { size, count, openingMs, generationMs, polygonP95: p95('polygon'), strokeP95: p95('mask'),
      loadingBytes: firstSave.bytes, finalBytes: final.bytes, tiles: Object.keys(final.project.tiles).length,
      loadTextures, memoryMiB: { idle, afterLoad, duringEdit, duringSave, maxMemory }, savingMs, reopeningMs, cycles };
    results.push(result);
    console.log(JSON.stringify(result));
  }
  assert.deepEqual(errors, []);
  return results;
}

try {
  const page = await start();
  const result = perf ? await performanceTest(page) : await functional(page);
  await writeFile(output(perf ? soak ? 'performance-short.json' : 'performance.json' : 'chrome.json'),
    JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await server.close();
}
