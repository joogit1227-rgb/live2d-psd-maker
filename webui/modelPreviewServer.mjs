import fs from 'node:fs';
import path from 'node:path';

import { initializeCanvas, readPsd } from 'ag-psd';

import { encodePngRgba } from '../src/psd.mjs';
import { PROJECT_ROOT } from '../src/utils.mjs';

// 「モデルの見た目」ページ（合成ビュー）が読むデータの置き場。
// 完成品（assets/final/psd/*.psd）を読み、レイヤーを重ねたときの見え方を
// PSD2Live を起動せずに確認できるようにする。PSD は変更しない（読み取り専用）。
export const MODEL_PSD_ROOT = process.env.LIVE2D4PSD_MODEL_PSD_ROOT
  ? path.resolve(process.env.LIVE2D4PSD_MODEL_PSD_ROOT)
  : path.join(PROJECT_ROOT, 'assets', 'final', 'psd');

// モデル名はファイル名（拡張子を除く）そのもの。URL のパス要素になるため形式を限定する。
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LAYER_FILE = /^(\d{1,4})\.png$/;
const PSD_FILE = /\.psd$/i;

// ag-psd は Node に無い Canvas を要求する。src/psd.mjs と同じ最小ダミーを
// ここでも渡す（このモジュールは webui 側の ag-psd を使うため、別インスタンス）。
let canvasReady = false;
function ensureCanvas() {
  if (canvasReady) return;
  const imageData = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
  initializeCanvas(
    (width, height) => ({ width, height, getContext: () => ({ createImageData: imageData }) }),
    imageData,
  );
  canvasReady = true;
}

function psdFiles(root) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && PSD_FILE.test(entry.name))
    .map((entry) => path.join(root, entry.name))
    .sort((left, right) => left.localeCompare(right, 'ja'));
}

function modelFile(id, root) {
  // パストラバーサル対策。形式を検証したうえで、置き場の直下だけを返す。
  if (typeof id !== 'string' || !MODEL_ID.test(id)) throw new Error('モデル名が不正です。');
  const resolved = path.resolve(root, `${id}.psd`);
  if (path.dirname(resolved) !== path.resolve(root)) throw new Error('置き場の外は読めません。');
  if (!fs.existsSync(resolved)) throw new Error('モデルが見つかりません。');
  return resolved;
}

// 完全に透明な余白を落として、描く範囲だけを返す。
// PSD のレイヤーはキャンバス全体の大きさを持つことが多く、そのまま配ると
// 転送量と描画の負担だけが増えるため（45層で 1280×1280 × 45枚）。
function cropToVisiblePixels(image) {
  const { width, height, data } = image;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4 + 3] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  const croppedWidth = right - left + 1;
  const croppedHeight = bottom - top + 1;
  if (croppedWidth === width && croppedHeight === height) {
    return { image: { width, height, data }, left: 0, top: 0 };
  }
  const cropped = new Uint8ClampedArray(croppedWidth * croppedHeight * 4);
  for (let y = 0; y < croppedHeight; y += 1) {
    const from = ((top + y) * width + left) * 4;
    cropped.set(data.subarray(from, from + croppedWidth * 4), y * croppedWidth * 4);
  }
  return { image: { width: croppedWidth, height: croppedHeight, data: cropped }, left, top };
}

// レイヤーは PSD の並び順（後ろ→前）のまま集める。グループは中身だけを平坦化し、
// グループが非表示なら中のレイヤーも非表示として扱う。
function collectLayers(nodes, inheritedVisible, layers) {
  for (const node of nodes || []) {
    const visible = inheritedVisible && !node.hidden;
    if (Array.isArray(node.children) && node.children.length > 0) {
      collectLayers(node.children, visible, layers);
      continue;
    }
    const image = node.imageData;
    if (!image || !image.width || !image.height) continue;
    const cropped = cropToVisiblePixels(image);
    if (!cropped) continue;
    const opacity = typeof node.opacity === 'number' ? Math.min(1, Math.max(0, node.opacity)) : 1;
    layers.push({
      index: layers.length,
      name: typeof node.name === 'string' ? node.name : '',
      left: Math.round((node.left ?? 0) + cropped.left),
      top: Math.round((node.top ?? 0) + cropped.top),
      width: cropped.image.width,
      height: cropped.image.height,
      visible,
      opacity: Math.round(opacity * 1000) / 1000,
      imageData: cropped.image,
    });
  }
}

const modelCache = new Map();

// PSD の読み込みは 1 回だけにして、同じ版を使い回す（45層で 0.3 秒ほど）。
// ファイルが更新されたら古い版は捨てる。
export function loadModel(id, { root = MODEL_PSD_ROOT } = {}) {
  const file = modelFile(id, root);
  const stat = fs.statSync(file);
  const cacheKey = `${file}|${stat.mtimeMs}|${stat.size}`;
  const cached = modelCache.get(cacheKey);
  if (cached) return cached;

  ensureCanvas();
  const psd = readPsd(new Uint8Array(fs.readFileSync(file)), {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
  });
  const layers = [];
  collectLayers(psd.children || [], true, layers);
  const model = {
    id,
    label: path.basename(file, path.extname(file)),
    width: psd.width,
    height: psd.height,
    layers,
    pngCache: new Map(),
    bytes: stat.size,
    modifiedAt: new Date(stat.mtimeMs).toISOString(),
  };
  for (const key of [...modelCache.keys()]) if (key.startsWith(`${file}|`)) modelCache.delete(key);
  modelCache.set(cacheKey, model);
  return model;
}

function layerUrl(id, index) {
  return `/api/model-preview/${encodeURIComponent(id)}/layers/${index}.png`;
}

function summary(model) {
  const hiddenLayerCount = model.layers.filter((layer) => !layer.visible).length;
  return {
    id: model.id,
    label: model.label,
    width: model.width,
    height: model.height,
    layerCount: model.layers.length,
    visibleLayerCount: model.layers.length - hiddenLayerCount,
    hiddenLayerCount,
    bytes: model.bytes,
    modifiedAt: model.modifiedAt,
  };
}

// 画面へ返す形（画素データは含めない）。
export function publicModel(model) {
  return {
    ...summary(model),
    layers: model.layers.map(({ imageData: _imageData, ...layer }) => ({
      ...layer,
      url: layerUrl(model.id, layer.index),
    })),
  };
}

export function listModels({ root = MODEL_PSD_ROOT } = {}) {
  const items = [];
  for (const file of psdFiles(root)) {
    const id = path.basename(file, path.extname(file));
    if (!MODEL_ID.test(id)) continue;
    try {
      items.push(summary(loadModel(id, { root })));
    } catch {
      // 読めない PSD は一覧に出さない（画面側で理由を出しても直せないため）。
    }
  }
  return items;
}

// 配信するレイヤー画像。番号は一覧（publicModel）の index と同じ。
export function modelLayerPng(id, index, { root = MODEL_PSD_ROOT } = {}) {
  const model = loadModel(id, { root });
  if (!Number.isInteger(index) || index < 0 || index >= model.layers.length) {
    throw new Error('レイヤーの番号が不正です。');
  }
  let png = model.pngCache.get(index);
  if (!png) {
    png = encodePngRgba(model.layers[index].imageData);
    model.pngCache.set(index, png);
  }
  return png;
}

function json(response, value, status = 200) {
  const body = JSON.stringify(value);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Length', String(Buffer.byteLength(body)));
  response.setHeader('Cache-Control', 'no-store');
  response.end(body);
}

// Vite の開発サーバーと QA スクリプトの両方から使う。
// どの置き場を読むかは root で差し替えられる（テストと QA は一時フォルダを使う）。
export function modelPreviewMiddleware({ root = MODEL_PSD_ROOT } = {}) {
  return function middleware(request, response, next) {
    const url = new URL(request.url || '/', 'http://localhost');
    const prefix = '/api/model-preview';
    if (!url.pathname.startsWith(prefix)) {
      if (typeof next === 'function') next();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      json(response, { error: 'この操作には対応していません。' }, 405);
      return;
    }
    const segments = url.pathname
      .slice(prefix.length)
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));

    if (segments.length === 0) {
      json(response, { items: listModels({ root }) });
      return;
    }
    if (segments.length === 1) {
      try {
        json(response, publicModel(loadModel(segments[0], { root })));
      } catch (error) {
        json(response, { error: error instanceof Error ? error.message : 'モデルを読めません。' }, 404);
      }
      return;
    }
    const match = segments.length === 3 ? LAYER_FILE.exec(segments[2]) : null;
    if (match) {
      let png;
      try {
        png = modelLayerPng(segments[0], Number(match[1]), { root });
      } catch (error) {
        json(response, { error: error instanceof Error ? error.message : '画像を読めません。' }, 404);
        return;
      }
      response.statusCode = 200;
      response.setHeader('Content-Type', 'image/png');
      response.setHeader('Content-Length', String(png.length));
      response.setHeader('Cache-Control', 'no-store');
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      response.end(png);
      return;
    }
    json(response, { error: '画像の指定が不正です。' }, 400);
  };
}
