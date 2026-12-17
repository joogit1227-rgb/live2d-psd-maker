import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';
import { editProject, makePart, newMask, newProject, readImage, recordMask } from '../../phase2a/project.mjs';
import { readRuntime } from '../../phase2a/stage-runtime.mjs';
import { generateMesh } from '../../phase6/mesh.mjs';
import { createScene } from './scene.mjs';

const evidence = new URL('../../../.still2rig-psd/phase6-qa/', import.meta.url);
await mkdir(evidence, { recursive: true });
const out = name => fileURLToPath(new URL(name, evidence));
const root = fileURLToPath(new URL('.', import.meta.url));
const vertexError = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const bone = (id, parentId, x, y, length, roleId) => ({
  id, parentId, x, y, length, roleId, name: id, rotationDeg: 0, locked: false, visible: true,
});

async function projectFixture(size = 180, count = 2, bones = 3, density, syntheticHeight = 145) {
  const width = density ? size : 128, height = density ? size : 40;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 4; y < height - 4; y++) for (let x = 3; x < width - 3; x++) {
    if (x > width * 0.42 && x < width * 0.56 && y < height * 0.3) continue;
    rgba.set([x < width / 2 ? 44 : 245, y < height / 2 ? 159 : 72, 131, 255], (y * width + x) * 4);
  }
  const asset = await readImage(new File([encodePngRgba({ width, height, data: rgba })], 'fixture.png'),
    async () => ({ width, height }));
  const span = size / 3.2;
  const skeleton = [
    bone('upper', null, size / 9, size / 2.6, span, 'upperArm.left'),
    bone('lower', 'upper', span, 0, span, 'forearm.left'),
    bone('tip', 'lower', span, 0, 12, 'hand.left'),
    ...Array.from({ length: bones - 3 }, (_, i) => bone('other-' + i, null, size / 2, size / 2, 20, 'extra-' + i)),
  ];
  const canvas = { width: size, height: density ? size : syntheticHeight };
  const part = { ...makePart(asset, canvas), x: size / 2, y: size / 2.6, name: '連続素材', boneId: 'upper', opacity: 0.82 };
  let additions = {}, parts;
  if (density) {
    parts = Array.from({ length: count }, (_, i) => ({ ...part, id: 'part-' + i, opacity: 0.85,
      transform: { ...part.transform, scaleX: 0.28, scaleY: 0.28 },
      x: size * (0.16 + (i % 7) * 0.11), y: size * (0.13 + Math.floor(i / 7) * 0.1) }));
  } else {
    const masked = recordMask(newMask(asset.id, [[5, 2], [125, 2], [121, 38], [5, 38]]), part);
    additions = masked;
    parts = [masked.part, { ...masked.part, id: 'part-rigid', name: '剛体', y: 117,
      opacity: 0.6, transform: { ...part.transform, scaleX: 0.5, flipX: true } }];
  }
  const meshRecords = {};
  if (density) for (const [i, item] of parts.entries()) {
    if (i === count - 1) continue;
    const grid = generateMesh(item, asset, density[0], density[1], 'upper');
    grid.vertices = grid.vertices.map((vertex, v) => ({ ...vertex,
      weights: [skeleton[v % 3], skeleton[(v + 1) % 3], skeleton[(v + 2) % 3], skeleton[3 + i % (bones - 3)]]
        .map(bone => ({ boneId: bone.id, value: 0.25 })) }));
    meshRecords[grid.id] = grid;
    item.meshId = grid.id;
  }
  return editProject(newProject(), state => Object.assign(state, { canvas, parts, bones: skeleton, trialPose: [] }),
    [asset], additions, undefined, meshRecords);
}

const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome' });
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/editor.html?measure';
  async function open(project) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.addInitScript(() => {
      window.showOpenFilePicker = undefined;
      window.showSaveFilePicker = async () =>
        (await navigator.storage.getDirectory()).getFileHandle('mesh.rigproject', { create: true });
    });
    await page.goto(url);
    await page.locator('canvas').waitFor();
    const load = async data => {
      await page.locator('#project-file').setInputFiles({ name: 'mesh.rigproject', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(data)) });
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('開きました'));
    };
    await load(project);
    return { page, load, errors };
  }

  async function meshFromOriginal() {
    const { page, errors } = await open(newProject());
    const [asset] = Object.values((await projectFixture()).assets);
    await page.locator('#auto-rig-original').uncheck();
    await page.locator('#original-file').setInputFiles({ name: 'original.png', mimeType: 'image/png',
      buffer: Buffer.from(asset.data, 'base64') });
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('原画を読み込みました'));
    assert.equal(await page.locator('#layers button').count(), 0);
    await page.locator('#mesh-panel > summary').click();
    assert.match(await page.locator('#mesh-count').textContent(), /切り抜き.*パーツを追加/);
    assert.equal(await page.locator('#mesh-create').isVisible(), false);
    await page.locator('#actual').click();
    const box = await page.locator('canvas').boundingBox();
    await page.locator('[data-mode="polygon"]').click();
    for (const [x, y] of [[10, 6], [116, 6], [116, 34], [10, 34]]) {
      await page.mouse.click(box.x + (box.width - asset.width) / 2 + x, box.y + (box.height - asset.height) / 2 + y);
    }
    await page.locator('#close-outline').click();
    await page.locator('#accept-outline').click();
    await page.locator('[data-mode="place"]').click();
    assert.equal(await page.locator('#layers button').count(), 1);
    assert.match(await page.locator('#mesh-count').textContent(), /ボーン編集/);
    await page.locator('[data-rig-mode="bones"]').click();
    await page.locator('#add-bone').click();
    await page.locator('[data-mode="place"]').click();
    await page.locator('#mesh-create').click();
    assert.match(await page.locator('#mesh-count').textContent(), /45頂点/);
    assert.deepEqual(errors, []);
    await page.close();
  }

  async function functional() {
    const { page, load, errors } = await open(await projectFixture());
    const canvas = page.locator('canvas');
    const active = () => page.getByRole('button', { name: '連続素材', exact: true }).click();
    const click = id => page.locator('#' + id).click();
    const metric = name => canvas.getAttribute('data-' + name);
    await active();
    await page.locator('#mesh-panel > summary').click();
    await page.locator('#mesh-preview-grid').check();
    assert.equal(await metric('mesh-vertices'), '0');
    await click('mesh-create');
    assert.equal(await metric('mesh-vertices'), '45');
    const meshRest = await canvas.screenshot();
    await page.locator('#mesh-compare').check();
    const rigidRest = await canvas.screenshot();
    assert.deepEqual(meshRest, rigidRest);
    await page.locator('#mesh-compare').uncheck();
    await click('undo');
    assert.equal(await metric('mesh-vertices'), '0');
    await click('redo');
    assert.equal(await metric('mesh-vertices'), '45');
    await page.locator('#mesh-weights summary').click();
    await page.locator('#mesh-pick').check();
    const bounds = await canvas.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(100);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 22, bounds.y + bounds.height / 2 + 12);
    await page.mouse.up();
    await page.keyboard.up('Space');
    const [x, y] = JSON.parse(await metric('mesh-origin'));
    await page.mouse.click(bounds.x + x, bounds.y + y);
    assert.match(await page.locator('#mesh-selection').textContent(), /1頂点/);
    await page.locator('#mesh-bone-0').selectOption('lower');
    await click('mesh-set-weights');
    await page.locator('#mesh-pick').uncheck();
    await page.locator('#mesh-bone-0').selectOption('upper');
    await page.locator('#mesh-bone-1').selectOption('lower');
    await click('mesh-gradient');
    await page.locator('#mesh-wire').check();
    await page.locator('#mesh-heat').check();
    await page.locator('#mesh-heat').uncheck();
    await page.locator('#mesh-wire').uncheck();
    await click('fit');
    const beforeMask = await canvas.screenshot();
    await page.locator('[data-mode="overlap"]').click();
    await click('mask-shrink');
    await page.locator('[data-mode="place"]').click();
    assert.equal(await metric('mesh-vertices'), '45');
    assert.notDeepEqual(await canvas.screenshot(), beforeMask);
    await click('undo');
    assert.deepEqual(await canvas.screenshot(), beforeMask);
    await page.locator('[data-rig-mode="pose"]').click();
    await page.locator('#bone-tree').getByRole('button', { name: 'lower', exact: true }).click();
    const rotation = page.locator('#pose-fields [name="rotationDeg"]');
    await rotation.fill('62');
    await rotation.blur();
    const meshBent = await canvas.screenshot();
    assert.notDeepEqual(meshBent, meshRest);
    await page.locator('#mesh-compare').check();
    assert.notDeepEqual(await canvas.screenshot(), meshBent);
    await page.locator('#mesh-compare').uncheck();

    await page.locator('#pose-library > summary').click();
    await page.locator('#pose-name').fill('曲げ確認');
    await click('pose-save-current');
    await click('reset-pose');
    await click('pose-preview');
    assert.equal(await metric('mesh-vertices'), '45');
    assert.notDeepEqual(await canvas.screenshot(), meshRest);
    await click('pose-preview');
    await click('pose-apply-saved');

    const downloaded = page.waitForEvent('download');
    await click('export');
    await (await downloaded).saveAs(out('mixed.rigpreview'));
    const runtime = await readRuntime(out('mixed.rigpreview'));
    assert.ok(runtime.character.requiredFeatures.includes('meshFk'));
    assert.equal(runtime.character.meshes.length, 1);
    assert.ok(runtime.character.trialPose.some(p => p.boneId === 'lower' && p.rotationDeg === 62));
    const [meshPart, rigidPart] = runtime.character.parts;
    assert.notEqual(meshPart.assetId, rigidPart.assetId);
    const meshAsset = runtime.character.assets.find(asset => asset.id === meshPart.assetId);
    const pixels = Buffer.from(runtime.images.get(meshAsset.path));
    assert.deepEqual([pixels.readUInt32BE(16), pixels.readUInt32BE(20)], [128, 40]);
    await click('save');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
    const saved = await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      const file = await directory.getFileHandle('mesh.rigproject');
      return JSON.parse(await (await file.getFile()).text());
    });
    await load(saved);
    assert.equal(await metric('mesh-vertices'), '45');
    assert.deepEqual(errors, []);
    await writeFile(out('mixed.json'), JSON.stringify(runtime.character));
    await page.close();
    return runtime.character;
  }

  async function performance(size, parts, bones, density, long = false) {
    const fixture = await projectFixture(size, parts, bones, density);
    const { page, errors } = await open(fixture);
    await page.locator('[data-rig-mode="pose"]').click();
    await page.locator('#pose-method').selectOption('ik');
    const canvas = page.locator('canvas');
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const measure = async () => Object.fromEntries(
      (await session.send('Performance.getMetrics')).metrics.map(({ name, value }) => [name, value]));
    const handles = JSON.parse(await canvas.getAttribute('data-ik-handles'));
    const handle = handles.find(item => item.key === 'leftArm');
    assert.ok(handle, 'Visible wrist handle');
    const bounds = await canvas.boundingBox();
    await page.mouse.move(bounds.x + handle.screen[0], bounds.y + handle.screen[1]);
    await page.mouse.down();
    await session.send('HeapProfiler.collectGarbage');
    const start = await measure();
    const statistics = await canvas.evaluate(async (element, { screen, framesToMeasure }) => {
      const rect = element.getBoundingClientRect();
      const frames = [], skin = [], buffer = [], render = [], draw = [], ik = [];
      let last;
      for (let i = 0; i <= framesToMeasure + 20; i++) {
        const time = await new Promise(requestAnimationFrame);
        const wave = Math.sin(i / 15);
        element.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, buttons: 1,
          clientX: rect.left + screen[0] - 16 - 12 * wave, clientY: rect.top + screen[1] + 30 * wave }));
        if (i > 20) {
          frames.push(time - last);
          skin.push(Number(element.dataset.meshSkinMs));
          buffer.push(Number(element.dataset.meshBufferMs));
          render.push(Number(element.dataset.renderMs));
          draw.push(Number(element.dataset.meshDrawMs));
          ik.push(Number(element.dataset.ikSolveMs));
        }
        last = time;
      }
      const p = (list, q) => list.toSorted((a, b) => a - b)[Math.ceil(list.length * q) - 1];
      return { frames: frames.length, fps: 1000 * frames.length / frames.reduce((a, b) => a + b),
        frameP50: p(frames, 0.5), frameP95: p(frames, 0.95), frameP99: p(frames, 0.99),
        skinP95: p(skin, 0.95), bufferP95: p(buffer, 0.95), renderP95: p(render, 0.95), drawP95: p(draw, 0.95),
        ikP95: p(ik, 0.95),
        vertices: Number(element.dataset.meshVertices), meshes: Number(element.dataset.meshBuffers),
        textures: Number(element.dataset.sourceTextures) };
    }, { screen: handle.screen, framesToMeasure: long ? 3600 : 240 });
    await page.mouse.up();
    const end = await measure();
    await page.waitForTimeout(250);
    const count = await canvas.getAttribute('data-render-count');
    await page.waitForTimeout(500);
    assert.equal(await canvas.getAttribute('data-render-count'), count, 'The canvas stops updating at rest');
    await session.send('HeapProfiler.collectGarbage');
    const idle = await measure();
    if (!long) {
      const download = page.waitForEvent('download');
      await page.locator('#export').click();
      await (await download).saveAs(out('load-' + size + '.rigpreview'));
    }
    assert.ok(statistics.skinP95 > 0, 'Drag ran the mesh path');
    assert.deepEqual(errors, []);
    await page.close();
    return { size, parts, bones, ...statistics, idleRenders: 0,
      rendererMainThreadBusyPct: 100 * (end.TaskDuration - start.TaskDuration) / (end.Timestamp - start.Timestamp),
      heapBytesBefore: start.JSHeapUsedSize, heapBytesAfter: end.JSHeapUsedSize, heapBytesIdleAfterGC: idle.JSHeapUsedSize };
  }

  function compareDart(character) {
    const dart = process.platform === 'win32' ? (() => {
      const paths = execFileSync('where.exe', ['dart'], { encoding: 'utf8' }).trim().split(/\r?\n/);
      return paths.find(path => path.endsWith('.exe')) ?? join(dirname(paths[0]), 'cache', 'dart-sdk', 'bin', 'dart.exe');
    })() : 'dart';
    const probe = fileURLToPath(new URL('../flutter/tool/check_mesh.dart', import.meta.url));
    const results = JSON.parse(execFileSync(dart, [probe, out('mixed.json')], { encoding: 'utf8' }));
    const scene = createScene(character);
    let maxError = 0, vertices = 0;
    for (const [frame, pose] of [[], character.trialPose].entries()) {
      const meshes = scene.evaluate({ pose }).draws.filter(draw => draw.mesh);
      assert.equal(meshes.length, results[frame].length);
      for (const [i, { id, mesh }] of meshes.entries()) {
        const other = results[frame][i];
        assert.equal(id, other.id);
        assert.deepEqual(other.indices, mesh.indices);
        assert.deepEqual(other.uvs, mesh.uvs);
        for (const [j, point] of mesh.positions.entries()) {
          maxError = Math.max(maxError, vertexError(point, other.positions[j]));
          vertices++;
        }
      }
    }
    assert.ok(maxError <= 1e-8);
    return { vertices, maxError };
  }

  await meshFromOriginal();
  const character = await functional();
  const dart = compareDart(character);
  const long = process.argv.includes('--long');
  const perf = process.argv.includes('--perf');
  const timings = long ? [await performance(2048, 50, 40, [9, 9], true)]
    : perf ? [await performance(1024, 30, 20, [7, 8]), await performance(2048, 50, 40, [9, 9])] : [];
  const result = { browser: browser.version(), dart, timings };
  const report = long ? 'browser-long-results.json' : perf ? 'browser-results.json' : 'browser-functional-results.json';
  await writeFile(out(report), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  await server.close();
}
