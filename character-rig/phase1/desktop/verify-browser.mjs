import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { readPngRgba } from '../../../src/psd.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const evidence = new URL('../../../.still2rig-psd/phase1-browser/', import.meta.url);
mkdirSync(evidence, { recursive: true });
const server = await createServer({ root, server: { host: '127.0.0.1', port: 0, watch: null } });
let browser;
try {
  await server.listen(0);
  const address = server.httpServer.address();
  browser = await chromium.launch(process.argv.includes('--chrome')
    ? { channel: 'chrome' }
    : { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1160, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text() + ' (' + message.location().url + ')');
  });
  await page.goto('http://127.0.0.1:' + address.port);
  const sample0 = page.getByRole('button', { name: '0 ms', exact: true });
  const sample500 = page.getByRole('button', { name: '500 ms', exact: true });
  const blink = page.getByRole('checkbox', { name: '目を閉じる' });
  const slider = page.getByRole('slider', { name: /関節の角度/ });
  const canvas = page.locator('canvas');

  async function capture(name) {
    const path = fileURLToPath(new URL(name + '.png', evidence));
    await canvas.screenshot({ path });
    return readPngRgba(path);
  }

  function pixel(image, x, y) {
    const offset = (Math.floor(y * image.height / 64) * image.width + Math.floor(x * image.width / 64)) * 4;
    return [...image.data.subarray(offset, offset + 3)];
  }

  await sample0.click();
  const initial = await capture('0ms');
  const background = [244, 245, 248];
  const eye = [29, 43, 62];
  assert.deepEqual(pixel(initial, 36.5, 21.5), eye);
  assert.deepEqual(pixel(initial, 34.5, 23.5), eye);
  assert.deepEqual(pixel(initial, 28.5, 23.5), background);
  const limb = pixel(initial, 47.5, 26.5);
  assert.ok(limb[0] > 225 && limb[1] > 124 && limb[1] < 160 && limb[2] > 60 && limb[2] < 100);

  await sample500.click();
  const moved = await capture('500ms');
  assert.deepEqual(pixel(moved, 36.5, 21.5), background);
  assert.deepEqual(pixel(moved, 36.5, 23.5), eye);
  assert.deepEqual(pixel(moved, 47.5, 26.5), background);
  assert.deepEqual(pixel(moved, 42.5, 28.5), limb);
  assert.deepEqual(pixel(moved, 39.5, 25.5), background);
  const deform = page.getByRole('checkbox', { name: 'メッシュで変形する' });
  await deform.uncheck();
  assert.deepEqual(pixel(await capture('90-rigid'), 39.5, 25.5), limb);
  await deform.check();

  await blink.uncheck();
  assert.deepEqual(pixel(await capture('90-open'), 36.5, 21.5), eye);
  assert.equal(await slider.inputValue(), '90');
  await slider.press('Home');
  assert.equal(await slider.inputValue(), '0');
  assert.deepEqual(pixel(await capture('0-open'), 47.5, 26.5), limb);
  assert.deepEqual(errors, []);
  console.log('PixiJS: presets, angle, eye, alpha, draw order and weighted pixels passed.');
  if (process.argv.includes('--measure')) {
    const measurement = await page.evaluate(async () => {
      const { measureRendering } = await import('/measure-rendering.mjs');
      return measureRendering();
    });
    assert.equal(measurement.samples, 150);
    assert.ok(measurement.fps > 0);
    console.log(JSON.stringify(measurement, null, 2));
  }
} finally {
  await browser?.close();
  await server.close();
}
