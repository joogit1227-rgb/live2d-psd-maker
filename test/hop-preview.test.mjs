import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  hopPreviewFrame,
  hopPreviewMiddleware,
  listHopPreviews,
  loadHopPreview,
  pngSize,
} from '../webui/hopPreviewServer.mjs';
import { HOP_PREVIEW_RECT, hopPreviewFixture } from './fixtures/hop-preview.mjs';

// 「動きの確認」ページのサーバー側。PSD2Live が書き出したセットだけを一覧に出し、
// 置き場の外（パストラバーサル）は読めないことを確かめる。

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'live2d4psd-hop-preview-'));
}

// ミドルウェアの JSON 応答だけを捕まえる最小限の response。
function fakeResponse() {
  const response = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { response.headers[name.toLowerCase()] = String(value); },
    end(body) { if (body) response.body = String(body); },
  };
  return response;
}

function callMiddleware(root, urlPath) {
  const response = fakeResponse();
  let calledNext = false;
  hopPreviewMiddleware({ root })({ method: 'GET', url: urlPath }, response, () => { calledNext = true; });
  return { response, calledNext, json: response.body ? JSON.parse(response.body) : null };
}

test('lists only sets that have frames and images', () => {
  const root = temporaryRoot();
  assert.deepEqual(listHopPreviews({ root }), []);
  hopPreviewFixture(root, { setId: 'hop' });
  hopPreviewFixture(root, { setId: 'broken', writeFrames: false, frames: [{ time: 0, name: 'missing.png', offsetPx: 0, airPx: 0 }] });
  fs.mkdirSync(path.join(root, 'no-json'));
  const items = listHopPreviews({ root });
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 'hop');
  assert.equal(items[0].label, 'その場で弾む');
  assert.equal(items[0].duration, 1.15);
  assert.equal(items[0].frames.length, 3);
  assert.equal(items[0].frames[1].url, '/api/hop-preview/hop/t0_30.png');
  assert.equal(items[0].frames[1].offsetPx, 72.5);
  assert.equal(items[0].modelCanvasSize, 1280);
});

test('derives image scale and floor position from the rendered frame size', () => {
  const root = temporaryRoot();
  hopPreviewFixture(root, { setId: 'hop' });
  const set = loadHopPreview('hop', { root });
  // 4x4 のテスト画像なので、キャンバスpx→画像px の倍率は 4 / 1442.8。
  assert.equal(set.imagePxPerCanvasPx, 4 / HOP_PREVIEW_RECT.height);
  assert.equal(set.floorImageY, (1259 - HOP_PREVIEW_RECT.top) * set.imagePxPerCanvasPx);
});

test('reads png size from the IHDR header', () => {
  const root = temporaryRoot();
  hopPreviewFixture(root, { setId: 'hop' });
  const buffer = fs.readFileSync(path.join(root, 'hop', 'rig', 't0_00.png'));
  assert.deepEqual(pngSize(buffer), { width: 4, height: 4 });
  assert.throws(() => pngSize(Buffer.from('not a png')), /PNG/);
});

test('serves the frame only from the set directory', () => {
  const root = temporaryRoot();
  hopPreviewFixture(root, { setId: 'hop' });
  const file = hopPreviewFrame('hop', 't0_00.png', { root });
  assert.equal(path.dirname(file), path.join(root, 'hop', 'rig'));
  assert.throws(() => hopPreviewFrame('hop', '../frames.json', { root }), /画像名/);
  assert.throws(() => hopPreviewFrame('hop', 'missing.png', { root }), /見つかりません/);
  assert.throws(() => hopPreviewFrame('../hop', 't0_00.png', { root }), /セット名/);
});

test('answers list and image errors as json', () => {
  const root = temporaryRoot();
  hopPreviewFixture(root, { setId: 'hop' });
  const list = callMiddleware(root, '/api/hop-preview');
  assert.equal(list.calledNext, false);
  assert.equal(list.response.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(list.json.items.length, 1);

  const traversal = callMiddleware(root, '/api/hop-preview/hop/..%2F..%2Fsecret.png');
  assert.equal(traversal.response.statusCode, 404);
  assert.match(traversal.json.error, /画像名/);

  const unknown = callMiddleware(root, '/api/hop-preview/unknown/t0_00.png');
  assert.equal(unknown.response.statusCode, 404);
  assert.match(unknown.json.error, /見つかりません/);

  const other = callMiddleware(root, '/api/jobs');
  assert.equal(other.calledNext, true);
});
