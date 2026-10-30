import fs from 'node:fs';
import path from 'node:path';

import { STATE_ROOT } from '../src/utils.mjs';

// 「動きの確認」ページが読むデータの置き場。
// 1セット = 1フォルダ（frames.json + rig/ のフレーム画像）で、セット名がそのまま ID になる。
// 画像は PSD2Live で「モデルの中の動きだけ」を描いたもの（視点は固定）で、
// アプリ側の上下のずらしはブラウザで足す（src/hopLift.mjs）。
export const HOP_PREVIEW_ROOT = process.env.LIVE2D4PSD_HOP_PREVIEW_ROOT
  ? path.resolve(process.env.LIVE2D4PSD_HOP_PREVIEW_ROOT)
  : path.join(STATE_ROOT, 'motion-preview');

const SET_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FRAME_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.png$/;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// PNG の先頭（IHDR）から幅と高さだけ読む。画像を読み込まなくても
// 「キャンバスpx → 画像px」の倍率と床の位置を出せるようにするため。
export function pngSize(buffer) {
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('PNG ではありません。');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function number(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function setRoot(setId, root) {
  // パストラバーサル対策。ID は形式検証したうえで、置き場の直下だけを返す。
  if (typeof setId !== 'string' || !SET_ID.test(setId)) throw new Error('セット名が不正です。');
  const resolved = path.resolve(root, setId);
  if (path.dirname(resolved) !== path.resolve(root)) throw new Error('置き場の外は読めません。');
  return resolved;
}

// 1セット分を読み込む。必要な情報が欠けているセットは null（＝一覧に出さない）。
export function loadHopPreview(setId, { root = HOP_PREVIEW_ROOT } = {}) {
  const setDir = setRoot(setId, root);
  const meta = readJson(path.join(setDir, 'frames.json'));
  if (!meta || !Array.isArray(meta.frames) || meta.frames.length === 0) return null;
  const frames = [];
  for (const frame of meta.frames) {
    const name = frame?.name;
    if (typeof name !== 'string' || !FRAME_NAME.test(name)) continue;
    if (!fs.existsSync(path.join(setDir, 'rig', name))) continue;
    frames.push({
      time: number(frame.time),
      name,
      url: `/api/hop-preview/${encodeURIComponent(setId)}/${encodeURIComponent(name)}`,
      offsetPx: number(frame.offsetPx),
      airPx: number(frame.airPx),
    });
  }
  if (frames.length === 0) return null;

  const image = pngSize(fs.readFileSync(path.join(setDir, 'rig', frames[0].name)));
  const rect = meta.viewport?.restRect ?? {};
  const modelCanvasSize = number(meta.modelCanvasSize, 1280);
  const rectHeight = number(rect.height, modelCanvasSize);
  const rectTop = number(rect.top, 0);
  // キャンバスpx を画像px に直す倍率。画像は表示用に縮小されているので、
  // ずらし量・床の位置はこの倍率を通して描く。
  const imagePxPerCanvasPx = rectHeight > 0 ? image.height / rectHeight : 1;
  const floorCanvasY = number(meta.floorCanvasY, NaN);

  return {
    id: setId,
    label: typeof meta.label === 'string' && meta.label ? meta.label : setId,
    motion: typeof meta.motion === 'string' ? meta.motion : '',
    note: typeof meta.note === 'string' ? meta.note : '',
    duration: number(meta.duration, frames[frames.length - 1].time),
    modelCanvasSize,
    image,
    imagePxPerCanvasPx,
    floorImageY: Number.isFinite(floorCanvasY) ? (floorCanvasY - rectTop) * imagePxPerCanvasPx : null,
    frames,
  };
}

export function listHopPreviews({ root = HOP_PREVIEW_ROOT } = {}) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return [];
  const items = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SET_ID.test(entry.name)) continue;
    const set = loadHopPreview(entry.name, { root });
    if (set) items.push(set);
  }
  return items.sort((left, right) => left.label.localeCompare(right.label, 'ja'));
}

// 配信するフレーム画像の絶対パス。セット名とファイル名を検証し、
// rig/ の中に収まっているものだけ返す。
export function hopPreviewFrame(setId, fileName, { root = HOP_PREVIEW_ROOT } = {}) {
  if (typeof fileName !== 'string' || !FRAME_NAME.test(fileName)) throw new Error('画像名が不正です。');
  const setDir = setRoot(setId, root);
  const resolved = path.resolve(setDir, 'rig', fileName);
  if (path.dirname(resolved) !== path.resolve(setDir, 'rig')) throw new Error('置き場の外は読めません。');
  if (!fs.existsSync(resolved)) throw new Error('画像が見つかりません。');
  return resolved;
}

function json(response, value, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(value));
}

export function hopPreviewMiddleware({ root = HOP_PREVIEW_ROOT } = {}) {
  return function middleware(request, response, next) {
    const url = new URL(request.url || '/', 'http://localhost');
    const prefix = '/api/hop-preview';
    if (!url.pathname.startsWith(prefix)) return next();
    if (request.method !== 'GET' && request.method !== 'HEAD') return next();
    const segments = url.pathname.slice(prefix.length).split('/').filter(Boolean).map(decodeURIComponent);
    if (segments.length === 0) {
      json(response, { items: listHopPreviews({ root }) });
      return;
    }
    if (segments.length !== 2) {
      json(response, { error: '画像の指定が不正です。' }, 400);
      return;
    }
    let file;
    try {
      file = hopPreviewFrame(segments[0], segments[1], { root });
    } catch (error) {
      json(response, { error: error instanceof Error ? error.message : '画像を読めません。' }, 404);
      return;
    }
    response.statusCode = 200;
    response.setHeader('Content-Type', 'image/png');
    response.setHeader('Content-Length', String(fs.statSync(file).size));
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    const stream = fs.createReadStream(file);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  };
}
