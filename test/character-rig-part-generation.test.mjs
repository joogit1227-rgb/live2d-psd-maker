import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { writePsdBuffer } from 'ag-psd';
import { encodePngRgba } from '../src/psd.mjs';
import { decodePngRgba } from '../character-rig/phase2b/png.mjs';
import { editProject, newProject, parseProject, readImage, redo, serializeProject, undo, exportRuntime } from '../character-rig/phase2a/project.mjs';
import { preparePartCandidates } from '../character-rig/phase2b/partCandidates.mjs';
import { psdCandidates } from '../character-rig/phase2b/psdCandidates.mjs';
import { checkedPng, createGeminiImageClient } from '../character-rig/phase2c/geminiImageClient.mjs';
import { createGenerationJobs } from '../character-rig/phase2c/generationJobs.mjs';
import { countConflict, splitTargets, templateFor, updateHairPrompt } from '../character-rig/phase2c/partPrompts.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');

function image(width, height, alpha = 240) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    if (i < 4 || (i + 8) % (width * 4) === 0) continue;
    data.set([110, 40, 90, alpha], i);
  }
  return { width, height, data };
}

const png = encodePngRgba(image(32, 32));
const pngBlock = { type: 'image', mime_type: 'image/png', data: png.toString('base64') };
const body = { image: pngBlock.data, inputSha256: digest(png), projectId: 'project-' + randomUUID(),
  resolution: '1K', aspectRatio: '1:1', placement: { left: 0, top: 0, width: 32, height: 32 },
  targets: [{ id: 'hair-1', name: '前髪', method: 'segment', prompt: '前髪だけ' }] };
const fakeDecode = async bytes => decodePngRgba(Buffer.from(bytes));

test('PSD candidates preserve layer alpha, order, offsets and project Undo/Redo', async () => {
  const back = image(5, 5), front = image(4, 3);
  const source = writePsdBuffer({ width: 32, height: 28, children: [
    { name: 'behind', left: 10, top: 2, imageData: back },
    { name: 'front', left: -1, top: 4, opacity: 0.5, imageData: front },
  ] }, { generateThumbnail: false, noBackground: true, trimImageData: false });
  const result = psdCandidates(source);
  assert.deepEqual([result.width, result.height], [32, 28]);
  assert.deepEqual(result.candidates.map(item => [item.name, item.left, item.top, item.width, item.height]),
    [['behind', 10, 2, 5, 5], ['front', -1, 4, 4, 3]]);
  assert.deepEqual(checkedPng(result.candidates[1].data).data, front.data);
  const project = newProject();
  const { assets, parts } = await preparePartCandidates(result.candidates, project.present.canvas, fakeDecode);
  assert.deepEqual(parts.map(part => [part.x, part.y]), [[12.5, 4.5], [1, 5.5]]);
  assert.ok(Math.abs(parts[1].opacity - 0.5) < 0.01);
  const added = editProject(project, state => state.parts.push(...parts), assets);
  const restored = await parseProject(serializeProject(added), fakeDecode);
  assert.equal(restored.assets[assets[0].id].source.kind, 'psd');
  assert.equal(undo(restored).present.parts.length, 0);
  assert.deepEqual(redo(undo(restored)).present.parts, parts);
  await assert.rejects(preparePartCandidates([{ ...result.candidates[0], left: '1' }], project.present.canvas, fakeDecode));
  assert.throws(() => psdCandidates(Buffer.from('bad data')));
});

test('Gemini REST request excludes thoughts, validates transparency, and keeps missing-image failures', async () => {
  const requests = [];
  const client = createGeminiImageClient('fake-key', async (url, init) => {
    requests.push({ url, init });
    if (!init.method) return Response.json({ name: 'models/gemini-nano-banana-3' });
    return Response.json({ status: 'completed', steps: [
      { type: 'thought', content: [pngBlock] },
      { type: 'model_output', content: [pngBlock, { ...pngBlock, data: 'invalid' }] },
    ], usage: { total_input_tokens: 300, total_thought_tokens: 55, output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }] } });
  });
  assert.equal(await client.check(), true);
  const result = await client.generate({ ...body, imageWidth: 32, imageHeight: 32 },
    { method: 'segment', prompt: '前髪のみ', template: 'hair-1/segment@1' });
  assert.equal(result.images.length, 1);
  assert.match(result.error, /一部/);
  assert.equal(result.usage.image, 1120);
  const sent = JSON.parse(requests[1].init.body);
  assert.equal(requests[1].url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  assert.equal(requests[1].init.redirect, 'error');
  assert.equal(requests[1].init.headers['Api-Revision'], '2026-05-20');
  assert.equal(sent.store, false);
  assert.equal(sent.response_format.background, 'transparent');
  assert.equal(sent.input[0].data, pngBlock.data);
  await client.generate({ ...body, imageWidth: 32, imageHeight: 32 },
    { method: 'edit', prompt: '前髪を補う' });
  const completion = JSON.parse(requests[2].init.body);
  assert.deepEqual(completion.input.map(item => item.type), ['image', 'text']);
  const corrupt = Buffer.from(png);
  corrupt[41] ^= 1;
  assert.throws(() => checkedPng(corrupt.toString('base64')));
});

test('Gemini text-only image responses report the final explanation without model thoughts', async () => {
  const client = createGeminiImageClient('fake-key', async () => Response.json({
    status: 'completed',
    steps: [
      { type: 'thought', content: [{ type: 'text', text: '内部の思考' }] },
      { type: 'model_output', content: [{ type: 'text', text: '指定された部位を確認できませんでした。' }] },
    ],
  }));
  const result = await client.generate({ ...body, imageWidth: 32, imageHeight: 32 },
    { method: 'segment', prompt: '前髪のみ', template: 'hair-1/segment@1' });
  assert.deepEqual(result.images, []);
  assert.equal(result.error, '画像が返りませんでした。Geminiの回答：指定された部位を確認できませんでした。');
});

test('hard-mask editing sends matching mask and keeps original pixels outside it', async () => {
  const base = image(32, 32), mask = image(32, 32);
  for (let index = 0; index < mask.data.length; index += 4) mask.data.set([0, 0, 0, 255], index);
  mask.data.set([255, 255, 255, 255], 4);
  let request;
  const client = createGeminiImageClient('fake-key', async (_url, init) => {
    request = JSON.parse(init.body);
    const replacement = image(64, 64, 123);
    return Response.json({ status: 'completed', steps: [{ type: 'model_output', content: [{
      ...pngBlock, data: encodePngRgba(replacement).toString('base64'),
    }] }] });
  });
  const result = await client.generate({ ...body, imageWidth: 32, imageHeight: 32,
    mask: encodePngRgba(mask).toString('base64') }, { method: 'repair', prompt: '補完', template: 'head-1/repair@1' });
  const rgba = checkedPng(result.images[0].data).data;
  assert.equal(rgba[7], 123);
  assert.deepEqual(rgba.subarray(8), base.data.subarray(8));
  assert.equal(request.input[0].annotations[0].reference_type, 'base_image');
  assert.equal(request.input[1].annotations[0].reference_type, 'mask');
});

test('scoped completion retains the selected part and mask and starts only after approval', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rig-scoped-completion-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const size = 512;
  const asset = encodePngRgba(image(size, size));
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  data.set([255, 255, 255, 255]);
  const mask = encodePngRgba({ width: size, height: size, data });
  const repairSource = { id: 'part-' + randomUUID(), sha256: digest(asset), maskSha256: digest(mask) };
  const request = { ...body, image: asset.toString('base64'), mask: mask.toString('base64'), repairSource,
    targets: [{ ...body.targets[0], method: 'repair' }] };
  let calls = 0;
  const jobs = createGenerationJobs(root, { client: { async generate(job, task) {
    calls++;
    assert.equal(task.method, 'repair');
    assert.deepEqual(job.repairSource, repairSource);
    return { images: [], usage: null, error: '模擬応答' };
  } } });
  await assert.rejects(jobs.quote({ ...request, repairSource: { ...repairSource, maskSha256: '0'.repeat(64) } }), /範囲/);
  const quote = await jobs.quote(request);
  assert.equal(calls, 0);
  const active = await jobs.start(quote.id);
  assert.deepEqual(active.repairSource, repairSource);
  for (let i = 0; i < 100; i++) {
    const result = await jobs.status(active.id);
    if (['ready', 'failed'].includes(result.status)) break;
    await delay(5);
  }
  assert.equal(calls, 1);
});

test('ledger reserves once, blocks budget overruns and holds unknown costs after cancelling', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rig-generation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let calls = 0;
  const client = { async generate(_job, _task, signal) {
    calls++;
    await delay(10000, undefined, { signal });
    return { images: [], usage: null, error: '画像なし' };
  } };
  const jobs = createGenerationJobs(root, { client, maxCalls: 1, budget: 0.19 });
  const expiredByKeyChange = await jobs.quote(body);
  jobs.clearQuotes();
  await assert.rejects(jobs.start(expiredByKeyChange.id), error => error.status === 409);
  const quote = await jobs.quote(body);
  assert.ok(quote.allowed);
  assert.equal(calls, 0);
  const started = await jobs.start(quote.id);
  assert.equal((await jobs.start(quote.id)).id, started.id);
  let observed;
  for (let i = 0; i < 150; i++) {
    observed = await jobs.status(quote.id);
    if (observed.tasks.some(task => task.state === 'sending')) break;
    await delay(10);
  }
  assert.ok(observed.tasks.some(task => task.state === 'sending'), JSON.stringify(observed));
  jobs.cancel(quote.id);
  let result;
  for (let i = 0; i < 100; i++) {
    result = await jobs.status(quote.id);
    if (result.status === 'cancelled') break;
    await delay(5);
  }
  assert.equal(result.status, 'cancelled');
  assert.equal(calls, 1);
  assert.equal(result.unknown, true);
  const restarted = createGenerationJobs(root, { client, maxCalls: 1, budget: 0.19 });
  const next = await restarted.quote(body);
  assert.equal(next.allowed, false);
  assert.equal((await restarted.start(quote.id)).status, 'cancelled');
  await assert.rejects(restarted.start(next.id), error => error.status === 409);
  assert.equal(calls, 1);
});

test('ordinary image requests retain all final images and ignore thought blocks', async () => {
  const client = createGeminiImageClient('synthetic-key', async () => Response.json({
    status: 'completed', steps: [
      { type: 'thought', content: [pngBlock] },
      { type: 'model_output', content: [pngBlock] },
      { type: 'model_output', content: [{ ...pngBlock, data: 'bad-png' }, pngBlock] },
    ],
  }));
  const result = await client.generate({ ...body, imageWidth: 32, imageHeight: 32 },
    { method: 'segment', template: 'hair-1/segment@1', prompt: '前髪だけ' });
  assert.deepEqual(result.images.map(image => image.index), [0, 2]);
  assert.equal(result.returned, 3);
  assert.match(result.error, /一部の画像/);
});

test('timed out slots retain their reservation and later slots still complete', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rig-generation-timeout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const client = { async generate(_job, task, signal) {
    if (task.slot === '1') await delay(2000, undefined, { signal });
    return { images: [{ index: 0, data: pngBlock.data, source: { sha256: digest(png) } }], error: null,
      usage: { input: 100, image: 1120, text: 0, thought: 0 } };
  } };
  const jobs = createGenerationJobs(root, { client, timeout: 15, maxCalls: 3 });
  const [first] = body.targets;
  const quote = await jobs.quote({ ...body, stage: 'body', targets: [first, { ...first, name: '別の部位' }] });
  await jobs.start(quote.id);
  for (let i = 0; i < 200 && jobs.running(); i++) await delay(5);
  const result = await jobs.status(quote.id);
  assert.equal(result.status, 'review');
  assert.equal(result.unknown, true);
  assert.match(result.tasks[0].error, /待ち時間/);
  assert.equal(result.tasks[1].images.length, 1);
  const next = await jobs.quote(body);
  assert.equal(next.usedCalls, 2);
  assert.ok(next.used > result.spent);
});

test('missing named hairstyles fall back to visible hair in new and saved segmentation instructions', () => {
  const original = '元の絵にない髪は描き足さず、対象が存在しないときは画像を作らずに知らせてください。';
  for (const [id, name, region] of [
    ['hair-7', 'ポニーテール', '後頭部の中央から背中側へ垂れる髪'],
    ['hair-8', '左ツインテール', 'キャラクターの左側で肩より下に垂れる髪'],
    ['hair-9', '右ツインテール', 'キャラクターの右側で肩より下に垂れる髪'],
    ['hair-10', 'サイドテール', '耳の外から肩の横へ流れる髪'],
  ]) {
    const prompt = templateFor(id, name).text;
    assert.ok(prompt.includes(region));
    assert.match(prompt, /髪を結んだり編んだりせず.*最も近くに見える髪.*説明だけで終えず/);
    assert.ok(!prompt.includes(original));
    assert.equal(updateHairPrompt(id, 'segment', prompt), prompt);
  }
  assert.match(updateHairPrompt('hair-7', 'segment',
    '髪を結んだり編んだりせず、原画にない髪は描き足しません。原画に髪がまったく見えない場合だけ、その旨を知らせてください。'),
    /最も近くに見える髪/);
  assert.match(updateHairPrompt('hair-12', 'segment', original + ' 白い毛先を残す。'),
    /毛先寄りの一束.*白い毛先を残す。/);
  assert.equal(updateHairPrompt('face-1', 'segment', original), original);
  const targets = splitTargets({ id: 'hair-7', name: 'ポニーテール', count: 2, row: 1 });
  assert.match(targets[1].prompt, /対象として選んだ実際の髪を自然な境界で独立した2枚.*2番目だけ/);
  const [edited] = splitTargets({ id: 'hair-7', name: 'ポニーテール', count: 1, row: 1, method: 'edit' });
  assert.equal(edited.method, 'edit');
  assert.match(edited.prompt, /後頭部の中央から背中側へ垂れる髪.*隠れたつながりだけを自然に補います/);
  const [split] = splitTargets({ id: 'custom-1', name: '前髪', count: 2, row: 1, method: 'edit', fromPart: true });
  assert.equal(split.method, 'segment');
});

test('eleven hair slots and independent body history retain prices and candidate files', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rig-generation-stages-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const targets = [['hair-1', '前髪', 3], ['hair-2', '後ろ髪', 4], ['hair-3', '左横髪', 2], ['hair-4', '右横髪', 2]]
    .flatMap(([id, name, count], index) => splitTargets({ id, name, count, row: index + 1 }));
  assert.equal(targets.length, 11);
  assert.equal(new Set(targets.map(target => target.slot)).size, targets.length);
  assert.match(targets[10].prompt, /2番目だけ/);
  assert.deepEqual(countConflict('前髪を４枚に分けてください', [['前髪', 3]]),
    { name: '前髪', number: 3, stated: 4 });
  assert.equal(countConflict('前髪を３枚に分けてください', [['前髪', 3]]), null);
  const sent = [];
  const completionInputs = [];
  const client = { async generate(job, task) {
    sent.push([job.stage, task.slot]);
    if (task.sourceFile) completionInputs.push([task.sourceFile, job.image, job.reference]);
    return { images: [{ index: 0, data: pngBlock.data, source: { sha256: digest(png) } }], error: null,
      usage: { input: 100, image: 1120, text: 0, thought: 0 } };
  } };
  const jobs = createGenerationJobs(root, { client });
  const largeQuote = await jobs.quote({ ...body,
    targets: Array.from({ length: 20 }, (_, index) => ({ ...body.targets[0], slot: String(index + 1) })),
  });
  assert.deepEqual([largeQuote.allowed, largeQuote.maxCalls, largeQuote.budget], [true, null, null]);
  assert.ok(largeQuote.calls > 16 && largeQuote.reserve > 3);
  async function finish(quote) {
    await jobs.start(quote.id);
    for (let i = 0; i < 200 && jobs.running(); i++) await delay(10);
    assert.equal(jobs.running(), false);
    return jobs.status(quote.id);
  }
  const quote = await jobs.quote({ ...body, stage: 'hair', targets });
  assert.deepEqual([quote.allowed, quote.calls, quote.outputMin, quote.outputMax, quote.outputFrom], [true, 11, 11, 11, 0.3696]);
  assert.deepEqual(sent, []);
  const hair = await finish(quote);
  assert.equal(hair.tasks[10].prompt, undefined);
  assert.equal(hair.tasks[10].allocation.count, 2);
  assert.deepEqual(await jobs.image(hair.id, '10-0.png'), png);
  const bodyJob = await finish(await jobs.quote({ ...body, stage: 'body', rememberPrompt: true }));
  assert.equal(bodyJob.tasks[0].prompt, body.targets[0].prompt);
  const history = await jobs.history(body.projectId, body.inputSha256);
  assert.deepEqual(history.map(job => job.stage), ['body', 'hair']);
  assert.equal(history.some(job => job.tasks), false);
  await jobs.discardImages(hair.id);
  await assert.rejects(jobs.image(hair.id, '10-0.png'), { status: 404 });
  assert.deepEqual(await jobs.image(bodyJob.id, '0-0.png'), png);
  assert.deepEqual(await jobs.recentImages(body.projectId, body.inputSha256), {
    id: bodyJob.id, folder: path.join(root, bodyJob.id), images: [{ file: '0-0.png', name: '前髪', part: body.targets[0].id, sha256: digest(png) }],
  });
  assert.equal(sent.length, 12);
  assert.equal(await jobs.recentImages(body.projectId, '0'.repeat(64)), null);
  const other = { projectId: 'project-' + randomUUID(), inputSha256: body.inputSha256, resolution: '1K',
    completionSource: bodyJob.id, sourceFiles: ['0-0.png'] };
  await assert.rejects(jobs.quote(other), { status: 409 });
  const completionJob = await finish(await jobs.quote({ projectId: body.projectId, inputSha256: body.inputSha256, resolution: '1K',
    completionSource: bodyJob.id, sourceFiles: ['0-0.png'] }));
  assert.deepEqual(completionInputs, [['0-0.png', pngBlock.data, undefined]]);
  assert.equal(completionJob.completionSource, bodyJob.id);
  assert.equal(completionJob.tasks[0].sourceImage, undefined);
  assert.equal((await jobs.history(body.projectId, body.inputSha256))[0].id, completionJob.id);
});

test('Gemini adoption preserves R2 metadata, original bytes, and history and rejects changed origin hashes', async () => {
  const original = await readImage(new File([png], 'original.png'), fakeDecode);
  const project = editProject({ ...newProject(), version: 3 }, state => {
    state.original = { assetId: original.id, visible: true, opacity: 0.5, layer: 'back' };
  }, [original]);
  const candidate = {
    name: '左横髪 2', data: pngBlock.data, left: -4, top: 3, scale: 0.5,
    source: { kind: 'gemini', sha256: digest(png), inputSha256: original.sha256,
      requestImageSha256: digest(png), stage: 'hair', part: 'hair-3', slot: '1:2' },
    task: { allocation: { index: 1, count: 3 } },
  };
  const { assets, parts } = await preparePartCandidates([candidate], project.present.canvas, fakeDecode, original);
  const next = editProject(project, state => state.parts.push(...parts), assets);
  const restored = await parseProject(serializeProject(next), fakeDecode);
  const [part] = restored.present.parts;
  assert.equal(part.id, parts[0].id);
  assert.deepEqual(part.material, { partId: 'hair-3', side: 'left', splitIndex: 2, splitCount: 3,
    originalAssetId: original.id, placement: { left: -4, top: 3, width: 16, height: 16 }, drawOrder: 14 });
  assert.equal(restored.assets[original.id].data, original.data);
  assert.deepEqual(redo(undo(restored)).present.parts, restored.present.parts);
  await assert.rejects(preparePartCandidates([{ ...candidate, source: { ...candidate.source, inputSha256: '0'.repeat(64) } }],
    project.present.canvas, fakeDecode, original), /一致/);
  for (const field of ['sha256', 'inputSha256']) {
    const changed = structuredClone(restored);
    changed.assets[part.assetId].source[field] = '0'.repeat(64);
    await assert.rejects(parseProject(new Blob([JSON.stringify(changed)]), fakeDecode), /照合/);
  }
  const exportFile = await exportRuntime(restored);
  const output = await exportFile.text();
  for (const key of ['originalAssetId', 'inputSha256', 'requestImageSha256', 'material']) {
    assert.equal(output.includes('"' + key + '"'), false);
  }
});
