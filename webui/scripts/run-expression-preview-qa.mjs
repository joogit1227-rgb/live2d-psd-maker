import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

if (!process.argv[2]) throw new Error('Usage: node webui/scripts/run-expression-preview-qa.mjs GENERATED_PREVIEW_HTML');
const file = path.resolve(process.argv[2]);
const folder = path.dirname(file);
const browser = await chromium.launch();
const report = { ok: false, combinations: [], errors: [] };
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on('pageerror', (error) => report.errors.push(String(error)));
  await page.goto(pathToFileURL(file).href);
  for (const eyes of ['normal', 'sleep', 'smile']) for (const mouth of ['normal', 'open', 'smile', 'angry']) {
    await page.locator('#eyes').selectOption(eyes);
    await page.locator('#mouth').selectOption(mouth);
    const expected = `/previews/face-${eyes}-${mouth}.png`;
    await page.waitForFunction((suffix) => {
      const image = document.querySelector('#preview');
      return image.complete && image.naturalWidth > 0 && image.src.endsWith(suffix);
    }, expected);
    report.combinations.push(`${eyes}-${mouth}`);
  }
  await page.locator('#eyes').selectOption('smile');
  await page.locator('#mouth').selectOption('smile');
  await page.waitForFunction(() => document.querySelector('#preview').src.endsWith('/face-smile-smile.png') && document.querySelector('#preview').complete);
  await page.screenshot({ path: path.join(folder, 'preview-desktop.png'), fullPage: true });
  await page.locator('#full').check();
  await page.waitForFunction(() => document.querySelector('#preview').complete && document.querySelector('#preview').naturalWidth === 1280);
  await page.locator('#full').uncheck();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: path.join(folder, 'preview-mobile.png'), fullPage: true });
  assert.deepEqual(report.errors, []);
  assert.equal(report.combinations.length, 12);
  report.ok = true;
} finally {
  await browser.close();
  fs.writeFileSync(path.join(folder, 'preview-qa.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
}
