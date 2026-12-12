import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba, readPngRgba } from '../../../src/psd.mjs';
import { readRuntime } from '../../phase2a/stage-runtime.mjs';
import { degrees, jointKey, restGeometry } from '../../phase4/rig.mjs';
import { chainPoints, ikChains } from '../../phase5/ik.mjs';
import { poseWorld } from '../../phase5/posePins.mjs';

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

async function setup({ automatic = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('fk.rigproject', { create: true });
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle('fk.rigproject')];
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html?measure');
  await page.locator('canvas').waitFor();
  if (!automatic) await page.locator('#auto-rig-original').uncheck();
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

async function seedIkProject(page, size, count, boneCount, height = size) {
  return page.evaluate(async ({ paths, pixels, size, count, boneCount, height }) => {
    const [project, rig, ik, fit] = await Promise.all(paths.map(path => import(path)));
    const canvas = { width: size, height };
    const bones = rig.humanTemplate(canvas);
    while (bones.length < boneCount) {
      const position = [8 + bones.length, 8];
      bones.push(rig.makeBone(canvas, { start: position, end: [position[0] + 8, position[1]] }));
    }
    const asset = await project.readImage(new File([project.base64ToBytes(pixels)], '試験パーツ.png'));
    const joints = rig.restGeometry({ bones });
    const distal = bones.filter(bone => /^(hand|toe)\./.test(bone.roleId ?? ''));
    const parts = Array.from({ length: count }, (_, i) => {
      const bone = count === 4 ? distal[i] : bones[i % boneCount];
      const world = joints.world.get(bone.id);
      return { ...project.makePart(asset, canvas), boneId: bone.id,
        x: count === 4 ? world.x : size * (0.12 + (i % 8) / 10),
        y: count === 4 ? world.y : height * (0.16 + Math.floor(i / 8) / 9),
        transform: { rotationDeg: 0, scaleX: 1, scaleY: 1, flipX: false } };
    });
    const value = project.editProject(project.newProject(), next => Object.assign(next, {
      canvas, bones, trialPose: [], parts, jointLinks: fit.humanTemplateLinks(bones),
    }), [asset]);
    const directory = await navigator.storage.getDirectory();
    const file = await directory.getFileHandle('fk.rigproject', { create: true });
    await project.writeProject(file, project.serializeProject(value));
    return Object.fromEntries(ik.ikChains(joints).map(chain => [chain.key,
      { ...ik.chainPoints(chain, joints.world), reach: chain.a.length + chain.b.length }]));
  }, { paths: ['../../phase2a/project.mjs', '../../phase4/rig.mjs', '../../phase5/ik.mjs', '../../phase4/fitHumanTemplate.mjs'].map(source),
    pixels: image(count === 4 ? 32 : 192).toString('base64'), size, height, count, boneCount });
}

async function verifyIk(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const canvas = page.locator('canvas');
  const click = id => page.locator('#' + id).click();
  const changeMode = value => page.locator('[data-rig-mode="' + value + '"]').click();
  const status = value => page.waitForFunction(text => document.querySelector('#status').textContent.includes(text), value);
  const handles = async () => JSON.parse(await canvas.getAttribute('data-ik-handles'));
  const handle = async key => (await handles()).find(item => item.key === key);
  const client = async ({ screen }) => {
    const box = await canvas.boundingBox();
    return [box.x + screen[0], box.y + screen[1]];
  };
  const stableHandle = async (key, point, tolerance = 0.01) => {
    await page.waitForFunction(({ key, point, tolerance }) => {
      const item = JSON.parse(document.querySelector('canvas').dataset.ikHandles).find(row => row.key === key);
      return item && Math.hypot(item.point[0] - point[0], item.point[1] - point[1]) <= tolerance;
    }, { key, point, tolerance });
  };
  const reached = value => page.waitForFunction(expected => document.querySelector('canvas').dataset.ikReachable === expected, value);
  const readSaved = async () => {
    await click('save');
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    return page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      return JSON.parse(await (await (await directory.getFileHandle('fk.rigproject')).getFile()).text());
    });
  };
  const fixture = await seedIkProject(page, 480, 4, 20, 600);
  await click('open');
  await status('プロジェクトを開きました');
  await click('actual');
  await changeMode('pose');
  await page.locator('#bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
  const fkAngle = page.locator('#pose-fields input[name="rotationDeg"]');
  await fkAngle.fill('-17');
  await fkAngle.blur();
  const fkSaved = await readSaved();
  await page.locator('#pose-method').selectOption('ik');
  assert.equal((await handles()).filter(item => item.key !== 'pelvis').length, 4);
  assert.deepEqual((await readSaved()).present.trialPose, fkSaved.present.trialPose);
  const offsetHandle = await handle('leftArm');
  const [x, y] = await client(offsetHandle);
  await page.mouse.move(x + 6, y - 4);
  await page.mouse.down();
  await stableHandle('leftArm', offsetHandle.point);
  await page.mouse.up();

  for (const [key, points] of Object.entries(fixture)) {
    const item = await handle(key);
    const [sx, sy] = await client(item);
    const target = item.point.map((value, index) => points.base[index] + (value - points.base[index]) * 0.72);
    await page.mouse.move(sx + 5, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 5 + target[0] - item.point[0], sy + target[1] - item.point[1], { steps: 8 });
    await stableHandle(key, target, 1);
    await page.mouse.up();
  }
  const bent = await readSaved();
  assert.equal(bent.past.length, fkSaved.past.length + 4);
  assert.equal(Object.keys(bent.present.ikBends).length, 4);
  await page.locator('#ik-chain').selectOption('leftArm');
  const flipPoint = (await handle('leftArm')).point;
  await click('ik-flip');
  await stableHandle('leftArm', flipPoint);
  assert.equal((await readSaved()).present.ikBends.leftArm.direction, -bent.present.ikBends.leftArm.direction);
  await click('undo');
  assert.deepEqual((await readSaved()).present, bent.present);
  await click('redo');
  const flipped = await readSaved();
  assert.equal(flipped.past.length, bent.past.length + 1);

  const ankle = await handle('rightLeg');
  const [ax, ay] = await client(ankle);
  await page.mouse.move(ax, ay);
  await page.mouse.down();
  await page.mouse.move(ax - 180, ay + 50, { steps: 6 });
  await reached('false');
  await canvas.screenshot({ path: out('ik-out-of-reach.png') });
  await page.mouse.move(ax, ay, { steps: 8 });
  await reached('true');
  await stableHandle('rightLeg', ankle.point, 1);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual((await readSaved()).present, flipped.present);

  for (const event of ['pointercancel', 'lostpointercapture', 'blur']) {
    const item = await handle('rightLeg');
    const [sx, sy] = await client(item);
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      canvas.addEventListener('pointerdown', event => { canvas.dataset.testPointer = event.pointerId; }, { once: true });
    });
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(sx + 10, sy - 15, { steps: 4 });
    await reached('true');
    await page.evaluate(type => {
      const canvas = document.querySelector('canvas');
      const pointerId = Number(canvas.dataset.testPointer);
      if (type === 'blur') window.dispatchEvent(new Event('blur'));
      else if (type === 'lostpointercapture') canvas.releasePointerCapture(pointerId);
      else canvas.dispatchEvent(new PointerEvent(type, { pointerId }));
    }, event);
    await page.mouse.up();
    await stableHandle('rightLeg', item.point);
    assert.deepEqual((await readSaved()).present, flipped.present);
  }

  await changeMode('bones');
  await page.locator('#bone-tree').getByRole('button', { name: '右足先', exact: true }).click();
  await page.locator('#bone-fields input[name="locked"]').check();
  await changeMode('pose');
  await page.locator('#ik-chain').selectOption('rightLeg');
  assert.match(await page.locator('#ik-status').textContent(), /ロック/);
  assert.equal(await page.locator('#ik-flip').isDisabled(), true);
  await click('undo');
  assert.equal((await handle('rightLeg')).reason, '');

  const item = await handle('leftArm');
  await page.mouse.move(...await client(item));
  await page.mouse.wheel(0, -320);
  await page.waitForFunction(() => document.querySelector('#zoom').textContent.includes('162'));
  await page.keyboard.down('Space');
  await page.mouse.down();
  const [px, py] = await client(item);
  await page.mouse.move(px + 32, py - 24, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  const zoomed = await handle('leftArm');
  const [zx, zy] = await client(zoomed);
  await page.mouse.move(zx + 8, zy - 3);
  await page.mouse.down();
  await stableHandle('leftArm', zoomed.point);
  await page.mouse.move(zx + 14, zy - 23, { steps: 7 });
  await stableHandle('leftArm', [zoomed.point[0] + 6 / Math.exp(0.48), zoomed.point[1] - 20 / Math.exp(0.48)], 1);
  await page.mouse.up();
  const final = await readSaved();
  await canvas.screenshot({ path: out('ik-chrome.png') });
  if (process.argv.includes('--ik-p1')) {
    await page.locator('#ik-chain').selectOption('leftArm');
    await page.locator('#ik-precision summary').click();
    const xField = page.locator('#ik-x');
    const yField = page.locator('#ik-y');
    const before = (await handle('leftArm')).point;
    const xTarget = before[0] - 3.125;
    await xField.fill(String(xTarget));
    await xField.press('Enter');
    await stableHandle('leftArm', [xTarget, before[1]]);
    assert.equal(await xField.inputValue(), xTarget.toFixed(2));
    assert.equal(await yField.inputValue(), before[1].toFixed(2));
    await yField.focus();
    await page.keyboard.press('ArrowRight');
    await stableHandle('leftArm', [xTarget, before[1]]);
    await yField.blur();
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('ArrowLeft');
    await stableHandle('leftArm', [xTarget - 1, before[1]]);
    await page.keyboard.press('Shift+ArrowUp');
    await stableHandle('leftArm', [xTarget - 1, before[1] - 10]);
    await page.locator('#ik-guides').check();
    assert.equal(await canvas.getAttribute('data-ik-guide'), 'true');
    await canvas.screenshot({ path: out('ik-guides.png') });
    await page.locator('#ik-guides').uncheck();
    const adjusted = await readSaved();
    assert.equal(adjusted.past.length, final.past.length + 3);
    await click('ik-reset');
    await stableHandle('leftArm', fixture.leftArm.end);
    const reset = await readSaved();
    assert.equal(reset.past.length, adjusted.past.length + 1);
    assert.equal(reset.present.ikBends.leftArm, undefined);
    await click('undo');
    assert.deepEqual((await readSaved()).present, adjusted.present);
    for (let i = 0; i < 3; i++) await click('undo');
    assert.deepEqual((await readSaved()).present, final.present);
  }
  await page.locator('#pose-method').selectOption('fk');
  assert.deepEqual((await readSaved()).present, final.present);
  await click('open');
  await status('プロジェクトを開きました');
  await changeMode('pose');
  await page.locator('#pose-method').selectOption('ik');
  assert.deepEqual((await readSaved()).present, final.present);
  assert.deepEqual(final.present.bones, bent.present.bones);
  assert.deepEqual(final.present.parts, bent.present.parts);
  const download = page.waitForEvent('download');
  await click('export');
  await (await download).saveAs(out('ik-character.rigpreview'));
  const runtime = await readRuntime(out('ik-character.rigpreview'));
  assert.deepEqual(runtime.character.trialPose, final.present.trialPose);
  assert.equal(Object.hasOwn(runtime.character, 'ikBends'), false);
  assert.equal(runtime.character.parts.length, 4);
  assert.deepEqual(errors, []);
  return { fourLimbs: true, switchKeepsPose: true, noStartJump: true, outAndBack: true, cancelled: 4,
    zoomAndPan: true, lockedDistal: true, undoRedo: true, savedAndExported: true, history: final.past.length,
    precision: process.argv.includes('--ik-p1') };
}

async function seedPoseLibrary(page, count) {
  return page.evaluate(async ({ paths, count }) => {
    const [projectOps, poses] = await Promise.all(paths.map(path => import(path)));
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle('fk.rigproject');
    const previous = await projectOps.parseProject(await handle.getFile());
    const state = previous.present, key = await poses.identifyPoseRig(state);
    const revisions = {};
    for (let i = 0; i < count; i++) {
      const bone = state.bones.find(item => item.roleId === 'forearm.left');
      const trialPose = [{ boneId: bone.id, rotationDeg: i % 39 + 1 }];
      revisions['revision-' + i] = poses.snapshotPose({ ...state, trialPose }, key, '試験ポーズ ' + (i + 1));
    }
    const next = projectOps.editProject(previous, state => { state.savedPoses = Object.keys(revisions); }, [], {}, revisions);
    const file = projectOps.serializeProject(next);
    await projectOps.writeProject(handle, file);
    return { bytes: file.size, records: Object.keys(next.savedPoseRecords).length };
  }, { paths: [source('../../phase2a/project.mjs'), source('../../phase5/savedPoses.mjs')], count });
}

async function measureIk(page, scenario = 'single', libraryCount = 0) {
  const results = [];
  const canvas = page.locator('canvas');
  const status = text => page.waitForFunction(value => document.querySelector('#status').textContent.includes(value), text);
  for (const [size, count, boneCount] of [[1024, 30, 20], [2048, 50, 40]]) {
    const fixture = await seedIkProject(page, size, count, boneCount);
    if (libraryCount) await seedPoseLibrary(page, libraryCount);
    await page.locator('#open').click();
    await status('プロジェクトを開きました');
    await page.locator('#fit').click();
    await page.locator('[data-rig-mode="pose"]').click();
    let setupHistory = libraryCount ? 2 : 1;
    if (scenario === 'limits') {
      await page.locator('#bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
      await page.locator('#pose-limits summary').click();
      await page.locator('#pose-limit-enabled').check();
      await page.locator('#pose-limit-min').fill('-20');
      await page.locator('#pose-limit-max').fill('20');
      await page.locator('#pose-limit-save').click();
      setupHistory++;
    }
    await page.locator('#pose-method').selectOption('ik');
    if (libraryCount) await page.locator('#pose-library > summary').click();
    const waist = ['both', 'four', 'blocked'].includes(scenario);
    if (waist) {
      await page.locator('#ik-contact-both').click();
      setupHistory++;
    }
    if (scenario === 'four') {
      await page.locator('#ik-more summary').click();
      await page.locator('#ik-pin-hands').click();
      setupHistory++;
    }
    if (scenario === 'angle') {
      await page.locator('#ik-fixed-angle summary').click();
      await page.locator('#ik-pin-angle').click();
      setupHistory++;
    }
    const box = await canvas.boundingBox();
    const handle = JSON.parse(await canvas.getAttribute('data-ik-handles')).find(item => item.key === (waist ? 'pelvis' : 'leftArm'));
    const [clientX, clientY] = [box.x + handle.screen[0], box.y + handle.screen[1]];
    const scale = Number.parseInt(await page.locator('#zoom').textContent(), 10) / 100;
    const { base, end, reach } = fixture.leftArm;
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      canvas.addEventListener('pointerdown', event => { canvas.dataset.testPointer = event.pointerId; }, { once: true });
    });
    await page.mouse.move(clientX, clientY);
    await page.mouse.down();
    const measurements = await page.evaluate(async ({ clientX, clientY, base, end, reach, scale, size, waist, scenario }) => {
      const canvas = document.querySelector('canvas');
      const pointerId = Number(canvas.dataset.testPointer);
      const intervals = [], solve = [], drawing = [];
      const distance = Math.hypot(end[0] - base[0], end[1] - base[1]);
      let previous, reachableFrames = 0, clampedFrames = 0;
      await new Promise(resolve => {
        function frame(time) {
          if (previous !== undefined) {
            intervals.push(time - previous);
            if (canvas.dataset.ikSolveMs !== '') {
              solve.push(Number(canvas.dataset.ikSolveMs));
              drawing.push(Number(canvas.dataset.renderMs));
              const blocked = waist ? canvas.dataset.ikBlocked === 'true' : canvas.dataset.ikReachable === 'false';
              if (blocked) clampedFrames++;
              else reachableFrames++;
            }
          }
          if (intervals.length === 240) { resolve(); return; }
          previous = time;
          const factor = ((0.9 + Math.sin(intervals.length / 10) * 0.27) * reach / distance - 1) * scale;
          const dx = waist ? Math.sin(intervals.length / 14) * size * 0.005 * scale : (end[0] - base[0]) * factor;
          const dy = waist ? (0.045 + Math.sin(intervals.length / 10) * (scenario === 'blocked' ? 0.15 : 0.024)) * size * scale :
            (end[1] - base[1]) * factor;
          canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId, buttons: 1,
            clientX: clientX + dx, clientY: clientY + dy }));
          requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      });
      const p95 = values => values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
      return { fps: 1000 * intervals.length / intervals.reduce((sum, value) => sum + value, 0),
        frameP95Ms: p95(intervals), solveAndFkP95Ms: p95(solve), drawP95Ms: p95(drawing),
        frames: intervals.length, reachableFrames, clampedFrames,
        sourceTextures: Number(canvas.dataset.sourceTextures), maskedTextures: Number(canvas.dataset.maskedTextures) };
    }, { clientX, clientY, base, end, reach, scale, size, waist, scenario });
    await page.mouse.up();
    assert.equal(measurements.frames, 240);
    assert.ok(measurements.reachableFrames > 0, JSON.stringify({ scenario, measurements }));
    if (scenario === 'blocked' || !waist) assert.ok(measurements.clampedFrames > 0, JSON.stringify({ scenario, measurements }));
    assert.equal(measurements.sourceTextures, 1);
    assert.equal(measurements.maskedTextures, 0);
    await page.locator('#save').click();
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    const history = await page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      const project = JSON.parse(await (await (await directory.getFileHandle('fk.rigproject')).getFile()).text());
      return project.past.length;
    });
    assert.equal(history, setupHistory + 1);
    results.push({ scenario, size, count, boneCount, libraryCount, ...measurements, dragHistoryEntries: history - setupHistory });
  }
  return results;
}

async function verifyPins(page) {
  const canvas = page.locator('canvas');
  const $ = id => page.locator('#' + id);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const status = text => page.waitForFunction(value => document.querySelector('#status').textContent.includes(value), text);
  const select = key => $('ik-chain').selectOption(key);
  const handle = async key => JSON.parse(await canvas.getAttribute('data-ik-handles')).find(item => item.key === key);
  const screen = async key => {
    const box = await canvas.boundingBox();
    const point = (await handle(key)).screen;
    return [box.x + point[0], box.y + point[1]];
  };
  const save = async () => {
    await $('save').click();
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    return page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      return JSON.parse(await (await (await dir.getFileHandle('fk.rigproject')).getFile()).text());
    });
  };
  async function exportPose(name) {
    const downloaded = page.waitForEvent('download');
    await $('export').click();
    await (await downloaded).saveAs(out('phase5b-' + name + '.rigpreview'));
    const result = await readRuntime(out('phase5b-' + name + '.rigpreview'));
    assert.equal(Object.hasOwn(result.character, 'ikPins'), false);
    assert.equal(Object.hasOwn(result.character, 'poseLimits'), false);
  }
  const mode = value => page.locator('[data-rig-mode="' + value + '"]').click();
  const selectBone = name => $('bone-tree').getByRole('button', { name, exact: true }).click();
  const dragStart = async (key, offset = [0, 0]) => {
    const point = (await screen(key)).map((value, i) => value + offset[i]);
    await page.mouse.move(...point);
    await page.mouse.down();
    return point;
  };
  const dragTo = ([x, y], dx, dy) => page.mouse.move(x + dx, y + dy, { steps: 8 });
  const waitMove = async (key, before) => page.waitForFunction(({ key, before }) => {
    const now = JSON.parse(document.querySelector('canvas').dataset.ikHandles).find(handle => handle.key === key)?.point;
    return now && Math.hypot(now[0] - before[0], now[1] - before[1]) > 2;
  }, { key, before }, { timeout: 4000 }).catch(async error => {
    throw new Error(await $('status').textContent(), { cause: error });
  });
  const waistDrag = async (dx, dy) => {
    const before = (await handle('pelvis')).point;
    const point = await dragStart('pelvis', [5, -4]);
    assert.deepEqual((await handle('pelvis')).point, before);
    await dragTo(point, dx, dy);
    await waitMove('pelvis', before);
    await page.mouse.up();
    return save();
  };
  const max = { positionPx: 0, angleDeg: 0 };
  function verifyErrors(state) {
    const geometry = restGeometry(state), world = poseWorld(state, geometry.graph);
    for (const chain of ikChains(geometry)) {
      const pin = state.ikPins?.[chain.key];
      if (pin?.point) {
        const end = chainPoints(chain, world).end;
        max.positionPx = Math.max(max.positionPx, Math.hypot(end[0] - pin.point[0], end[1] - pin.point[1]));
      }
      if (pin?.angle) max.angleDeg = Math.max(max.angleDeg,
        Math.abs(degrees(world.get(pin.angle.boneId).angle - pin.angle.worldDeg * Math.PI / 180)));
    }
    assert.ok(max.positionPx <= 1e-6);
    assert.ok(max.angleDeg <= 1e-5);
  }
  await seedIkProject(page, 480, 4, 20, 600);
  await $('open').click();
  await status('プロジェクトを開きました');
  await $('actual').click();
  await mode('pose');
  await exportPose('initial');
  await selectBone('左前腕');
  await $('pose-limits').locator('summary').click();
  await $('pose-limit-enabled').check();
  await $('pose-limit-min').fill('-35');
  await $('pose-limit-max').fill('35');
  await $('pose-limit-save').click();
  const angleField = $('pose-fields').locator('input[name="rotationDeg"]');
  await angleField.fill('95');
  await angleField.blur();
  await status('回転範囲の端');
  assert.equal(Number(await angleField.inputValue()), 35);
  const limited = await save();
  assert.equal(limited.present.trialPose.at(-1).rotationDeg, 35);
  if (process.argv.includes('--ik-pins-p1')) {
    await $('pose-limit-arc').check();
    assert.equal(await canvas.getAttribute('data-pose-limit-arc'), 'true');
  }
  await angleField.fill('12');
  await angleField.blur();
  await $('pose-method').selectOption('ik');
  await exportPose('arm');
  for (const key of ['leftLeg', 'rightLeg']) {
    await select(key);
    await $('ik-contact').click();
    const marker = await handle(key);
    assert.ok(marker.pinned && marker.anglePinned);
  }
  const squat = await waistDrag(0, 38);
  verifyErrors(squat.present);
  await exportPose('squat');
  await canvas.screenshot({ path: out('phase5b-squat.png') });
  const lateral = await waistDrag(14, -9);
  verifyErrors(lateral.present);
  const rejected = await dragStart('pelvis');
  await dragTo(rejected, 310, -170);
  await status('位置を保てません');
  await dragTo(rejected, -8, 10);
  await status('固定を保って動かせます');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual((await save()).present, lateral.present);
  await $('undo').click();
  assert.deepEqual((await save()).present, squat.present);
  await $('redo').click();
  assert.deepEqual((await save()).present, lateral.present);
  await $('pose-method').selectOption('fk');
  assert.equal((await handle('rightLeg')).pinned, true);
  assert.deepEqual((await save()).present, lateral.present);
  await $('pose-method').selectOption('ik');
  await select('leftLeg');
  await $('ik-pin-position').click();
  await $('ik-fixed-angle').locator('summary').click();
  await $('ik-pin-angle').click();
  const oneFoot = await waistDrag(-8, 9);
  verifyErrors(oneFoot.present);
  assert.equal(Object.keys(oneFoot.present.ikPins).length, 1);
  await exportPose('one-foot');
  await select('leftLeg');
  await $('ik-contact').click();
  for (const key of ['leftArm', 'rightArm']) {
    await select(key);
    await $('ik-pin-position').click();
  }
  const four = await waistDrag(4, 4);
  verifyErrors(four.present);
  assert.equal(Object.keys(four.present.ikPins).length, 4);
  await exportPose('four-pins');
  await select('rightLeg');
  if (!(await $('ik-fixed-angle').getAttribute('open') !== null)) await $('ik-fixed-angle').locator('summary').click();
  const angle = Number(await $('ik-angle-value').inputValue());
  await $('ik-angle-value').fill(String(angle + 7));
  await $('ik-apply-angle').click();
  const anglePinned = await save();
  verifyErrors(anglePinned.present);
  assert.notEqual(anglePinned.present.ikPins.rightLeg.angle.worldDeg, four.present.ikPins.rightLeg.angle.worldDeg);
  await exportPose('shoe');
  await $('open').click();
  await status('プロジェクトを開きました');
  await mode('pose');
  await $('pose-method').selectOption('ik');
  assert.deepEqual((await save()).present, anglePinned.present);
  const p1 = process.argv.includes('--ik-pins-p1');
  if (p1) {
    await $('actual').click();
    await $('ik-unpin-all').click();
    assert.equal((await save()).present.ikPins, undefined);
    await $('ik-contact-left').click();
    assert.equal((await handle('leftLeg')).anglePinned, true);
    await $('ik-contact-right').click();
    assert.equal((await handle('rightLeg')).anglePinned, true);
    await $('ik-unpin-all').click();
    const before = await save();
    await $('ik-contact-both').click();
    const both = await save();
    assert.equal(both.past.length, before.past.length + 1);
    assert.equal(Object.keys(both.present.ikPins).length, 2);
    await $('ik-more').locator('summary').click();
    await $('ik-pin-hands').click();
    assert.equal(Object.keys((await save()).present.ikPins).length, 4);
    await $('ik-unpin-positions').click();
    assert.ok(Object.values((await save()).present.ikPins).every(pin => !pin.point && pin.angle));
    await $('ik-unpin-angles').click();
    assert.equal((await save()).present.ikPins, undefined);
    await $('ik-ground').check();
    const beforeGuide = Number(await canvas.getAttribute('data-ground-y'));
    const waist = await handle('pelvis');
    const [wx, wy] = await screen('pelvis');
    await page.mouse.move(wx + 100, wy + beforeGuide - waist.point[1]);
    await page.mouse.down();
    await page.mouse.move(wx + 100, wy + beforeGuide - waist.point[1] + 15);
    await page.mouse.up();
    assert.equal(Number(await canvas.getAttribute('data-ground-y')), beforeGuide + 15);
    assert.equal((await save()).present.groundGuide.y, beforeGuide + 15);
    await $('ik-ground').uncheck();
    await $('ik-contact-both').click();
    await page.mouse.move(...await screen('pelvis'));
    await page.mouse.wheel(0, -270);
    await page.waitForFunction(() => document.querySelector('#zoom').textContent.includes('150'));
    const [px, py] = await screen('pelvis');
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(px + 18, py - 20, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    verifyErrors((await waistDrag(0, 12)).present);
    await mode('bones');
    await selectBone('ルート');
    await $('bone-fields').locator('input[name="locked"]').check();
    await mode('pose');
    assert.match((await handle('pelvis')).reason, /ロック/);
  }
  assert.deepEqual(errors, []);
  return { squat: true, lateral: true, oneFoot: true, fourPins: true, anglePinned: true,
    boundaryAndCancel: true, modeHistoryAndReload: true, p1, max };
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

async function verifyJointEditing(page) {
  const click = id => page.locator('#' + id).click();
  const choose = name => page.locator('#bone-tree').getByRole('button', { name, exact: true }).click();
  const field = key => page.locator('#bone-fields [name="' + key + '"]');
  const point = async end => Promise.all(['X', 'Y'].map(async axis => Number(await field(end + axis).inputValue())));
  const near = (a, b, tolerance = 0.025) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) <= tolerance,
    JSON.stringify({ actual: a, expected: b }));
  await page.locator('#original-file').setInputFiles({ name: '関節確認.png', mimeType: 'image/png', buffer: image(384) });
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('原画を読み込みました'));
  await page.locator('[data-rig-mode="bones"]').click();
  await click('human-template');
  await click('actual');
  await page.locator('#joint-snap').uncheck();
  const box = await page.locator('canvas').boundingBox();
  const center = [box.x + box.width / 2, box.y + box.height / 2];
  const toScreen = ([x, y], zoom = 1, pan = [0, 0]) => [center[0] + (x - 192) * zoom + pan[0],
    center[1] + (y - 192) * zoom + pan[1]];
  async function drag(from, delta, during) {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0] + delta[0], from[1] + delta[1], { steps: 5 });
    if (during) await during();
    await page.mouse.up();
  }
  await choose('右上腕');
  const shoulder = await point('start');
  const armLength = Number(await field('length').inputValue());
  await page.locator('#rest-tool').selectOption('move');
  await drag(center, [20, -15]);
  near(await point('start'), [shoulder[0] + 20, shoulder[1] - 15]);
  await click('undo');
  await page.locator('#rest-tool').selectOption('scale');
  await drag(center, [0, -36]);
  assert.ok(Math.abs(Number(await field('length').inputValue()) - armLength * Math.exp(0.2)) < 0.025);
  await click('undo');
  await page.locator('#rest-tool').selectOption('joint');

  for (const [name, linked] of [['右上腕', '右肩'], ['右前腕', '右上腕'], ['右手', '右前腕'],
    ['右太もも', null], ['右すね', '右太もも'], ['右足先', '右すね']]) {
    await choose(name);
    const initial = await point('start'), end = await point('end');
    const from = toScreen(initial);
    await page.mouse.move(...from);
    assert.equal(await page.locator('canvas').evaluate(canvas => canvas.style.cursor), 'grab');
    await drag([from[0] + 3, from[1]], [7, -4], async () => {
      near(await point('start'), [initial[0] + 7, initial[1] - 4], 0.04);
      near(await point('end'), end, 0.04);
    });
    if (linked) {
      await choose(linked);
      near(await point('end'), [initial[0] + 7, initial[1] - 4], 0.04);
    }
  }

  const deltaY = -320, zoom = Math.exp(-deltaY * 0.0015), pan = [22, -14];
  await page.mouse.move(...center);
  await page.mouse.wheel(0, deltaY);
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#zoom').value) > 150);
  await page.keyboard.down('Space');
  await drag(center, pan);
  await page.keyboard.up('Space');
  await choose('右すね');
  const knee = await point('start'), ankle = await point('end');
  await page.locator('#joint-link').selectOption('xy');
  await drag(toScreen(knee, zoom, pan), [8, 5]);
  const newKnee = await point('start');
  near(newKnee, [knee[0] + 8 / zoom, knee[1] + 5 / zoom], 0.25);
  near(await point('end'), ankle);
  await choose('左すね');
  near(await point('start'), [384 - newKnee[0], newKnee[1]]);
  await click('undo');
  await choose('右すね');
  near(await point('start'), knee);
  await click('redo');
  near(await point('start'), newKnee);
  const start = toScreen(newKnee, zoom, pan);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(start[0] + 12, start[1]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  near(await point('start'), newKnee);
  await click('save');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
  await click('open');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('プロジェクトを開きました'));
  await page.locator('[data-rig-mode="bones"]').click();
  await choose('右すね');
  near(await point('start'), newKnee);
  await page.locator('canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Shift+ArrowRight');
  near(await point('start'), [newKnee[0] + 10, newKnee[1]]);
  await page.keyboard.press('ArrowUp');
  near(await point('start'), [newKnee[0] + 10, newKnee[1] - 1]);
  await click('undo');
  await click('undo');
  near(await point('start'), newKnee);
  async function set(name, value) {
    await field(name).fill(String(value));
    await field(name).blur();
  }
  await page.locator('#joint-link').selectOption('off');
  await set('startX', 143.25);
  await set('startY', 247.25);
  await choose('左すね');
  await set('startX', 220.5);
  await set('startY', 262.75);
  await choose('右すね');
  await page.screenshot({ path: out('joint-height-guide.png') });
  await click('average-joint-height');
  near(await point('start'), [143.25, 255]);
  await choose('左すね');
  near(await point('start'), [220.5, 255]);
  await click('undo');
  await choose('右すね');
  await click('copy-joint-height');
  await choose('左すね');
  near(await point('start'), [220.5, 247.25]);
  await click('undo');
  await click('average-all-heights');
  near(await point('start'), [220.5, 255]);
  await click('undo');
  near(await point('start'), [220.5, 262.75]);
  await page.locator('#joint-link').selectOption('y');
  await choose('右すね');
  await set('startY', 250.375);
  near(await point('start'), [143.25, 250.375]);
  await choose('左すね');
  near(await point('start'), [220.5, 250.375]);
  return { joints: 6, zoom, pan, mirror: true, heightOnly: true, copyAndAverage: true, undoRedo: true, cancel: true, reopened: true };
}

async function verifyRigReference(page) {
  const click = id => page.locator('#' + id).click();
  const status = text => page.waitForFunction(text => document.querySelector('#status').textContent.includes(text), text);
  const field = name => page.locator('#rig-reference-fields [name="' + name + '"]');
  const file = (name, buffer) => ({ name, mimeType: 'image/png', buffer });
  await page.locator('#original-file').setInputFiles(file('原画.png', image(384)));
  await status('原画を読み込みました');
  await page.locator('#parts-file').setInputFiles(file('パーツ.png', image(128)));
  await status('枚のパーツを取り込みました');
  await page.locator('[data-rig-mode="bones"]').click();
  await click('human-template');
  await click('actual');
  const box = await page.locator('canvas').boundingBox();
  const left = box.x + (box.width - 384) / 2, top = box.y + (box.height - 384) / 2;
  async function pixel(name, x, y) {
    const path = out('reference-' + name + '.png');
    await page.screenshot({ path, scale: 'css' });
    const { width, data } = readPngRgba(path);
    const index = 4 * (Math.floor(top + y) * width + Math.floor(left + x));
    return [...data.subarray(index, index + 3)];
  }
  const samples = [[40, 136], [100, 136]];
  const baseline = [];
  for (const [i, [x, y]] of samples.entries()) baseline.push(await pixel('base-' + i, x, y));
  const texture = new Uint8Array(192 * 96 * 4);
  for (let i = 0; i < texture.length; i += 4) {
    const x = i / 4 % 192;
    texture.set(x >= 46 && x <= 53 ? [255, 36, 40, 255] : [0, 0, 0, 255], i);
  }
  const reference = encodePngRgba({ width: 192, height: 96, data: texture });
  await page.locator('#rig-reference-file').setInputFiles(file('黒背景の骨格.png', reference));
  await status('骨格参照画像を読み込みました');
  assert.equal(Number(await field('scale').inputValue()), 200);
  assert.equal(Number(await field('y').inputValue()), 96);
  const normal = await pixel('normal', ...samples[0]);
  assert.ok(normal.some((value, i) => value < baseline[0][i] - 20));
  await field('blend').selectOption('screen');
  const black = await pixel('screen-background', ...samples[0]);
  const red = await pixel('screen-marker', ...samples[1]);
  assert.ok(black.every((value, i) => Math.abs(value - baseline[0][i]) <= 2), JSON.stringify({ black, baseline: baseline[0] }));
  assert.ok(red[0] > baseline[1][0] + 10, JSON.stringify({ red, baseline: baseline[1] }));
  await page.locator('#rest-tool').selectOption('reference');
  await page.mouse.move(left + 64, top + 140);
  await page.mouse.down();
  await page.mouse.move(left + 76, top + 149, { steps: 4 });
  await page.mouse.up();
  assert.equal(Number(await field('x').inputValue()), 12);
  assert.equal(Number(await field('y').inputValue()), 105);
  await field('visible').uncheck();
  assert.ok((await pixel('hidden', ...samples[0])).every((value, i) => Math.abs(value - baseline[0][i]) <= 2));
  await field('visible').check();
  await field('opacity').fill('42');
  await field('opacity').blur();
  await field('locked').check();
  assert.ok(await field('scale').isDisabled());
  await click('save');
  await status('保存しました');
  await click('open');
  await status('プロジェクトを開きました');
  await page.locator('[data-rig-mode="bones"]').click();
  assert.equal(await field('blend').inputValue(), 'screen');
  assert.equal(Number(await field('x').inputValue()), 12);
  assert.equal(Number(await field('opacity').inputValue()), 42);
  assert.ok(await field('locked').isChecked());
  const download = page.waitForEvent('download');
  await click('export');
  await (await download).saveAs(out('reference-omission.rigpreview'));
  const runtime = await readRuntime(out('reference-omission.rigpreview'));
  assert.equal(runtime.images.size, 1);
  assert.equal(runtime.character.parts.length, 1);
  assert.equal(Object.hasOwn(runtime.character, 'rigReference'), false);
  await click('remove-rig-reference');
  assert.equal(await page.locator('#rig-reference-fields').isVisible(), false);
  await click('undo');
  assert.equal(await page.locator('#rig-reference-fields').isVisible(), true);
  return { normal, screenBackground: black, screenMarker: red, locked: true, reopened: true, exportedImages: runtime.images.size };
}

async function verifyJointSnapping(page) {
  const click = id => page.locator('#' + id).click();
  const choose = name => page.locator('#bone-tree').getByRole('button', { name, exact: true }).click();
  const field = name => page.locator('#bone-fields [name="' + name + '"]');
  const axis = async name => Number(await field('start' + name).inputValue());
  const near = (actual, expected, tolerance = 0.025) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, JSON.stringify({ actual, expected }));
  await page.locator('#original-file').setInputFiles({ name: 'スナップ確認.png', mimeType: 'image/png', buffer: image(384) });
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('原画を読み込みました'));
  await page.locator('[data-rig-mode="bones"]').click();
  await click('human-template');
  await click('actual');
  assert.ok(await page.locator('#joint-snap').isChecked());
  assert.equal(await page.locator('#joint-link').inputValue(), 'off');
  const markerCount = async () => Number(await page.locator('canvas').getAttribute('data-midpoint-markers'));
  await choose('右手');
  assert.equal(await markerCount(), 4);
  await page.screenshot({ path: out('automatic-midpoints-wrist.png') });
  const box = await page.locator('canvas').boundingBox();
  const center = [box.x + box.width / 2, box.y + box.height / 2];
  const screen = ([x, y], zoom = 1, pan = [0, 0]) => [center[0] + (x - 192) * zoom + pan[0],
    center[1] + (y - 192) * zoom + pan[1]];
  async function set(x, y) {
    for (const [name, value] of [['startX', x], ['startY', y]]) {
      await field(name).fill(String(value));
      await field(name).blur();
    }
  }
  await choose('左すね');
  await set(222, 260.5);
  await choose('右すね');
  await set(145, 230);
  await page.mouse.move(...screen([145, 230]));
  await page.mouse.down();
  await page.mouse.move(...screen([145, 252.5]));
  near(await axis('Y'), 260.5);
  await page.keyboard.down('Alt');
  near(await axis('Y'), 252.5, 0.75);
  await page.keyboard.up('Alt');
  near(await axis('Y'), 260.5);
  await page.mouse.move(...screen([145, 273.5]));
  near(await axis('Y'), 260.5);
  await page.mouse.move(...screen([145, 278.5]));
  near(await axis('Y'), 278.5, 0.75);
  await page.mouse.move(...screen([145, 273.5]));
  near(await axis('Y'), 273.5, 0.75);
  await page.mouse.move(...screen([145, 254.5]));
  near(await axis('Y'), 260.5);
  await page.mouse.up();
  await click('save');
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
  const saved = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    return JSON.parse(await (await (await dir.getFileHandle('fk.rigproject')).getFile()).text());
  });
  const { points } = restGeometry(saved.present);
  const endpoint = (role, end) => points.get(jointKey(saved.present.bones.find(bone => bone.roleId === role).id, end));
  near(endpoint('shin.left', 'start')[1], endpoint('shin.right', 'start')[1], 1e-12);
  near(endpoint('shin.left', 'start')[0], 222, 1e-12);
  near(endpoint('shin.right', 'start')[1], endpoint('thigh.right', 'end')[1], 1e-12);
  await choose('左すね');
  near(await axis('X'), 222);
  near(await axis('Y'), 260.5);
  await click('undo');
  await choose('右すね');
  near(await axis('Y'), 230);

  const midpointSelect = page.locator('#joint-midpoint');
  await midpointSelect.selectOption('shoulders');
  const beforeAxis = await axis('Y');
  await click('use-midpoint-axis');
  near(Number(await page.locator('#symmetry-axis').inputValue()), 192);
  near(await axis('Y'), beforeAxis);
  await midpointSelect.selectOption('hips');
  await click('use-midpoint-axis');
  near(Number(await page.locator('#symmetry-axis').inputValue()), 192);
  await click('pick-midpoint');
  await page.mouse.click(...screen([100, 200]));
  await page.mouse.click(...screen([180, 300]));
  assert.equal(await midpointSelect.inputValue(), 'custom');
  await click('use-midpoint-axis');
  const axisX = Number(await page.locator('#symmetry-axis').inputValue());
  near(axisX, 140, 0.75);
  near(await axis('Y'), beforeAxis);

  const wheel = -320, zoom = Math.exp(-wheel * 0.0015), pan = [22, -14];
  await page.mouse.move(...center);
  await page.mouse.wheel(0, wheel);
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#zoom').value) > 150);
  await page.keyboard.down('Space');
  await page.mouse.move(...center);
  await page.mouse.down();
  await page.mouse.move(center[0] + pan[0], center[1] + pan[1]);
  await page.mouse.up();
  await page.keyboard.up('Space');
  await page.mouse.move(...screen([145, 230], zoom, pan));
  await page.mouse.down();
  await page.mouse.move(...screen([axisX + 5, 245], zoom, pan), { steps: 4 });
  near(await axis('X'), axisX);
  near(await axis('Y'), 250, 0.75);
  await page.screenshot({ path: out('joint-midpoint-snap.png') });
  await page.mouse.up();
  await click('undo');
  near(await axis('Y'), 230);
  await midpointSelect.selectOption('off');
  await page.locator('#joint-snap').uncheck();
  await page.mouse.move(...screen([145, 230], zoom, pan));
  await page.mouse.down();
  await page.mouse.move(...screen([145, 257], zoom, pan));
  near(await axis('Y'), 257, 0.75);
  await page.mouse.up();
  await midpointSelect.selectOption('auto');
  await page.locator('#joint-snap').check();
  await set(145, 230);
  const toggle = page.locator('#toggle-midpoint');
  assert.equal(await toggle.textContent(), 'この中間点を隠す');
  const target = [156.672, 260.16];
  const nearby = [target[0] + 3, target[1] - 2];
  async function dragNearMidpoint() {
    await page.mouse.move(...screen([145, 230], zoom, pan));
    await page.mouse.down();
    await page.mouse.move(...screen(nearby, zoom, pan));
    await page.mouse.up();
  }
  await dragNearMidpoint();
  near(await axis('X'), target[0]);
  near(await axis('Y'), target[1]);
  await click('undo');
  await toggle.click();
  assert.equal(await toggle.textContent(), 'この中間点を再表示');
  assert.equal(await markerCount(), 3);
  await choose('左すね');
  assert.equal(await markerCount(), 3);
  assert.equal(await toggle.textContent(), 'この中間点を隠す');
  await choose('右すね');
  await dragNearMidpoint();
  near(await axis('X'), nearby[0], 0.75);
  await click('undo');
  await toggle.click();
  assert.equal(await markerCount(), 4);
  await dragNearMidpoint();
  near(await axis('X'), target[0]);
  near(await axis('Y'), target[1]);
  return { zoom, pan, opposite: true, hysteresis: true, alt: true, midpoint: true,
    axisPreservesJoints: true, disable: true, automaticMidpoint: true, individualHideAndRestore: true };
}

async function verifyHumanFitting(page) {
  const click = id => page.locator('#' + id).click();
  const status = text => page.waitForFunction(text => document.querySelector('#status').textContent.includes(text), text);
  const samples = [
    { width: 500, height: 600, marks: [[210, 80], [215, 295], [163, 145], [260, 150],
      [180, 520], [259, 556], [132, 230], [302, 235], [185, 415], [257, 427]] },
    { width: 550, height: 640, marks: [[344, 126], [320, 330], [272, 189], [399, 167],
      [240, 531], [380, 545], [220, 260], [425, 246], [262, 415], [350, 448]] },
  ];
  const results = [];
  for (const [index, sample] of samples.entries()) {
    const png = await page.evaluate(({ width, height, marks }) => {
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const ctx = canvas.getContext('2d');
      ctx.strokeStyle = '#283a57';
      ctx.lineWidth = 13;
      ctx.lineCap = 'round';
      for (const chain of [[0, 2, 3, 0, 1], [2, 6], [3, 7], [1, 8, 4], [1, 9, 5]]) {
        ctx.beginPath();
        ctx.moveTo(...marks[chain[0]]);
        for (const id of chain.slice(1)) ctx.lineTo(...marks[id]);
        ctx.stroke();
      }
      ctx.fillStyle = '#e85c70';
      for (const point of marks) { ctx.beginPath(); ctx.arc(...point, 6, 0, 2 * Math.PI); ctx.fill(); }
      return canvas.toDataURL().split(',')[1];
    }, sample);
    if (index) {
      await click('new');
      await status('新規プロジェクトを作成しました');
    }
    await page.locator('#original-file').setInputFiles({ name: '体格' + index + '.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await status('原画を読み込みました');
    await page.locator('[data-rig-mode="bones"]').click();
    await click('actual');
    const box = await page.locator('canvas').boundingBox();
    const pick = ([x, y]) => page.mouse.click(box.x + (box.width - sample.width) / 2 + x,
      box.y + (box.height - sample.height) / 2 + y);
    await click('fit-human-template');
    assert.ok(await page.locator('#fit-human-apply').isDisabled());
    if (!index) {
      await pick(sample.marks[0]);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#bone-tree button').count(), 0);
      await click('fit-human-template');
    }
    for (const point of sample.marks.slice(0, 6)) await pick(point);
    assert.ok(await page.locator('#fit-human-apply').isEnabled());
    for (const point of sample.marks.slice(6)) await pick(point);
    await page.screenshot({ path: out('fit-human-' + index + '.png') });
    await click('fit-human-apply');
    assert.equal(await page.locator('#bone-tree button').count(), 20);
    await click('undo');
    assert.equal(await page.locator('#bone-tree button').count(), 0);
    await click('redo');
    await click('save');
    await status('保存しました');
    const project = await page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      return JSON.parse(await (await (await dir.getFileHandle('fk.rigproject')).getFile()).text());
    });
    const bones = project.present.bones;
    const { points } = restGeometry(project.present);
    const roles = [['head', 'end'], ['pelvis'], ['upperArm.right'], ['upperArm.left'], ['toe.right'],
      ['toe.left'], ['forearm.right'], ['forearm.left'], ['shin.right'], ['shin.left']];
    const error = Math.max(...roles.map(([role, end = 'start'], i) => {
      const [x, y] = points.get(jointKey(bones.find(bone => bone.roleId === role).id, end));
      return Math.hypot(x - sample.marks[i][0], y - sample.marks[i][1]);
    }));
    assert.ok(error <= 1.5, 'Saved points differ from the clicked guides: ' + error);
    assert.equal(Object.keys(project.assets).length, 1);
    assert.deepEqual(project.present.parts, []);
    await click('open');
    await status('プロジェクトを開きました');
    await page.locator('[data-rig-mode="bones"]').click();
    assert.equal(await page.locator('#bone-tree button').count(), 20);
    const download = page.waitForEvent('download');
    await click('export');
    const runtimeFile = out('fitted-human-' + index + '.rigpreview');
    await (await download).saveAs(runtimeFile);
    const { character } = await readRuntime(runtimeFile);
    assert.equal(character.bones.length, bones.length);
    assert.ok(character.requiredFeatures.includes('rigidFk'));
    results.push({ ...project.present.canvas, bones: bones.length, clickedPoints: roles.length, error });
  }
  return results;
}

async function verifyAutomaticFitting(paths, expectPartial = false) {
  assert.ok(paths.length, 'Supply one or more local full-body images for automatic fitting.');
  const results = [];
  for (const [index, path] of paths.entries()) {
    const page = await setup({ automatic: true });
    try {
      await page.locator('#original-file').setInputFiles(path);
      await page.waitForFunction(() =>
        document.querySelector('#status').textContent.includes('骨格を自動配置しました。'), null, { timeout: 26000 });
      const count = await page.locator('#bone-tree button').count();
      assert.equal(count < 20, expectPartial);
      assert.ok(count >= 6);
      assert.equal((await page.locator('#status').textContent()).includes('見えている範囲'), expectPartial);
      assert.equal(await page.locator('[data-rig-mode="bones"]').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#joint-midpoint').inputValue(), 'off');
      const fit = page.locator('#fit');
      await fit.click();
      const base = (expectPartial ? 'automatic-partial-' : 'automatic-human-') + index;
      await page.locator('canvas').screenshot({ path: out(base + '.png') });
      await page.locator('#undo').click();
      assert.equal(await page.locator('#bone-tree button').count(), 0);
      await page.locator('#redo').click();
      assert.equal(await page.locator('#bone-tree button').count(), count);
      const download = page.waitForEvent('download');
      await page.locator('#export').click();
      const runtime = out(base + '.rigpreview');
      await (await download).saveAs(runtime);
      const { character } = await readRuntime(runtime);
      assert.ok(character.requiredFeatures.includes('rigidFk'));
      if (expectPartial) assert.ok(character.bones.every(bone => !bone.roleId?.startsWith('toe.')));
      results.push({ ...character.canvas, bones: character.bones.length, undoRedo: true });
    } finally {
      await page.close();
    }
  }
  const blank = await setup({ automatic: true });
  try {
    const pixels = new Uint8Array(64 * 96 * 4).fill(255);
    await blank.locator('#original-file').setInputFiles({ name: 'blank.png', mimeType: 'image/png',
      buffer: encodePngRgba({ width: 64, height: 96, data: pixels }) });
    await blank.waitForFunction(() => document.querySelector('#status').textContent.includes('骨格は配置していません'));
    await blank.locator('[data-rig-mode="bones"]').click();
    assert.equal(await blank.locator('#bone-tree button').count(), 0);
  } finally { await blank.close(); }
  let missingWristKeptFeet = false;
  let recoveredWrist = false;
  if (!expectPartial) {
    const recovered = await setup({ automatic: true });
    try {
      await recovered.route('**/api/character-rig/pose', async route => {
        const response = await route.fetch();
        const detection = await response.json();
        detection.joints.r_wrist.confidence = 0;
        await route.fulfill({ response, json: detection });
      });
      await recovered.locator('#original-file').setInputFiles(paths[0]);
      await recovered.waitForFunction(() => document.querySelector('#status').textContent.includes('骨格を自動配置しました。'));
      assert.equal(await recovered.locator('#bone-tree button').count(), 20);
      recoveredWrist = true;
    } finally { await recovered.close(); }
    const page = await setup({ automatic: true });
    try {
      await page.route('**/api/character-rig/pose', async route => {
        const response = await route.fetch();
        const detection = await response.json();
        for (const key of ['r_wrist', 'r_hand_root', 'r_close_wrist']) detection.joints[key].confidence = 0;
        await route.fulfill({ response, json: detection });
      });
      await page.locator('#original-file').setInputFiles(paths[0]);
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('画面左の手首は自動で配置できませんでした。'));
      const tree = page.locator('#bone-tree');
      assert.equal(await tree.getByRole('button', { name: '右前腕', exact: true }).count(), 0);
      for (const name of ['左手', '右足先', '左足先']) assert.equal(await tree.getByRole('button', { name, exact: true }).count(), 1);
      await page.locator('#save').click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('保存しました'));
      await page.locator('#open').click();
      await page.waitForFunction(() => document.querySelector('#status').textContent.includes('プロジェクトを開きました'));
      await page.locator('[data-rig-mode="bones"]').click();
      for (const name of ['左手', '右足先', '左足先']) assert.equal(await tree.getByRole('button', { name, exact: true }).count(), 1);
      missingWristKeptFeet = true;
    } finally { await page.close(); }
  }
  return { valid: results, blankRejected: true, ...(expectPartial ? {} : { recoveredWrist, missingWristKeptFeet }) };
}

async function verifyPoseLibrary(page) {
  const $ = id => page.locator('#' + id);
  const mode = value => page.locator('[data-rig-mode="' + value + '"]').click();
  const saved = async () => {
    await $('save').click();
    await page.waitForFunction(() => !document.querySelector('#save').disabled &&
      document.querySelector('#status').textContent.includes('保存しました'));
    return page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      const file = await (await dir.getFileHandle('fk.rigproject')).getFile();
      return JSON.parse(await file.text());
    });
  };
  const exportPose = async name => {
    const pending = page.waitForEvent('download');
    await $('export').click();
    await (await pending).saveAs(out('phase5c-' + name + '.rigpreview'));
  };
  const status = text => page.waitForFunction(value => document.querySelector('#status').textContent.includes(value), text);
  const options = $('pose-saved-list').locator('option');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await seedIkProject(page, 480, 4, 20, 600);
  await $('open').click();
  await status('プロジェクトを開きました');
  await mode('pose');
  await exportPose('initial');
  await $('bone-tree').getByRole('button', { name: '左前腕', exact: true }).click();
  const angle = $('pose-fields').locator('input[name="rotationDeg"]');
  await angle.fill('35');
  await angle.blur();
  const source = await saved();
  await $('pose-library').locator(':scope > summary').click();
  await $('pose-name').fill('試験ポーズ');
  await $('pose-save-current').click();
  await options.first().waitFor({ state: 'attached', timeout: 5000 }).catch(async error => {
    throw new Error(JSON.stringify({ status: await $('status').textContent(), errors }), { cause: error });
  });
  const first = await saved();
  const version = first.present.savedPoses[0];
  assert.deepEqual(first.savedPoseRecords[version].trialPose, source.present.trialPose);
  await angle.fill('10');
  await angle.blur();
  const different = await saved();
  await $('pose-apply-saved').click();
  assert.deepEqual((await saved()).present.trialPose, source.present.trialPose);
  await $('undo').click();
  assert.deepEqual((await saved()).present.trialPose, different.present.trialPose);
  await $('redo').click();
  await exportPose('saved');
  await $('pose-copy-limb').click();
  const copied = await saved();
  assert.ok(copied.present.trialPose.some(item => item.rotationDeg === -35));
  assert.ok(copied.present.trialPose.some(item => item.rotationDeg === 35));
  await exportPose('copy');
  await $('pose-mirror').click();
  await $('pose-mirror').click();
  assert.deepEqual((await saved()).present.trialPose, copied.present.trialPose);
  await $('pose-reset-region').selectOption('leftArm');
  await $('pose-reset-region-button').click();
  assert.equal((await saved()).present.trialPose.length, 1);
  await $('pose-mirror').click();
  await exportPose('mirror');
  await $('pose-manage').locator('summary').click();
  await $('pose-duplicate').click();
  assert.equal((await saved()).present.savedPoses.length, 2);
  await $('pose-name').fill('変更済み');
  await $('pose-rename').click();
  const renamed = await saved();
  assert.equal(renamed.savedPoseRecords[renamed.present.savedPoses[1]].name, '変更済み');
  await $('pose-overwrite').click();
  await $('pose-confirm-action').click();
  const overwritten = await saved();
  assert.deepEqual(overwritten.savedPoseRecords[overwritten.present.savedPoses[1]].trialPose, overwritten.present.trialPose);
  await $('pose-delete').click();
  await $('pose-confirm').getByRole('button', { name: 'キャンセル' }).click();
  assert.equal((await saved()).present.savedPoses.length, 2);
  await $('pose-delete').click();
  await $('pose-confirm-action').click();
  assert.equal((await saved()).present.savedPoses.length, 1);
  await $('undo').click();
  const restored = await saved();
  assert.equal(restored.present.savedPoses.length, 2);
  await $('open').click();
  await status('プロジェクトを開きました');
  await mode('pose');
  assert.deepEqual((await saved()).present, restored.present);
  const p1 = process.argv.includes('--pose-library-p1');
  if (p1) {
    await $('pose-library').locator(':scope > summary').click();
    await $('pose-saved-list').selectOption(restored.present.savedPoses[0]);
    const artwork = page.locator('canvas');
    const before = await artwork.screenshot();
    await $('pose-preview').click();
    await $('pose-preview-state').waitFor();
    assert.ok(!before.equals(await artwork.screenshot()));
    await page.keyboard.press('Escape');
    assert.ok(before.equals(await artwork.screenshot()));
    assert.deepEqual((await saved()).present, restored.present);
    await $('pose-preview').click();
    await $('pose-preview-state').waitFor();
    await $('pose-method').selectOption('ik');
    assert.equal(await $('pose-preview-state').isHidden(), true);
    await $('pose-method').selectOption('fk');
    await $('pose-thumbnails').locator('summary').click();
    await $('pose-thumbnail-list').locator('img').first().waitFor({ timeout: 5000 });
    assert.ok(await $('pose-thumbnail-list').locator('img').first().evaluate(img => img.decode().then(() =>
      img.naturalWidth > 0 && img.naturalHeight > 0 && Math.max(img.naturalWidth, img.naturalHeight) <= 193)));
    await page.screenshot({ path: out('phase5c-library.png') });
    await $('pose-manage').locator('summary').click();
    await $('pose-search').fill('変更済み');
    assert.equal(await options.count(), 1);
    await $('pose-search').clear();
    await $('pose-saved-list').selectOption(restored.present.savedPoses[0]);
    const download = page.waitForEvent('download');
    await $('pose-export-json').click();
    await $('pose-json-file').setInputFiles({ name: 'test.rigpose.json', mimeType: 'application/json',
      buffer: await readFile(await (await download).path()) });
    await page.waitForFunction(() => document.querySelector('#pose-saved-list').options.length === 3);
    const imported = await saved();
    assert.equal(imported.present.savedPoses.length, 3);
    assert.deepEqual(imported.present.trialPose, restored.present.trialPose);
    await $('pose-json-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
    await status('ポーズのJSONを読み込めません');
    assert.deepEqual((await saved()).present, imported.present);
    await $('pose-presets').locator('summary').click();
    await $('pose-preset-list').selectOption('squat');
    await $('pose-preview-preset').click();
    await $('pose-preview-state').waitFor();
    await $('pose-preview-preset').click();
    assert.deepEqual((await saved()).present, imported.present);
    await $('pose-apply-preset').click();
    assert.ok((await saved()).present.trialPose.some(item => item.dy > 0));
    await exportPose('root');
    await $('pose-preset-list').selectOption('t');
    await $('pose-apply-preset').click();
    await exportPose('preset');
    await $('pose-save-preset').click();
    assert.equal((await saved()).present.savedPoses.length, 4);
    await $('pose-method').selectOption('ik');
    await $('ik-chain').selectOption('leftArm');
    await $('ik-pin-position').click();
    const pinned = await saved();
    assert.ok(pinned.present.ikPins.leftArm);
    await $('pose-saved-list').selectOption(restored.present.savedPoses[0]);
    await $('pose-apply-saved').click();
    await status('位置を保てません');
    assert.deepEqual((await saved()).present, pinned.present);
    await $('pose-release-apply').click();
    await $('pose-confirm-action').click();
    const released = await saved();
    assert.equal(released.present.ikPins, undefined);
    assert.deepEqual(released.present.trialPose, source.present.trialPose);
    await $('undo').click();
    assert.deepEqual((await saved()).present, pinned.present);
  }
  assert.deepEqual(errors, []);
  return { saved: true, copy: true, mirrorTwice: true, reset: true, renameDuplicateOverwriteDelete: true,
    undoRedoAndReload: true, p1 };
}

async function measurePoseLibrary(page, count) {
  await seedIkProject(page, 2048, 50, 20);
  const seeded = await seedPoseLibrary(page, count);
  const start = await page.evaluate(() => performance.now());
  await page.locator('#open').click();
  await page.waitForFunction(() => document.querySelector('#status').textContent.includes('プロジェクトを開きました'));
  const loaded = await page.evaluate(() => performance.now());
  await page.locator('[data-rig-mode="pose"]').click();
  const listStart = await page.evaluate(() => performance.now());
  await page.locator('#pose-library > summary').click();
  await page.waitForFunction(count => document.querySelector('#pose-saved-list').options.length === count, count);
  const listed = await page.evaluate(() => performance.now());
  await page.locator('#pose-apply-saved:enabled').waitFor();
  const timings = await page.evaluate(async () => {
    const elapsed = {};
    for (const [name, id] of [['apply', 'pose-apply-saved'], ['copy', 'pose-copy-limb'],
      ['mirror', 'pose-mirror'], ['reset', 'pose-reset-region-button']]) {
      if (name === 'reset') document.querySelector('#pose-reset-region').value = 'all';
      const start = performance.now();
      document.getElementById(id).click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      elapsed[name] = performance.now() - start;
    }
    return elapsed;
  });
  const started = await page.evaluate(() => performance.now());
  await page.locator('#pose-thumbnails > summary').click();
  await page.locator('#pose-thumbnail-list img').first().waitFor({ timeout: 5000 });
  const firstImage = await page.evaluate(() => performance.now());
  await page.locator('#save').click();
  await page.waitForFunction(() => !document.querySelector('#save').disabled &&
    document.querySelector('#status').textContent.includes('保存しました'));
  const savedBytes = await page.evaluate(async () => {
    const dir = await navigator.storage.getDirectory();
    return (await (await dir.getFileHandle('fk.rigproject')).getFile()).size;
  });
  assert.equal(await page.locator('#status').textContent(), 'プロジェクトを保存しました。');
  return { count, ...seeded, loadMs: loaded - start, listMs: listed - listStart,
    firstThumbnailMs: firstImage - started, actionToPaintMs: timings, savedBytes };
}

try {
  await server.listen(0);
  browser = await chromium.launch({ channel: 'chrome' });
  const perf = process.argv.includes('--performance');
  const history = process.argv.includes('--history');
  const shoulders = process.argv.includes('--shoulders');
  let result, report;
  const auto = process.argv.findIndex(arg => arg === '--auto-fit' || arg === '--auto-fit-partial');
  if (auto !== -1) {
    const partial = process.argv[auto] === '--auto-fit-partial';
    result = await verifyAutomaticFitting(process.argv.slice(auto + 1), partial);
    report = partial ? 'automatic-partial-fitting.json' : 'automatic-human-fitting.json';
  } else if (shoulders) {
    result = await verifyShoulderWidths();
    report = 'shoulder-widths.json';
  } else {
    const page = await setup();
    const joints = process.argv.includes('--joints');
    const reference = process.argv.includes('--reference');
    if (process.argv.includes('--phase5c-performance')) {
      const list = [];
      for (const count of [10, 50, 100]) {
        const sample = await setup();
        try { list.push(await measurePoseLibrary(sample, count)); }
        finally { await sample.close(); }
      }
      result = { list, ikWith100: await measureIk(page, 'single', 100) };
      report = 'phase5c-performance.json';
    } else if (process.argv.includes('--pose-library') || process.argv.includes('--pose-library-p1')) {
      result = await verifyPoseLibrary(page);
      report = 'phase5c-chrome.json';
    } else if (process.argv.includes('--ik-pins') || process.argv.includes('--ik-pins-p1')) {
      result = await verifyPins(page);
      report = 'phase5b-chrome.json';
    } else if (process.argv.includes('--phase5b-performance')) {
      result = [];
      for (const scenario of ['single', 'both', 'four', 'limits', 'angle', 'blocked']) {
        const sample = await setup();
        try { result.push(...await measureIk(sample, scenario)); }
        finally { await sample.close(); }
      }
      report = 'phase5b-performance.json';
    } else if (process.argv.includes('--ik-performance')) {
      result = await measureIk(page);
      report = 'ik-performance.json';
    } else if (process.argv.includes('--ik') || process.argv.includes('--ik-p1')) {
      result = await verifyIk(page);
      report = 'ik-chrome.json';
    } else if (process.argv.includes('--fit-human')) {
      result = await verifyHumanFitting(page);
      report = 'human-fitting.json';
    } else if (process.argv.includes('--snap')) {
      result = await verifyJointSnapping(page);
      report = 'joint-snapping.json';
    } else if (reference) {
      result = await verifyRigReference(page);
      report = 'reference.json';
    } else {
      result = joints ? await verifyJointEditing(page) : history ? await historyLoad(page) : perf ? await performance(page) : await functional(page);
      report = joints ? 'joint-editing.json' : history ? 'windows-history.json' : perf ? 'windows-performance.json' : 'chrome.json';
    }
  }
  await writeFile(out(report), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await server.close();
}
