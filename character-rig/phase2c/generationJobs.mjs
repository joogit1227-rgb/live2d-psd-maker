import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { apiRevision, checkedPng } from './geminiImageClient.mjs';
import { aspectRatios, maximumSplit, modelId, partOptions, resolutions, templateFor,
  updateHairPrompt } from './partPrompts.mjs';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const sourceMoney = { '1K': 33600, '2K': 50400 };
const rateDate = '2026-12-18';
const maximumTasks = 128;
const imageFile = /^(?:0|[1-9]\d*)-(?:0|[1-9]\d*)\.png$/;
const imageLifetimeMs = 7 * 24 * 60 * 60 * 1000;
const asDollars = micros => Number((micros / 1000000).toFixed(6));
const hashText = value => createHash('sha256').update(value).digest('hex');
const day = date => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(date);
const problem = (message, status = 400) => Object.assign(new Error(message), { status });

function inputPng(data, message) {
  try { return checkedPng(data); }
  catch { throw problem(message, 422); }
}

function normalizeRequest(payload) {
  const { image, inputSha256, mask, reference, resolution, aspectRatio, targets, placement, projectId,
    stage = 'legacy', split, repairSource, rememberPrompt = false } = payload ?? {};
  if (!resolutions.includes(resolution) || !aspectRatios.includes(aspectRatio) ||
      typeof inputSha256 !== 'string' || !sha.test(inputSha256) ||
      typeof projectId !== 'string' || !/^project-[0-9a-f-]{36}$/.test(projectId) ||
      !['legacy', 'body', 'hair', 'split'].includes(stage) ||
      typeof rememberPrompt !== 'boolean' || !Array.isArray(targets) || targets.length > maximumTasks ||
      !placement || ![placement.left, placement.top, placement.width, placement.height].every(Number.isFinite) ||
      placement.width <= 0 || placement.height <= 0) throw problem('原画、部位と生成条件を確認してください。');
  const { width: imageWidth, height: imageHeight, sha256: imageHash } = inputPng(image, '原画をPNGとして処理できませんでした。寸法と容量を確認してください。');
  if (reference !== undefined) inputPng(reference, '参照画像には対応するPNGを選んでください。');
  const [w, h] = aspectRatio.split(':').map(Number);
  if (Math.abs(imageWidth / imageHeight / (w / h) - 1) > 0.012) throw problem('原画と縦横比が一致しません。');
  if (stage === 'split' && (!reference || typeof split?.id !== 'string' || !/^part-[0-9a-f-]{36}$/.test(split.id) ||
      typeof split.signature !== 'string' || split.signature.length > 8192)) throw problem('追加分割する素材を確認してください。');
  if (!targets.length) throw problem('生成する部位を選んでください。');
  const tasks = targets.map((target, index) => {
    const { id, name, method, prompt, allocation, slot = String(index + 1) } = target ?? {};
    if (!['segment', 'decompose', 'edit', 'repair'].includes(method) ||
        !partOptions.some(part => part.id === id) || typeof slot !== 'string' || !/^[0-9]+(?::[0-9]+)?$/.test(slot) ||
        typeof name !== 'string' || !name.trim() || name.length > 80 ||
        typeof prompt !== 'string' || !prompt.trim() || prompt.length > 3000) throw problem('部位名または生成の指示を確認してください。');
    let retained;
    if (allocation !== undefined) {
      const { name, count, index, area } = allocation ?? {};
      if (typeof name !== 'string' || !name.trim() || name.length > 80 ||
          !Number.isInteger(count) || count < 1 || count > maximumSplit ||
          !Number.isInteger(index) || index < 0 || index >= count || typeof area !== 'string' || area.length > 160) {
        throw problem('分ける部位と枚数を確認してください。');
      }
      retained = { name, count, index, area };
    }
    return { part: id, name: name.trim(), method, slot, prompt: updateHairPrompt(id, method, prompt),
      allocation: retained, template: templateFor(id, name, method).id };
  });
  if (new Set(tasks.map(task => task.slot)).size !== tasks.length) throw problem('部位の指定が重複しています。');
  if (tasks.some(task => task.method === 'repair')) {
    const { width, height, data, sha256: maskHash } = inputPng(mask, '補完範囲には白黒のPNGを選んでください。');
    if (width !== imageWidth || height !== imageHeight || width < 512 || height < 512 ||
        width * height > 2048 * 2048) throw problem('補完用マスクの寸法を確認してください。');
    let editable = false;
    for (let i = 0; i < data.length; i += 4) {
      const pixel = data[i];
      if ((pixel !== 0 && pixel !== 255) || data[i + 1] !== pixel || data[i + 2] !== pixel || data[i + 3] !== 255) {
        throw problem('マスクは透過を使わず、白と黒だけで指定してください。');
      }
      editable ||= pixel === 255;
    }
    if (!editable) throw problem('マスクの白い範囲を指定してください。');
    if (repairSource !== undefined && (stage !== 'legacy' || tasks.length !== 1 || reference ||
      typeof repairSource?.id !== 'string' || !/^part-[0-9a-f-]{36}$/.test(repairSource.id) ||
      repairSource.sha256 !== imageHash || repairSource.maskSha256 !== maskHash)) {
      throw problem('補う素材と範囲を再確認してください。');
    }
  } else if (repairSource !== undefined) {
    throw problem('補う素材には範囲を指定してください。');
  }
  return { image, mask, reference, imageWidth, imageHeight, inputSha256, resolution, aspectRatio, placement,
    tasks, projectId, stage, rememberPrompt, split: stage === 'split' ? { id: split.id, signature: split.signature } : undefined,
    repairSource: repairSource && { id: repairSource.id, sha256: repairSource.sha256, maskSha256: repairSource.maskSha256 } };
}

function measureTask(task, resolution) {
  const images = task.method === 'decompose' ? [3, 6] : [1, 1];
  // Reserve room for reference and thinking tokens. The provider's final bill can differ.
  return { images, min: images[0] * sourceMoney[resolution],
    max: images[1] * sourceMoney[resolution] + 120000 };
}

function usageCost(usage) {
  if (!usage || usage.input === undefined || usage.image === undefined || usage.thought === undefined) return null;
  const text = usage.text ?? (usage.output === undefined ? null : usage.output - usage.image);
  if (text === null || text < 0) return null;
  return Math.ceil(1.5 * usage.input + 7.5 * (text + usage.thought) + 30 * usage.image);
}

export function createGenerationJobs(root, { client, getClient = () => client, timeout = 300000, maxCalls = null,
  budget = null, now = () => new Date() } = {}) {
  const quotes = new Map();
  let active = null;

  function withinLimits(used, calls, reserve) {
    return (maxCalls === null || used.calls + calls <= maxCalls) &&
      (budget === null || used.reserved + reserve <= Math.round(budget * 1000000));
  }

  function folder(id) {
    if (!idPattern.test(id)) throw problem('生成履歴が見つかりません。', 404);
    return path.join(root, id);
  }

  async function read(id) {
    try {
      const text = await readFile(path.join(folder(id), 'job.jsonl'), 'utf8');
      const end = text.lastIndexOf('\n');
      if (end < 0) throw problem('生成履歴が途中で切れています。', 503);
      return JSON.parse(text.slice(text.lastIndexOf('\n', end - 1) + 1, end));
    }
    catch (error) {
      if (error.status || error.code !== 'ENOENT') throw error;
      throw problem('生成履歴が見つかりません。', 404);
    }
  }

  async function savedImages(record) {
    const files = new Set(await readdir(folder(record.id)).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)));
    return record.tasks.flatMap(task => task.images
      .filter(image => !image.background && imageFile.test(image.file) && files.has(image.file))
      .map(image => ({ file: image.file, part: task.part, sha256: image.source.sha256, ...(task.allocation && { allocation: task.allocation }),
        name: task.images.length === 1 ? task.name : task.name + ' ' + (image.index + 1) })));
  }

  async function savedFolders() {
    const results = [];
    for await (const record of historyRecords()) {
      const directory = path.resolve(folder(record.id));
      const files = await readdir(directory, { withFileTypes: true })
        .catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
      if (!files) continue;
      const images = files.filter(file => file.isFile() && /\.png$/i.test(file.name)).length;
      results.push({ id: record.id, stage: record.stage ?? 'legacy', created: record.created, images, folder: directory });
    }
    return results.sort((first, second) => second.created.localeCompare(first.created));
  }

  async function completionRequest({ completionSource, sourceFiles, projectId, inputSha256, resolution }) {
    if (typeof completionSource !== 'string' || !idPattern.test(completionSource) ||
        typeof projectId !== 'string' || !/^project-[0-9a-f-]{36}$/.test(projectId) ||
        !resolutions.includes(resolution) || !Array.isArray(sourceFiles) || !sourceFiles.length ||
        sourceFiles.length > maximumTasks || new Set(sourceFiles).size !== sourceFiles.length) {
      throw problem('補うパーツと画像サイズを確認してください。');
    }
    const source = await read(completionSource);
    if (source.projectId !== projectId || !sha.test(inputSha256 ?? '') || source.inputSha256 !== inputSha256) {
      throw problem('元のプロジェクトと原画を開いてください。', 409);
    }
    const available = new Map((await savedImages(source)).map(image => [image.file, image]));
    if (!sourceFiles.every(file => available.has(file))) throw problem('前回の候補画像が見つかりません。パーツ一覧を開き直してください。');
    const tasks = [];
    for (const file of sourceFiles) {
      const image = available.get(file);
      const sourceImage = (await readFile(path.join(folder(source.id), file))).toString('base64');
      const { width: imageWidth, height: imageHeight, sha256 } = checkedPng(sourceImage);
      if (sha256 !== image.sha256) throw problem('保存済み素材の照合に失敗しました。', 409);
      const part = partOptions.some(item => item.id === image.part) ? image.part : 'custom-1';
      tasks.push({ part, name: image.name.slice(0, 80), method: 'edit', slot: String(tasks.length + 1), sourceFile: file, allocation: image.allocation,
        sourceImage, imageWidth, imageHeight, template: 'saved-part/edit@1',
        prompt: '入力の透過画像は「' + image.name.slice(0, 80) + '」の元パーツです。見えている輪郭、位置、向き、色、線を保ち、' +
          '途中で切れていて自然につながる部分だけを補ってください。対象のパーツを元の位置に透過PNGで1枚出力します。' +
          '他の部位や背景は描かず、拡大、移動、トリミングをしないでください。' });
    }
    return { completionSource, tasks, projectId, resolution, stage: 'legacy',
      inputSha256: source.inputSha256, placement: source.placement, aspectRatio: source.aspectRatio };
  }

  async function write(record) {
    const handle = await open(path.join(folder(record.id), 'job.jsonl'), 'a+');
    try {
      const { size } = await handle.stat();
      if (size) {
        const last = Buffer.alloc(1);
        await handle.read(last, 0, 1, size - 1);
        if (last[0] !== 10) await handle.writeFile('\n');
      }
      await handle.writeFile(JSON.stringify(record) + '\n');
      await handle.sync();
    } finally { await handle.close(); }
  }

  async function* historyRecords() {
    const entries = await readdir(root, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    for (const entry of entries) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      const record = await read(entry.name).catch(error => error.status === 404 ? null : Promise.reject(error));
      if (record) yield record;
    }
  }

  function publicJob(record) {
    const { id, model, status, inputSha256, placement, tasks, error, resolution, created, projectId, stage, split, completionSource, referenceSha256, repairSource } = record;
    const unknown = tasks.some(task => !['queued', 'skipped'].includes(task.state) && task.micros === null);
    const spent = asDollars(tasks.reduce((total, task) => total + (task.micros ?? 0), 0));
    return { id, model, status: ['queued', 'running'].includes(status) && active?.id !== id ? 'interrupted' : status,
      inputSha256, placement, error, resolution, created, spent, unknown, tasks, projectId, stage: stage ?? 'legacy', split, completionSource, referenceSha256, repairSource };
  }

  async function totals() {
    let reserved = 0, calls = 0;
    const entries = await readdir(root, { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    for (const entry of entries) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      const record = await read(entry.name);
      if (!Array.isArray(record.tasks) || record.id !== entry.name ||
          record.tasks.some(task => !Number.isSafeInteger(task.reserve) || task.reserve <= 0 ||
            (task.micros !== null && (!Number.isSafeInteger(task.micros) || task.micros < 0)))) {
        throw problem('利用履歴を読み込めないため生成を開始できません。', 503);
      }
      if (record.day !== day(now())) continue;
      for (const task of record.tasks) {
        if (task.state === 'skipped' || (task.state === 'queued' && active?.id !== record.id)) continue;
        calls++;
        reserved += task.micros ?? task.reserve;
      }
    }
    return { calls, reserved };
  }

  async function lock() {
    const file = path.join(root, 'generation.lock');
    await mkdir(root, { recursive: true });
    let handle;
    try { handle = await open(file, 'wx'); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const busy = () => problem('別の生成処理が実行中です。完了してから試してください。', 409);
      const recoveryFile = path.join(root, 'generation-recovery.lock');
      const recovery = await open(recoveryFile, 'wx').catch(error => {
        if (error.code === 'EEXIST') throw busy();
        throw error;
      });
      try {
        const owner = await readFile(file, 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
        if (owner !== null) {
          const pid = Number(owner);
          if (Number.isSafeInteger(pid) && pid > 0) {
            try { process.kill(pid, 0); throw busy(); }
            catch (error) { if (error.code !== 'ESRCH') throw busy(); }
          } else if (Date.now() - (await stat(file)).mtimeMs < 30000) throw busy();
          await unlink(file);
        }
        handle = await open(file, 'wx').catch(error => {
          if (error.code === 'EEXIST') throw busy();
          throw error;
        });
      } finally {
        await recovery.close();
        await unlink(recoveryFile);
      }
    }
    try { await handle.writeFile(String(process.pid)); }
    catch (error) { await handle.close(); await unlink(file); throw error; }
    return async () => { await handle.close(); await unlink(file); };
  }

  async function removeImages(record) {
    const files = record.tasks.flatMap(task => task.images.map(image => image.file));
    for (const file of files) {
      if (!imageFile.test(file)) throw problem('候補の画像情報が不正です。', 503);
      await unlink(path.join(folder(record.id), file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    for (const task of record.tasks) task.images = [];
    await write(record);
  }

  async function pruneImages() {
    const entries = await readdir(root, { withFileTypes: true });
    const cutoff = now().getTime() - imageLifetimeMs;
    for (const entry of entries) {
      if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
      const record = await read(entry.name);
      if (Date.parse(record.created) < cutoff && record.tasks.some(task => task.images.length)) await removeImages(record);
    }
  }

  async function work(record, payload, run, release, jobClient) {
    try {
      record.status = 'running';
      for (const [i, task] of record.tasks.entries()) {
        if (run.stop) { task.state = 'skipped'; continue; }
        const controller = new AbortController();
        run.controller = controller;
        task.state = 'sending';
        await write(record);
        const deadline = AbortSignal.timeout(timeout);
        try {
          const signal = AbortSignal.any([controller.signal, deadline]);
          const requestTask = payload.tasks[i];
          const imageInput = requestTask.sourceImage ? { ...payload, image: requestTask.sourceImage,
            imageWidth: requestTask.imageWidth, imageHeight: requestTask.imageHeight } : payload;
          const result = await jobClient.generate(imageInput, requestTask, signal);
          task.usage = result.usage;
          task.micros = usageCost(result.usage);
          task.returned = result.returned ?? result.images.length;
          for (const image of run.stop ? [] : result.images) {
            const { data, ...metadata } = image;
            const file = i + '-' + image.index + '.png';
            await writeFile(path.join(folder(record.id), file), Buffer.from(data, 'base64'), { flag: 'wx' });
            task.images.push({ ...metadata, file });
          }
          task.error = run.stop ? 'ローカルで待機を中止しました。送信済みの料金を確認してください。' : result.error;
          task.state = run.stop ? 'cancelled-after-send' : result.error ? 'failed' : 'ready';
        } catch (error) {
          task.state = run.stop ? 'cancelled-after-send' : 'failed';
          task.error = run.stop ? 'ローカルで待機を中止しました。送信済みの料金を確認してください。'
            : deadline.aborted || error.name === 'TimeoutError' ? '結果の待ち時間を超えました。利用額は未確認です。'
              : Number.isInteger(error.status) ? error.message : 'Geminiから画像を受け取れませんでした。';
        } finally { run.controller = null; }
        await write(record);
      }
      record.status = run.stop ? 'cancelled' : record.tasks.some(task => task.images.length || task.proposal) ? 'review' : 'failed';
      await write(record);
    } catch {
      record.status = 'interrupted';
      record.error = '端末に生成結果を保存できませんでした。送信済みの利用額を確認してください。';
      await write(record).catch(() => {});
    } finally {
      await release().catch(() => {});
      active = null;
    }
  }

  return {
    running: () => Boolean(active),
    clearQuotes: () => quotes.clear(),
    async quote(body) {
      const quoteClient = getClient();
      if (!quoteClient) throw problem('Gemini APIキーを設定してください。', 503);
      const payload = body?.completionSource === undefined ? normalizeRequest(body) : await completionRequest(body);
      const amounts = payload.tasks.map(task => measureTask(task, payload.resolution));
      const total = amounts.reduce((sum, item) => sum + item.max, 0);
      const used = await totals();
      if (getClient() !== quoteClient) throw problem('APIキーが変更されました。見積もりを取り直してください。', 409);
      const expires = now().getTime() + 180000;
      for (const [id, value] of quotes) if (value.expires <= now().getTime()) quotes.delete(id);
      if (quotes.size >= 3) quotes.delete(quotes.keys().next().value);
      const id = randomUUID();
      quotes.set(id, { payload, amounts, total, expires });
      return { id, expires, model: modelId, rateDate, calls: amounts.length,
        outputMin: amounts.reduce((sum, item) => sum + item.images[0], 0),
        outputMax: amounts.reduce((sum, item) => sum + item.images[1], 0),
        outputFrom: asDollars(amounts.reduce((sum, item) => sum + item.min, 0)),
        reserve: asDollars(total), used: asDollars(used.reserved), budget, usedCalls: used.calls, maxCalls,
        allowed: withinLimits(used, amounts.length, total) };
    },
    async start(id) {
      const jobClient = getClient();
      if (!jobClient) throw problem('Gemini APIキーを設定してください。', 503);
      const dir = folder(id);
      const existing = await read(id).catch(error => error.status === 404 ? null : Promise.reject(error));
      if (existing) return publicJob(existing);
      const quote = quotes.get(id);
      if (!quote || quote.expires <= now().getTime()) throw problem('見積もりを取り直してください。', 409);
      if (active) throw problem('実行中の生成が完了するまでお待ちください。', 409);
      const release = await lock();
      try {
        await pruneImages();
        const used = await totals();
        if (!withinLimits(used, quote.amounts.length, quote.total)) {
          throw problem('設定した回数または予算の上限に達しました。', 409);
        }
        const { payload } = quote;
        if (getClient() !== jobClient || quotes.get(id) !== quote) {
          throw problem('APIキーが変更されました。見積もりを取り直してください。', 409);
        }
        const record = { id, model: modelId, revision: apiRevision, rateDate, status: 'queued',
          created: now().toISOString(), day: day(now()), inputSha256: payload.inputSha256, placement: payload.placement,
          resolution: payload.resolution, aspectRatio: payload.aspectRatio, projectId: payload.projectId,
          stage: payload.stage, split: payload.split, completionSource: payload.completionSource, repairSource: payload.repairSource,
          referenceSha256: payload.reference ? hashText(Buffer.from(payload.reference, 'base64')) : undefined,
          tasks: payload.tasks.map(({ prompt, sourceImage, imageWidth, imageHeight, ...task }, i) => ({ ...task,
            promptHash: prompt && hashText(prompt), prompt: payload.rememberPrompt ? prompt : undefined,
            state: 'queued', images: [], reserve: quote.amounts[i].max, micros: null })) };
        await mkdir(dir);
        await write(record);
        if (getClient() !== jobClient || quotes.get(id) !== quote) {
          record.status = 'interrupted';
          await write(record);
          throw problem('APIキーが変更されました。見積もりを取り直してください。', 409);
        }
        quotes.delete(id);
        active = { id, stop: false, controller: null };
        void work(record, payload, active, release, jobClient);
        return publicJob(record);
      } catch (error) {
        await release();
        throw error;
      }
    },
    async status(id) { return publicJob(await read(id)); },
    async history(projectId, inputSha256) {
      if (!/^project-[0-9a-f-]{36}$/.test(projectId) || (inputSha256 != null && !sha.test(inputSha256))) {
        throw problem('プロジェクトと原画を確認してください。');
      }
      const results = [];
      for await (const record of historyRecords()) {
        if (record.projectId === projectId && record.inputSha256 === inputSha256) {
          const { id, stage, status, created, spent, unknown, completionSource } = publicJob(record);
          results.push({ id, stage, status, created, spent, unknown, completionSource });
        }
      }
      return results.sort((first, second) => second.created.localeCompare(first.created));
    },
    async recentImages(projectId, inputSha256) {
      if (!/^project-[0-9a-f-]{36}$/.test(projectId) || !sha.test(inputSha256 ?? '')) return null;
      const records = [];
      for await (const record of historyRecords()) {
        if (record.projectId === projectId && record.inputSha256 === inputSha256 &&
            record.id !== active?.id && record.tasks.some(task => task.images.length)) records.push(record);
      }
      for (const record of records.sort((first, second) => second.created.localeCompare(first.created))) {
        const images = await savedImages(record);
        if (images.length) return { id: record.id, folder: path.resolve(folder(record.id)), images };
      }
      return null;
    },
    cancel(id) {
      if (active?.id === id) {
        active.stop = true;
        active.controller?.abort();
      }
    },
    async savedFolder(id) {
      await read(id);
      return path.resolve(folder(id));
    },
    savedFolders,
    async saveFolderPaths() {
      const folders = await savedFolders();
      if (!folders.length) throw problem('保存フォルダはまだありません。');
      const file = path.resolve(root, 'saved-folder-paths.txt');
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temporary, folders.map(entry => entry.folder).join('\r\n') + '\r\n', { flag: 'wx' });
        await rename(temporary, file);
      } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
      return { file, count: folders.length };
    },
    async image(id, file) {
      if (!imageFile.test(file)) throw problem('候補画像が見つかりません。', 404);
      const job = await read(id);
      if (!job.tasks.some(task => task.images.some(image => image.file === file))) throw problem('候補画像が見つかりません。', 404);
      return readFile(path.join(folder(id), file));
    },
    async discardImages(id) {
      const release = await lock();
      try {
        const record = await read(id);
        await removeImages(record);
        return publicJob(record);
      } finally { await release(); }
    },
  };
}
