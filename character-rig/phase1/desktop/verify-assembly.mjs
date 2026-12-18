import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { encodePngRgba } from '../../../src/psd.mjs';
import { validateCharacter } from '../../contract/validateCharacter.mjs';

const canvas = { width: 128, height: 128 };
const art = new Uint8ClampedArray(canvas.width * canvas.height * 4);
function makePart(name, left, top, seed) {
  const width = 18, height = 16, data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = [(x * 12 + seed) % 255, (y * 15 + seed * 2) % 255, (x * 23 + y * 17 + seed * 3) % 255, 255];
    art.set(color, ((y + top) * canvas.width + x + left) * 4);
    data.set(color, (y * width + x) * 4);
  }
  return { name: name + '.png', mimeType: 'image/png', buffer: encodePngRgba({ width, height, data }) };
}
const left = makePart('左手', 93, 69, 17);
const right = makePart('右手', 17, 69, 201);
const original = { name: '合成原画.png', mimeType: 'image/png', buffer: encodePngRgba({ ...canvas, data: art }) };
const detected = { ...canvas, bottomClipped: false, joints: {} };
for (const [side, flip] of [['r', x => x], ['l', x => 128 - x]]) {
  for (const [key, x, y] of [['eye', 60, 13], ['ear', 53, 17], ['shoulder', 44, 31], ['elbow', 32, 52],
    ['wrist', 26, 74], ['palm_index', 24, 77], ['palm_middle', 23, 78], ['hip', 55, 62], ['knee', 50, 85],
    ['ankle', 47, 108], ['big_toe', 45, 113], ['small_toe', 43, 114]]) {
    detected.joints[side + '_' + key] = { x: flip(x), y, confidence: 0.95 };
  }
}
const root = fileURLToPath(new URL('.', import.meta.url));
const evidence = new URL('../../../.still2rig-psd/phase-r2-chrome-' + Date.now() + '/', import.meta.url);
await mkdir(evidence, { recursive: true });
const server = await createServer({ root, configFile: false, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 970 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let poseRequests = 0;
  await page.route('**/api/character-rig/pose', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { available: true } });
    poseRequests++;
    return route.fulfill({ json: detected });
  });
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('assembly.rigproject', { create: true });
  });
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/editor.html');
  const status = page.locator('#status'), summary = page.locator('#assembly-summary');
  await page.locator('#auto-rig-original').uncheck();
  await page.locator('#original-file').setInputFiles(original);
  await status.filter({ hasText: '原画を読み込みました' }).waitFor();
  const webp = await page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    return canvas.toDataURL('image/webp', 1).split(',')[1];
  }, right.buffer.toString('base64'));
  await page.locator('#parts-file').setInputFiles([left, { name: '右手.webp', mimeType: 'image/webp', buffer: Buffer.from(webp, 'base64') }]);
  await status.filter({ hasText: '2枚のパーツ' }).waitFor();
  await page.locator('#assembly-start').click();
  await summary.filter({ hasText: '動かす準備をした素材 2枚' }).waitFor();
  assert.equal(await page.locator('#save').isEnabled(), false);
  await page.locator('#assembly-compare').click();
  assert.equal(await page.locator('#assembly-compare').getAttribute('aria-pressed'), 'true');
  await page.locator('#assembly-review details summary').click();
  await page.locator('#assembly-list').getByRole('button', { name: '左手', exact: true }).click();
  await page.locator('#assembly-front').click();
  async function drag(from, to) {
    await page.locator('#fit').click();
    const box = await page.locator('#viewport canvas').boundingBox();
    assert.ok(box);
    const zoom = Math.min((box.width - 36) / canvas.width, (box.height - 36) / canvas.height, 8);
    const point = ([x, y]) => [
      box.x + (box.width - canvas.width * zoom) / 2 + x * zoom,
      box.y + (box.height - canvas.height * zoom) / 2 + y * zoom,
    ];
    await page.mouse.move(...point(from));
    await page.mouse.down();
    await page.mouse.move(...point(to), { steps: 6 });
    await page.mouse.up();
  }
  await drag([105, 80], [109, 82]);
  await summary.filter({ hasText: '手で位置を直した素材 1枚' }).waitFor();
  await page.locator('#assembly-joints').click();
  assert.equal(await page.locator('#assembly-joints').getAttribute('aria-pressed'), 'true');
  await page.locator('#assembly-joint-help').filter({ hasText: '紫色の関節' }).waitFor();
  await drag([32, 52], [32, 55]);
  await page.screenshot({ path: fileURLToPath(new URL('assembly-review.png', evidence)) });
  await page.locator('#assembly-apply').click();
  await status.filter({ hasText: '組み立て結果を確定' }).waitFor();
  assert.equal(poseRequests, 1);
  const save = async () => {
    await status.evaluate(node => { node.textContent = ''; });
    await page.locator('#save').click();
    await status.filter({ hasText: '保存しました' }).waitFor();
    return page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      return JSON.parse(await (await (await root.getFileHandle('assembly.rigproject')).getFile()).text());
    });
  };
  const applied = await save();
  assert.equal(applied.present.parts.filter(part => part.boneId).length, 2);
  assert.deepEqual(applied.present.parts.map(part => part.name), ['右手', '左手']);
  const [rightPart, leftPart] = applied.present.parts;
  assert.ok(leftPart.x > 103 && rightPart.x < 29);
  assert.equal(applied.present.assembly.parts[leftPart.id].manualPlacement, true);
  assert.ok(Object.values(applied.present.assembly.joints).includes('confirmed'));
  await page.locator('#undo').click();
  assert.equal((await save()).present.bones, undefined);
  await page.locator('#redo').click();
  assert.deepEqual((await save()).present, applied.present);
  await page.locator('#assembly-start').click();
  await summary.filter({ hasText: '動かす準備をした素材 0枚' }).waitFor();
  assert.equal(await page.locator('#assembly-apply').isVisible(), false);
  await page.locator('#assembly-close').click();
  assert.equal(poseRequests, 1);
  await page.locator('#layers').getByRole('button', { name: '左手', exact: true }).click();
  await page.locator('#assembly-retry').click();
  await summary.filter({ hasText: '手で位置を直した素材 1枚' }).waitFor();
  assert.equal(await page.locator('#assembly-apply').isVisible(), false);
  await page.locator('#assembly-close').click();
  const rootBone = applied.present.bones.find(bone => bone.parentId === null);
  applied.present.trialPose = [{ boneId: rootBone.id, dx: 3, dy: -2, rotationDeg: 8 }];
  await page.locator('#project-file').setInputFiles({
    name: '組み立て再読み込み.rigproject', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(applied)),
  });
  await status.filter({ hasText: 'プロジェクトを開きました' }).waitFor();
  const restored = await save();
  assert.deepEqual(restored.present, applied.present);
  const download = page.waitForEvent('download');
  await page.locator('#export').click();
  const output = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.deepEqual(validateCharacter(output.character), []);
  assert.equal(output.character.parts.filter(part => part.boneId).length, 2);
  assert.equal(output.character.assembly, undefined);
  assert.equal(output.character.trialPose.length, 1);
  await writeFile(new URL('assembly.rigpreview', evidence), JSON.stringify(output));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ chrome: browser.version(), sameProject: true, poseRequests, bindings: 2,
    pngWebp: true, review: true, movedPart: true, movedJoint: true, changedOrder: true, retrySelected: true,
    undoRedo: true, idempotent: true, savedAndReloaded: true, runtime: fileURLToPath(new URL('assembly.rigpreview', evidence)) }));
} finally {
  await browser?.close();
  await server.close();
}
