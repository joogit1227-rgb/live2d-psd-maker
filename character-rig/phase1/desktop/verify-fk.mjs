import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';
import { readRuntime } from '../../phase2a/stage-runtime.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const evidence = new URL('../../../.still2rig-psd/phase4-qa/', import.meta.url);
await mkdir(evidence, { recursive: true });
const out = name => fileURLToPath(new URL(name, evidence));
const source = path => '/@fs/' + fileURLToPath(new URL(path, import.meta.url)).replaceAll('\\', '/');
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let browser;

function image(size, shade = 155) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % size, y = Math.floor(i / (4 * size));
    data.set([x < size / 2 ? 32 : 223, y < size / 2 ? 126 : 56, shade, x < size / 3 ? 160 : 255], i);
  }
  return encodePngRgba({ width: size, height: size, data });
}

async function setup() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('fk.rigproject', { create: true });
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('fk.rigproject')];
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html?measure');
  await page.locator('canvas').waitFor();
  return page;
}

async function functional(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const click = id => page.locator('#' + id).click();
  const mode = id => page.locator('[data-rig-mode="' + id + '"]').click();
  const edit = id => page.locator('[data-mode="' + id + '"]').click();
  const status = text => page.waitForFunction(s => document.querySelector('#status').textContent.includes(s), text);
  const bone = name => page.locator('#bone-tree').getByRole('button', { name, exact: true }).click();
  const layer = name => page.locator('#layers').getByRole('button', { name, exact: true }).click();
  const field = (form, fieldName) => page.locator('#' + form + ' [name="' + fieldName + '"]');
  async function value(form, name, value) { await field(form, name).fill(String(value)); await field(form, name).blur(); }
  async function save() {
    await click('save');
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    return page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      return JSON.parse(await (await (await dir.getFileHandle('fk.rigproject')).getFile()).text());
    });
  }
  async function runtime(name) {
    const event = page.waitForEvent('download');
    await click('export');
    await (await event).saveAs(out(name));
    return readRuntime(out(name));
  }
  await page.locator('#original-file').setInputFiles({ name: '原画.png', mimeType: 'image/png', buffer: image(384) });
  await status('原画を読み込みました');
  const before = await save();
  assert.equal(before.version, 1);
  await click('actual');
  const box = await page.locator('canvas').boundingBox();
  const pixel = ([x, y]) => [box.x + (box.width - 384) / 2 + x, box.y + (box.height - 384) / 2 + y];
  async function polygon(points) {
    for (const point of points) await page.mouse.click(...pixel(point));
    await click('close-outline');
  }
  await edit('polygon');
  await page.locator('#cut-name').fill('袖');
  await polygon([[85, 110], [165, 110], [165, 185], [85, 185]]);
  await click('accept-outline');
  await status('切り抜いた');
  await edit('place');
  await value('part-fields', 'pivotX', 125);
  await value('part-fields', 'pivotY', 145);
  await value('part-fields', 'scaleX', 1.25);
  await value('part-fields', 'scaleY', 0.8);
  await value('part-fields', 'rotationDeg', 12);
  await page.locator('#part-fields [name="flipX"]').check();
  await mode('bones');
  await click('human-template');
  assert.equal(await page.locator('#bone-tree button').count(), 20);
  await click('undo');
  assert.equal(await page.locator('#bone-tree button').count(), 0);
  await click('redo');
  await layer('袖');
  await bone('右上腕');
  await click('bind-parts');
  const rigged = await save();
  assert.equal(rigged.version, 3);
  const arm = rigged.present.bones.find(item => item.roleId === 'upperArm.right');
  assert.equal(rigged.present.parts[0].boneId, arm.id);
  assert.equal(rigged.assets[before.present.original.assetId].sha256, before.assets[before.present.original.assetId].sha256);
  const startX = Number(await field('bone-fields', 'startX').inputValue());
  const startY = Number(await field('bone-fields', 'startY').inputValue());
  const handle = pixel([startX, startY]);
  await page.mouse.move(...handle); await page.mouse.down();
  await page.mouse.move(handle[0] + 5, handle[1] + 2, { steps: 4 }); await page.mouse.up();
  assert.ok(Math.abs(Number(await field('bone-fields', 'startX').inputValue()) - startX - 5) < 0.02);
  await click('undo');
  const initial = await save();
  assert.deepEqual(initial.present.parts, rigged.present.parts);
  assert.deepEqual(initial.present.bones, rigged.present.bones);
  await click('unbind-parts');
  const detached = await save();
  assert.deepEqual(detached.present.parts[0], { ...rigged.present.parts[0], boneId: null });
  await click('undo');
  await mode('pose');
  await value('pose-fields', 'rotationDeg', 50);
  await bone('左太もも');
  await value('pose-fields', 'rotationDeg', -35);
  const posed = await save();
  assert.equal(posed.present.trialPose.length, 2);
  assert.deepEqual(posed.present.parts, rigged.present.parts);
  await mode('bones');
  await bone('右上腕');
  await value('bone-fields', 'length', 48);
  const afterRest = await save();
  assert.deepEqual(afterRest.present.trialPose, posed.present.trialPose);
  assert.deepEqual(afterRest.present.parts, posed.present.parts);
  await page.screenshot({ path: out('editor.png') });
  await edit('mask');
  await layer('袖');
  await page.locator('#brush-action').selectOption('erase');
  const center = pixel([125, 145]);
  await page.mouse.move(...center); await page.mouse.down();
  await page.mouse.move(center[0] + 7, center[1] + 4, { steps: 5 }); await page.mouse.up();
  const masked = await save();
  assert.equal(masked.present.parts[0].boneId, arm.id);
  assert.notEqual(masked.present.parts[0].cutout.maskId, rigged.present.parts[0].cutout.maskId);
  await layer('袖');
  await edit('polygon');
  await page.locator('#cut-source').selectOption('part');
  await polygon([[76, 115], [125, 115], [125, 178], [76, 178]]);
  await click('split-outline');
  await status('内側と外側に分割');
  const split = await save();
  assert.equal(split.present.parts.length, 2);
  assert.ok(split.present.parts.every(part => part.boneId === arm.id));
  await edit('place');
  await layer('袖・内側');
  await value('part-fields', 'x', 130);
  await value('part-fields', 'rotationDeg', 20);
  await value('part-fields', 'scaleX', 1.1);
  await page.locator('#part-fields [name="flipX"]').uncheck();
  await click('delete');
  await click('undo');
  await click('redo');
  await click('undo');
  const transformed = await save();
  assert.equal(transformed.present.parts.find(part => part.name.endsWith('内側')).boneId, arm.id);
  const written = await runtime('character.rigpreview');
  assert.ok(written.character.requiredFeatures.includes('rigidFk'));
  assert.equal(written.character.parts.length, 2);
  await click('open');
  await status('プロジェクトを開きました');
  const roundTrip = await save();
  assert.deepEqual(roundTrip, transformed);
  await click('new');
  await mode('bones');
  await click('add-bone');
  await value('bone-fields', 'name', '独立ボーン');
  await click('add-bone');
  await field('bone-fields', 'parentId').selectOption('');
  const custom = await save();
  assert.equal(custom.present.bones.filter(item => item.parentId === null).length, 2);
  assert.deepEqual(errors, []);
  return { templateBones: 20, customRoots: 2, splitParts: 2, poseEntries: written.character.trialPose.length };
}

async function performance(page) {
  const session = await browser.newBrowserCDPSession();
  const metrics = [];
  for (const [size, count, boneCount] of [[1024, 30, 20], [2048, 50, 40]]) {
    const result = await page.evaluate(async ({ paths, size, count, boneCount, pixels }) => {
      const [{ createEditorCanvas }, project, rig] = await Promise.all(paths.map(path => import(path)));
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;z-index:20;background:#fff';
      document.body.append(host);
      const canvas = await createEditorCanvas(host, { zoom() {}, busy: () => false });
      const asset = await project.readImage(new File([project.base64ToBytes(pixels)], '負荷.png'));
      const bones = rig.humanTemplate({ width: size, height: size });
      while (bones.length < boneCount) {
        const parent = bones[bones.length - 2];
        const world = rig.evaluateBones(rig.orderBones(bones, true));
        const base = world.get(parent.id);
        bones.push(rig.makeBone({ width: size, height: size }, { start: rig.mapPoint(base, 8, 0),
          end: rig.mapPoint(base, 36, 0), parentId: parent.id, parent: base }));
      }
      const parts = Array.from({ length: count }, (_, i) => ({
        ...project.makePart(asset, { width: size, height: size }),
        x: size * (0.12 + (i % 8) / 10), y: size * (0.16 + Math.floor(i / 8) / 9),
        opacity: 0.85, boneId: bones[i % boneCount].id,
      }));
      const sample = project.editProject(project.newProject(), state => {
        state.canvas = { width: size, height: size };
        Object.assign(state, { parts, bones, trialPose: [] });
      }, [asset]);
      await canvas.prepare([asset]);
      canvas.render(sample.present, sample.assets, null, null, sample);
      canvas.fit();
      const graph = rig.orderBones(bones, true), rest = rig.evaluateBones(graph);
      const intervals = [], processing = [];
      let previous;
      await new Promise(resolve => {
        function frame(time) {
          const start = performance.now();
          const pose = new Map(bones.map((bone, i) => [bone.id, { rotationDeg: Math.sin(time / 380 + i) * 8 }]));
          const world = rig.evaluateBones(graph, pose);
          const next = parts.map(part => rig.transformPartBetween(part, rest.get(part.boneId), world.get(part.boneId)));
          if (previous !== undefined && intervals.length < 240) {
            intervals.push(time - previous);
            processing.push(performance.now() - start);
          }
          previous = time;
          canvas.render({ ...sample.present, parts: next }, sample.assets, null, null, sample);
          if (intervals.length < 240) requestAnimationFrame(frame);
          else resolve();
        }
        requestAnimationFrame(frame);
      });
      const percentile = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
      const members = sample.present.bones.map(bone => ({ boneId: bone.id, rotationDeg: 10 }));
      sample.present.trialPose = members;
      const exportFile = await (await project.exportRuntime(sample)).text();
      const heap = performance.memory?.usedJSHeapSize;
      canvas.render({ ...sample.present, parts: [] }, {}, null, null, sample);
      const released = Number(host.querySelector('canvas').dataset.sourceTextures) === 0;
      host.remove();
      return { fps: 1000 * intervals.length / intervals.reduce((sum, time) => sum + time, 0),
        p95: percentile(intervals), fkP95: percentile(processing), heap, released, exportFile };
    }, { paths: [source('editorCanvas.mjs'), source('../../phase2a/project.mjs'), source('../../phase4/rig.mjs')],
      size, count, boneCount, pixels: image(192).toString('base64') });
    const { exportFile, ...numbers } = result;
    await writeFile(out('load-' + boneCount + '.rigpreview'), exportFile);
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const { execFileSync } = await import('node:child_process');
    const aggregate = '$p=@(Get-Process -Id ' + processInfo.map(p => p.id).join(',') +
      ' -ErrorAction SilentlyContinue); ($p | Measure-Object WorkingSet64 -Sum).Sum';
    const workingSetMiB = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', aggregate], { encoding: 'utf8' })) / 2 ** 20;
    metrics.push({ size, count, boneCount, ...numbers, workingSetMiB, bytes: Buffer.byteLength(exportFile) });
  }
  return metrics;
}

async function historyLoad(page) {
  const result = await page.evaluate(async ({ paths, images }) => {
    const [{ createEditorCanvas }, project, rig] = await Promise.all(paths.map(path => import(path)));
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;z-index:20;background:#fff';
    document.body.append(host);
    const canvas = await createEditorCanvas(host, { zoom() {}, busy: () => false });
    const assets = await Promise.all(images.map((data, i) =>
      project.readImage(new File([project.base64ToBytes(data)], '負荷' + i + '.png'))));
    await canvas.prepare(assets);
    const size = { width: 2048, height: 2048 };
    const [original, ...sources] = assets;
    const bones = rig.humanTemplate(size);
    let sample = project.editProject(project.newProject(), state => {
      state.canvas = size;
      state.original = { assetId: original.id, visible: true, opacity: 0.5, layer: 'back' };
      state.bones = bones;
      state.trialPose = [];
      state.parts = sources.map((asset, i) => ({
        ...project.makePart(asset, size), x: 180 + (i % 8) * 230, y: 180 + Math.floor(i / 8) * 240,
        boneId: bones[i % bones.length].id,
      }));
    }, assets);
    const render = () => {
      const graph = rig.orderBones(sample.present.bones, true);
      const rest = rig.evaluateBones(graph);
      const pose = rig.evaluateBones(graph, rig.poseEntries(graph, sample.present.trialPose));
      const parts = sample.present.parts.map(part => rig.transformPartBetween(part, rest.get(part.boneId), pose.get(part.boneId)));
      canvas.render({ ...sample.present, parts }, sample.assets, null, null, sample);
    };
    render();
    canvas.fit();
    const first = project.serializeProject(sample).size;
    const heapBefore = performance.memory?.usedJSHeapSize;
    const textureCount = () => Number(host.querySelector('canvas').dataset.sourceTextures);
    const texturesBefore = textureCount();
    for (let i = 0; i < 600; i++) {
      await new Promise(requestAnimationFrame);
      sample = project.editProject(sample, state => {
        state.trialPose = [{ boneId: bones[i % bones.length].id, rotationDeg: 90 * Math.sin(i / 20) }];
      });
      if (i % 10 === 0) {
        sample = project.redo(project.undo(sample));
      }
      render();
    }
    const texturesAfter = textureCount();
    const heapAfter = performance.memory?.usedJSHeapSize;
    const file = project.serializeProject(sample);
    const reloaded = await project.parseProject(file);
    const same = JSON.stringify(reloaded.present) === JSON.stringify(sample.present);
    canvas.render({ ...sample.present, parts: [], original: null }, {}, null, null, sample);
    const texturesReleased = textureCount() === 0;
    return { partCount: reloaded.present.parts.length, assetCount: Object.keys(reloaded.assets).length,
      history: reloaded.past.length, beforeBytes: first, afterBytes: file.size,
      heapBefore, heapAfter, texturesBefore, texturesAfter, texturesReleased, same };
  }, { paths: [source('editorCanvas.mjs'), source('../../phase2a/project.mjs'), source('../../phase4/rig.mjs')],
    images: [image(2048).toString('base64'), ...Array.from({ length: 50 }, (_, i) => image(192, i).toString('base64'))] });
  assert.equal(result.assetCount, 51);
  assert.equal(result.history, 100);
  assert.equal(result.texturesBefore, 51);
  assert.equal(result.texturesAfter, result.texturesBefore);
  assert.ok(result.same && result.texturesReleased);
  return result;
}

async function verifyShoulderWidths() {
  const results = [];
  const samples = [
    { label: 'standard', right: 205, left: 295, initialError: 0 },
    { label: 'narrow', right: 215, left: 285, initialError: 10 },
    { label: 'wide', right: 195, left: 305, initialError: 10 },
  ];
  for (const { label, right, left, initialError } of samples) {
    const page = await setup();
    try {
      // Draw the reference at known image coordinates, independently of the skeleton.
      const png = await page.evaluate(({ right, left }) => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 500, height: 600 });
        const ctx = canvas.getContext('2d');
        const limbs = [
          [[250, 95], [250, 138], [250, 278]],
          [[right, 138], [250, 138], [left, 138]],
          [[right, 138], [185, 210], [155, 282], [150, 312]],
          [[left, 138], [315, 210], [345, 282], [350, 312]],
          [[220, 282], [280, 282]],
          [[220, 282], [202, 396], [188, 531], [175, 570]],
          [[280, 282], [298, 396], [312, 531], [325, 570]],
        ];
        ctx.lineWidth = 8;
        ctx.lineJoin = ctx.lineCap = 'round';
        ctx.strokeStyle = '#314459';
        for (const [[x, y], ...points] of limbs) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          for (const [px, py] of points) ctx.lineTo(px, py);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.ellipse(250, 60, 25, 34, 0, 0, 2 * Math.PI);
        ctx.stroke();
        ctx.fillStyle = '#ae2540';
        for (const [x, y] of [[right, 138], [left, 138], ...limbs[2].slice(1, 3), ...limbs[3].slice(1, 3),
          ...limbs[5].slice(1), ...limbs[6].slice(1)]) {
          ctx.beginPath();
          ctx.arc(x, y, 7, 0, 2 * Math.PI);
          ctx.fill();
        }
        return canvas.toDataURL('image/png').split(',')[1];
      }, { right, left });
      const path = out('stick-figure-' + label + '.png');
      await writeFile(path, Buffer.from(png, 'base64'));
      await page.locator('#original-file').setInputFiles(path);
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('原画を読み込みました'));
      await page.locator('[data-rig-mode="bones"]').click();
      await page.locator('#human-template').click();
      await page.locator('#fit').click();
      const startX = page.locator('#bone-fields [name="startX"]');
      const startY = page.locator('#bone-fields [name="startY"]');
      const endX = page.locator('#bone-fields [name="endX"]');
      const endY = page.locator('#bone-fields [name="endY"]');
      const chooseBone = name => page.locator('#bone-tree').getByRole('button', { name, exact: true }).click();
      const readPoint = async (x, y, expectedX, expectedY) => {
        const distance = Math.hypot(Number(await x.inputValue()) - expectedX, Number(await y.inputValue()) - expectedY);
        assert.ok(distance < 0.01, 'Bone missed the marker at ' + [expectedX, expectedY].join(', '));
      };
      for (const [name, x] of [['右', 202], ['左', 298]]) {
        await chooseBone(name + 'すね');
        await readPoint(startX, startY, x, 396);
      }
      for (const [name, ankle, toe] of [['右', 188, 175], ['左', 312, 325]]) {
        await chooseBone(name + '足先');
        await readPoint(startX, startY, ankle, 531);
        await readPoint(endX, endY, toe, 570);
      }
      const deviations = [];
      for (const [name, targetX] of [['右上腕', right], ['左上腕', left]]) {
        await chooseBone(name);
        const x = Number(await startX.inputValue());
        deviations.push(Math.abs(x - targetX));
        assert.ok(Math.abs(Number(await startY.inputValue()) - 138) < 0.01);
        assert.ok(Math.abs(Math.abs(x - targetX) - initialError) < 0.01);
        if (initialError) {
          await startX.fill(String(targetX));
          await startX.blur();
        }
        assert.ok(Math.abs(Number(await startX.inputValue()) - targetX) < 0.01);
      }
      await page.screenshot({ path: out('stick-figure-' + label + '-overlay.png') });
      results.push({ label, shoulderWidth: left - right, maxInitialError: Math.round(Math.max(...deviations)),
        adjusted: initialError > 0, legMarkersMatched: 6 });
    } finally {
      await page.close();
    }
  }
  return results;
}

try {
  await server.listen(0);
  browser = await chromium.launch({ channel: 'chrome' });
  const perf = process.argv.includes('--performance');
  const history = process.argv.includes('--history');
  const shoulders = process.argv.includes('--shoulders');
  let result, report;
  if (shoulders) {
    result = await verifyShoulderWidths();
    report = 'shoulder-widths.json';
  } else {
    const page = await setup();
    result = history ? await historyLoad(page) : perf ? await performance(page) : await functional(page);
    report = history ? 'windows-history.json' : perf ? 'windows-performance.json' : 'chrome.json';
  }
  await writeFile(out(report), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await server.close();
}
