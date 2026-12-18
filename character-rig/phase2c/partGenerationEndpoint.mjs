import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { STATE_ROOT } from '../../src/utils.mjs';
import { maxPsdBytes, psdCandidates } from '../phase2b/psdCandidates.mjs';
import { createGeminiImageClient, maxImageBytes, readLimited } from './geminiImageClient.mjs';
import { createGenerationJobs } from './generationJobs.mjs';
import { windowsGeminiCredentials } from './windowsGeminiCredentials.mjs';

const endpoint = '/api/character-rig/part-materials';
const quoteBytes = 3 * (4 * Math.ceil(maxImageBytes / 3)) + 512 * 1024;
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function reply(response, status, payload, type = 'application/json; charset=utf-8') {
  if (response.destroyed) return;
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
  response.end(type.startsWith('application/json') ? JSON.stringify(payload) : payload);
}

async function json(request, limit) {
  if (request.headers['content-type'] !== 'application/json') throw Object.assign(new Error('送信形式を確認してください。'), { status: 415 });
  if (Number(request.headers['content-length']) > limit) throw Object.assign(new Error('送信容量が上限を超えています。'), { status: 413 });
  const bytes = await readLimited(request, limit);
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw Object.assign(new Error('送信した条件が壊れています。'), { status: 400 }); }
}

async function openInExplorer(directory) {
  const message = 'エクスプローラーで保存フォルダを開けませんでした。';
  if (process.platform !== 'win32') throw Object.assign(new Error(message), { status: 501 });
  const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe');
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [directory], { stdio: 'ignore' });
    child.once('error', () => reject(Object.assign(new Error(message), { status: 503 })));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export function partGenerationEndpoint({ root = path.join(STATE_ROOT, 'rig-part-generation'),
  credentials = windowsGeminiCredentials(), clientFactory = createGeminiImageClient, openFolder = openInExplorer,
  maxCalls = process.env.RIG_GEMINI_DAILY_CALLS === undefined ? null : Number(process.env.RIG_GEMINI_DAILY_CALLS),
  budget = process.env.RIG_GEMINI_DAILY_USD === undefined ? null : Number(process.env.RIG_GEMINI_DAILY_USD),
  timeout } = {}) {
  const session = randomUUID();
  const settingsValid = (maxCalls === null || (Number.isSafeInteger(maxCalls) && maxCalls >= 0)) &&
    (budget === null || (Number.isFinite(budget) && budget >= 0));
  let usable, activeKey, changing = false, starting = false;
  const jobs = createGenerationJobs(root, { getClient: () => usable, maxCalls, budget, timeout });
  async function refreshCredential() {
    if (changing || jobs.running()) return;
    let key;
    try { key = await credentials?.read(); }
    catch { key = null; }
    if (changing || jobs.running()) return;
    if (key !== activeKey) {
      activeKey = key;
      usable = key && settingsValid ? clientFactory(key) : undefined;
      jobs.clearQuotes();
    }
  }
  async function middleware(request, response, next) {
    const url = request.url ?? '';
    if (url !== endpoint && !url.startsWith(endpoint + '/')) return next();
    const { method, headers, socket } = request;
    const host = '127.0.0.1:' + socket.localPort, origin = 'http://' + host;
    if (!localAddresses.has(socket.remoteAddress) || headers.host !== host || headers['sec-fetch-site'] !== 'same-origin' ||
        (method === 'POST' && headers.origin !== origin) || (headers.origin && headers.origin !== origin)) {
      return reply(response, 403, { error: '同じ端末の編集画面から操作してください。' });
    }
    const route = url.slice(endpoint.length);
    if (route === '/session' && method === 'GET') {
      await refreshCredential();
      return reply(response, 200, { session, available: Boolean(usable),
        error: settingsValid ? null : 'Windows側で予算と回数上限を正しく設定してください。' });
    }
    if (headers['x-rig-session'] !== session) return reply(response, 403, { error: '編集画面を開き直してください。' });
    try {
      if (method === 'POST' && route === '/credentials') {
        const body = await json(request, 1024);
        if (!settingsValid) return reply(response, 503, { error: 'Windows側の予算と回数上限を確認してください。' });
        if (!credentials) return reply(response, 503, { error: 'APIキーの設定はWindowsで利用できます。' });
        if (!['register', 'remove'].includes(body?.action) || Object.keys(body).length !== 1) {
          return reply(response, 400, { error: 'Windowsの設定画面から操作してください。' });
        }
        if (changing || starting || jobs.running()) return reply(response, 409, { error: '処理が終わってからAPIキーを変更してください。' });
        changing = true;
        let updated;
        try {
          if (body.action === 'register') updated = await credentials.register();
          else { await credentials.remove(); updated = true; }
        } finally { changing = false; }
        await refreshCredential();
        jobs.clearQuotes();
        return reply(response, 200, { available: Boolean(usable), updated });
      }
      if (method === 'POST' && route === '/connection') {
        await json(request, 1024);
        await refreshCredential();
        if (!usable) return reply(response, 503, { error: 'Gemini APIキーを設定してください。' });
        return reply(response, 200, { modelAvailable: await usable.check(AbortSignal.timeout(7000)) });
      }
      if (method === 'POST' && route === '/quote') {
        const body = await json(request, quoteBytes);
        await refreshCredential();
        if (changing) return reply(response, 409, { error: 'APIキーの設定を先に完了してください。' });
        return reply(response, 200, await jobs.quote(body));
      }
      if (method === 'POST' && route === '/start') {
        const { id } = await json(request, 1024);
        if (changing || starting) return reply(response, 409, { error: '他の操作を完了してから試してください。' });
        starting = true;
        try {
          await refreshCredential();
          return reply(response, 202, await jobs.start(id));
        } finally { starting = false; }
      }
      if (method === 'POST' && route === '/history') {
        const { projectId, inputSha256 } = await json(request, 1024);
        return reply(response, 200, await jobs.history(projectId, inputSha256));
      }
      if (method === 'POST' && route === '/recent-images') {
        const { projectId, inputSha256 } = await json(request, 1024);
        return reply(response, 200, await jobs.recentImages(projectId, inputSha256));
      }
      if (method === 'GET' && route === '/saved-folders') return reply(response, 200, await jobs.savedFolders());
      if (method === 'POST' && route === '/saved-folders/save-paths') {
        await json(request, 1024);
        return reply(response, 200, await jobs.saveFolderPaths());
      }
      if (method === 'POST' && route === '/psd') {
        if (headers['content-type'] !== 'application/octet-stream') return reply(response, 415, { error: 'PSDを選んでください。' });
        const bytes = await readLimited(request, maxPsdBytes);
        try { return reply(response, 200, psdCandidates(bytes)); }
        catch { return reply(response, 422, { error: 'PSDを読み込めません。RGB・8ビットの画像レイヤーと容量を確認してください。' }); }
      }
      const match = /^\/jobs\/([0-9a-f-]{36})(?:\/(cancel|discard|images\/(\d+-\d+\.png)))?$/.exec(route);
      const open = /^\/jobs\/([0-9a-f-]{36})\/open-folder$/.exec(route);
      if (method === 'POST' && open) {
        await json(request, 1024);
        await openFolder(await jobs.savedFolder(open[1]));
        return reply(response, 200, { opened: true });
      }
      if (match && method === 'GET' && match[3]) return reply(response, 200, await jobs.image(match[1], match[3]), 'image/png');
      if (match && method === 'GET' && !match[2]) return reply(response, 200, await jobs.status(match[1]));
      if (match && method === 'POST' && ['cancel', 'discard'].includes(match[2])) {
        await json(request, 1024);
        if (match[2] === 'discard') return reply(response, 200, await jobs.discardImages(match[1]));
        jobs.cancel(match[1]);
        return reply(response, 200, await jobs.status(match[1]));
      }
      return reply(response, 404, { error: '指定した操作が見つかりません。' });
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
      const message = status === 500 ? '画像または利用履歴の処理に失敗しました。内容と空き容量を確認してください。' : error.message;
      return reply(response, status, { error: message });
    }
  }
  function install(server) { server.middlewares.use(middleware); }
  return { name: 'local-character-rig-part-materials', configureServer: install, configurePreviewServer: install };
}
