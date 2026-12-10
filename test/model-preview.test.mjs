import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  listModels,
  loadModel,
  modelLayerPng,
  modelPreviewMiddleware,
  publicModel,
} from '../webui/modelPreviewServer.mjs';
import { pngSize } from '../webui/hopPreviewServer.mjs';
import { MODEL_PREVIEW_LAYER_NAMES, modelPreviewFixture } from './fixtures/model-preview.mjs';

// 「モデルの見た目」ページのサーバー側。完成 PSD を読んで、レイヤーを
// 重ねるのに必要な情報（位置・不透明度・表示）と画像を返す。
// 置き場の外（パストラバーサル）は読めないことをあわせて確かめる。

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'live2d4psd-model-preview-'));
}

function fakeResponse() {
  const response = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      response.headers[name.toLowerCase()] = String(value);
    },
    end(body) {
      if (body !== undefined) response.body = body;
    },
  };
  return response;
}

function callMiddleware(root, urlPath, method = 'GET') {
  const response = fakeResponse();
  let calledNext = false;
  modelPreviewMiddleware({ root })({ method, url: urlPath }, response, () => {
    calledNext = true;
  });
  const isJson = String(response.headers['content-type'] || '').startsWith('application/json');
  return {
    response,
    calledNext,
    json: isJson && response.body ? JSON.parse(String(response.body)) : null,
  };
}

test('lists the psd files in the folder and skips files it cannot read', () => {
  const root = temporaryRoot();
  assert.deepEqual(listModels({ root }), []);
  modelPreviewFixture(root, { id: 'character' });
  fs.writeFileSync(path.join(root, 'broken.psd'), Buffer.from('not a psd'));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'psd ではありません');
  fs.mkdirSync(path.join(root, 'folder.psd'));

  const items = listModels({ root });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'character');
  assert.equal(items[0].label, 'character');
  assert.equal(items[0].width, 64);
  assert.equal(items[0].height, 64);
  assert.equal(items[0].layerCount, 6);
  assert.equal(items[0].visibleLayerCount, 5);
  assert.equal(items[0].hiddenLayerCount, 1);
  assert.equal(items[0].layers, undefined);
  assert.ok(items[0].bytes > 0);
});

test('reads layers back to front with cropped image bounds', () => {
  const root = temporaryRoot();
  modelPreviewFixture(root, { id: 'character' });
  const model = loadModel('character', { root });
  assert.deepEqual(model.layers.map((layer) => layer.name), MODEL_PREVIEW_LAYER_NAMES);

  // 透明な余白は落とし、位置はキャンバス座標へ戻す。
  const padded = model.layers.find((layer) => layer.name === 'Padded');
  assert.deepEqual(
    { left: padded.left, top: padded.top, width: padded.width, height: padded.height },
    { left: 15, top: 17, width: 4, height: 4 },
  );

  // グループは中身だけを、グループの位置を足した状態で並べる。
  const eye = model.layers.find((layer) => layer.name === 'Eye');
  assert.deepEqual({ left: eye.left, top: eye.top, width: eye.width, height: eye.height }, { left: 20, top: 30, width: 10, height: 6 });

  const hidden = model.layers.find((layer) => layer.name === 'Hidden');
  assert.equal(hidden.visible, false);

  // PSD の不透明度は 0〜255 で保存されるため、1/255 の誤差は許容する。
  const front = model.layers.find((layer) => layer.name === 'Front');
  assert.ok(Math.abs(front.opacity - 0.5) < 0.01, `不透明度 ${front.opacity}`);

  const publicLayers = publicModel(model).layers;
  assert.equal(publicLayers[0].url, '/api/model-preview/character/layers/0.png');
  assert.equal(publicLayers[0].imageData, undefined);
});

test('serves each layer as a png of its visible area', () => {
  const root = temporaryRoot();
  modelPreviewFixture(root, { id: 'character' });
  const png = modelLayerPng('character', 1, { root });
  assert.ok(Buffer.isBuffer(png));
  assert.deepEqual(pngSize(png), { width: 4, height: 4 });
  // 2回目は作り直さない。
  assert.equal(modelLayerPng('character', 1, { root }), png);
});

test('rejects unknown models, bad names and out-of-range layers', () => {
  const root = temporaryRoot();
  modelPreviewFixture(root, { id: 'character' });
  assert.throws(() => loadModel('unknown', { root }), /見つかりません/);
  assert.throws(() => loadModel('../character', { root }), /モデル名/);
  assert.throws(() => loadModel('character/../character', { root }), /モデル名/);
  assert.throws(() => modelLayerPng('character', 6, { root }), /番号/);
  assert.throws(() => modelLayerPng('character', -1, { root }), /番号/);
  assert.throws(() => modelLayerPng('character', 1.5, { root }), /番号/);
});

test('answers list, detail and images as an api that skips other urls', () => {
  const root = temporaryRoot();
  modelPreviewFixture(root, { id: 'character' });

  const list = callMiddleware(root, '/api/model-preview');
  assert.equal(list.calledNext, false);
  assert.equal(list.response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(list.response.headers['cache-control'], 'no-store');
  assert.equal(list.json.items.length, 1);

  const detail = callMiddleware(root, '/api/model-preview/character');
  assert.equal(detail.response.statusCode, 200);
  assert.equal(detail.json.layers.length, 6);

  const image = callMiddleware(root, '/api/model-preview/character/layers/0.png');
  assert.equal(image.response.statusCode, 200);
  assert.equal(image.response.headers['content-type'], 'image/png');
  assert.equal(Number(image.response.headers['content-length']), image.response.body.length);
  assert.deepEqual(pngSize(image.response.body), { width: 64, height: 64 });

  const head = callMiddleware(root, '/api/model-preview/character/layers/0.png', 'HEAD');
  assert.equal(head.response.statusCode, 200);
  assert.equal(head.response.body, null);

  const other = callMiddleware(root, '/api/jobs');
  assert.equal(other.calledNext, true);

  const post = callMiddleware(root, '/api/model-preview/character', 'POST');
  assert.equal(post.response.statusCode, 405);
});

test('reports unreadable requests as json errors', () => {
  const root = temporaryRoot();
  modelPreviewFixture(root, { id: 'character' });

  const traversal = callMiddleware(root, '/api/model-preview/..%2Fsecret');
  assert.equal(traversal.response.statusCode, 404);
  assert.match(traversal.json.error, /モデル名/);

  const unknown = callMiddleware(root, '/api/model-preview/unknown');
  assert.equal(unknown.response.statusCode, 404);
  assert.match(unknown.json.error, /見つかりません/);

  const badLayer = callMiddleware(root, '/api/model-preview/character/layers/99.png');
  assert.equal(badLayer.response.statusCode, 404);
  assert.match(badLayer.json.error, /番号/);

  const notPng = callMiddleware(root, '/api/model-preview/character/layers/0.jpg');
  assert.equal(notPng.response.statusCode, 400);
  assert.match(notPng.json.error, /指定/);

  const extra = callMiddleware(root, '/api/model-preview/character/layers/0.png/more');
  assert.equal(extra.response.statusCode, 400);
});

test('an empty or missing folder shows nothing instead of failing', () => {
  const root = temporaryRoot();
  const missing = path.join(root, 'missing');
  const empty = callMiddleware(root, '/api/model-preview');
  assert.deepEqual(empty.json.items, []);
  assert.deepEqual(listModels({ root: missing }), []);
});

test('reuses the parsed model until the file changes', () => {
  const root = temporaryRoot();
  const file = modelPreviewFixture(root, { id: 'character' });
  const first = loadModel('character', { root });
  assert.equal(loadModel('character', { root }), first);
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.notEqual(loadModel('character', { root }), first);
});
