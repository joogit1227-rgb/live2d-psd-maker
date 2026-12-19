import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { readRuntime } from '../../phase2a/stage-runtime.mjs';
import { createScene } from './scene.mjs';

const args = process.argv.slice(2);
const [input, poseSamples] = args.filter(arg => arg !== '--repair');
const verifyRepair = args.includes('--repair');
assert.ok(input, 'Usage: node verify-deformation.mjs path/to/verified-input.rigproject');
const root = fileURLToPath(new URL('.', import.meta.url));
const evidence = new URL(`../../../.still2rig-psd/phase-r3-chrome-${Date.now()}/`, import.meta.url);
const out = name => fileURLToPath(new URL(name, evidence));
await mkdir(evidence, { recursive: true });
const server = await createServer({ root, configFile: false, server: { host: '127.0.0.1', port: 0, watch: null, hmr: false } });
let chrome;
try {
  await server.listen();
  chrome = await chromium.launch({ channel: 'chrome' });
  const page = await chrome.newPage({ viewport: { width: 1440, height: 970 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const unexpected = [];
  await page.route('**/api/**', route => {
    if (route.request().method() !== 'GET') unexpected.push(route.request().url());
    return route.fulfill({ json: { available: false } });
  });
  await page.addInitScript(() => {
    window.showOpenFilePicker = undefined;
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('trial.rigproject', { create: true });
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/editor.html`);
  const el = id => page.locator('#' + id);
  const expectStatus = text => el('status').filter({ hasText: text }).waitFor();
  async function load(file) {
    await el('status').evaluate(node => { node.textContent = ''; });
    await el('project-file').setInputFiles(file);
    await expectStatus('プロジェクトを開きました');
    await el('fit').click();
  }
  async function save() {
    await el('status').evaluate(node => { node.textContent = ''; });
    await el('save').click();
    await expectStatus('保存しました');
    return page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      return (await (await directory.getFileHandle('trial.rigproject')).getFile()).text();
    });
  }
  await load(input);
  await el('assembly-motion').click();
  await expectStatus('素材の曲がり方を確認してください');
  await el('assembly-review').locator('details summary').click();
  await el('fit').click();
  const pose = el('assembly-motion-pose');
  const angles = [];
  const candidates = el('assembly-list').locator('li').filter({ hasText: '曲げる設定を確認できます' });
  const decisions = await el('assembly-list').locator('li').allTextContents();
  assert.ok(await candidates.count());
  for (let i = 0; i < await candidates.count(); i++) {
    await candidates.nth(i).getByRole('button').click();
    const tested = [];
    const options = pose.locator('option:enabled');
    for (const option of await options.all()) {
      const label = await option.textContent();
      if (!/^(初期姿勢|\d+°曲げる)/.test(label)) continue;
      await pose.selectOption(await option.getAttribute('value'));
      await page.screenshot({ path: out(`part-${i}-pose-${tested.length}.png`) });
      tested.push(label);
    }
    angles.push(tested);
  }
  await el('assembly-close').click();
  assert.equal(JSON.parse(await save()).present.parts.some(part => part.meshId), false);
  await el('assembly-motion').click();
  await expectStatus('素材の曲がり方を確認してください');
  await el('assembly-apply').click();
  await expectStatus('動かす設定を確定しました');
  const saved = JSON.parse(await save());
  assert.equal(saved.present.parts.filter(part => part.meshId).length, angles.length);
  await el('undo').click();
  assert.equal(JSON.parse(await save()).present.parts.some(part => part.meshId), false);
  await el('redo').click();
  assert.deepEqual(JSON.parse(await save()).present, saved.present);
  await writeFile(out('accepted.rigproject'), JSON.stringify(saved));
  await load(out('accepted.rigproject'));
  const first = saved.present.parts.find(part => part.meshId);
  await el('layers').getByRole('button', { name: first.name, exact: true }).click();
  await el('assembly-motion-retry').click();
  await expectStatus('素材の曲がり方を確認してください');
  assert.equal(await el('assembly-list').locator('li').count(), 1);
  assert.equal(await el('assembly-apply').isVisible(), false);
  await el('assembly-close').click();
  let repaired;
  if (verifyRepair) {
    await el('assembly-diagnose').click();
    await expectStatus('動きのチェックが終わりました');
    const issueText = await el('assembly-list').textContent();
    await el('assembly-repair').click();
    await expectStatus('修正候補を確かめてから確定してください');
    await el('fit').click();
    await pose.selectOption({ label: (await pose.locator('option:enabled').filter({ hasText: /^90°/ }).textContent()).trim() });
    await el('assembly-repair-compare').click();
    assert.equal(await el('assembly-repair-compare').getAttribute('aria-pressed'), 'true');
    await page.screenshot({ path: out('repair-before.png') });
    await el('assembly-repair-compare').click();
    await page.screenshot({ path: out('repair-after.png') });
    await el('assembly-apply').click();
    await expectStatus('修正結果を確定しました');
    const result = JSON.parse(await save());
    const changed = result.present.parts.filter(part => part.meshId &&
      saved.present.parts.some(before => before.id === part.id && before.meshId && before.meshId !== part.meshId));
    assert.ok(changed.length);
    await el('undo').click();
    assert.deepEqual(JSON.parse(await save()).present, saved.present);
    await el('redo').click();
    assert.deepEqual(JSON.parse(await save()).present, result.present);
    await writeFile(out('repaired.rigproject'), JSON.stringify(result));
    await load(out('repaired.rigproject'));
    await el('layers').getByRole('button', { name: changed[0].name, exact: true }).click();
    await el('assembly-diagnose').click();
    await expectStatus('動きのチェックが終わりました');
    await el('assembly-repair-selected').click();
    await el('assembly-repair-selected').waitFor({ state: 'visible' });
    await el('assembly-close').click();
    repaired = { changed: changed.map(part => part.name), issueText, undoRedo: true, selectedRetry: true };
  }
  const [download] = await Promise.all([page.waitForEvent('download'), el('export').click()]);
  await download.saveAs(out('accepted.rigpreview'));
  const { character } = await readRuntime(out('accepted.rigpreview'));
  assert.equal(character.meshes.length, angles.length);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);

  const dart = process.platform === 'win32' ? (() => {
    const paths = execFileSync('where.exe', ['dart'], { encoding: 'utf8' }).trim().split(/\r?\n/);
    return paths.find(path => path.endsWith('.exe')) ?? join(dirname(paths[0]), 'cache', 'dart-sdk', 'bin', 'dart.exe');
  })() : 'dart';
  const probe = fileURLToPath(new URL('../flutter/tool/check_mesh.dart', import.meta.url));
  const scene = createScene(character);
  const trials = poseSamples ? JSON.parse(await readFile(poseSamples, 'utf8')) : [character.trialPose];
  let maxError = 0, comparedVertices = 0;
  for (const [index, trial] of trials.entries()) {
    const path = out(`character-${index}.json`);
    await writeFile(path, JSON.stringify({ ...character, trialPose: trial }));
    const dartFrames = JSON.parse(execFileSync(dart, [probe, path], { encoding: 'utf8' }));
    for (const [frame, pose] of [[], trial].entries()) {
      const meshes = scene.evaluate({ pose }).draws.filter(part => part.mesh);
      assert.equal(meshes.length, dartFrames[frame].length);
      for (const [i, { id, mesh }] of meshes.entries()) {
        const other = dartFrames[frame][i];
        assert.equal(id, other.id);
        assert.deepEqual(other.indices, mesh.indices);
        assert.deepEqual(other.uvs, mesh.uvs);
        for (const [v, point] of mesh.positions.entries()) {
          maxError = Math.max(maxError, ...point.map((value, axis) => Math.abs(value - other.positions[v][axis])));
          comparedVertices++;
        }
      }
    }
  }
  assert.ok(maxError <= 1e-8);
  const summary = { chrome: chrome.version(), meshes: character.meshes.length, angles, decisions, repaired, comparedVertices, maxError, evidence: out('.') };
  await writeFile(out('browser-results.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
} finally {
  await chrome?.close();
  await server.close();
}
