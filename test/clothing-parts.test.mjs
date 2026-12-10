import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd, writePsdBuffer } from 'ag-psd';
import {
  addClothingPart,
  compositePsd,
  estimateSleeveEndY,
  exportClothingReference,
  placeArtwork,
} from '../src/clothingParts.mjs';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { STATE_ROOT, sha256File } from '../src/utils.mjs';

const SIZE = 64;

function blank() {
  return new Uint8ClampedArray(SIZE * SIZE * 4);
}

function fill(imageData, { left, top, right, bottom }, color) {
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) imageData.data.set(color, (y * SIZE + x) * 4);
  }
}

// 上着を描く相手（服・首・顔・髪）を持つ小さなPSD。
// 服は y 20..28 が肩と袖で最も広く、y 28 以降は胴だけになる（袖の終わり）。
function fixturePsd(folder) {
  const spec = [
    ['BackHair', { left: 6, top: 6, right: 58, bottom: 26 }, [120, 60, 90, 255]],
    ['Topwear', null, [40, 120, 150, 255]],
    ['Neck', { left: 28, top: 18, right: 36, bottom: 24 }, [240, 210, 190, 255]],
    ['Face', { left: 22, top: 8, right: 42, bottom: 22 }, [250, 225, 205, 255]],
    ['FrontHair', { left: 20, top: 4, right: 44, bottom: 12 }, [200, 120, 140, 255]],
  ];
  const children = spec.map(([name, rect, color]) => {
    const imageData = { width: SIZE, height: SIZE, data: blank() };
    if (rect) {
      fill(imageData, rect, color);
    } else {
      fill(imageData, { left: 20, top: 28, right: 44, bottom: 46 }, color);
      fill(imageData, { left: 8, top: 20, right: 56, bottom: 28 }, color);
    }
    return { name, left: 0, top: 0, right: SIZE, bottom: SIZE, hidden: false, opacity: 1, blendMode: 'normal', imageData };
  });
  const file = path.join(folder, 'source.psd');
  fs.writeFileSync(file, writePsdBuffer({ width: SIZE, height: SIZE, children }, { generateThumbnail: false }));
  return file;
}

function tempFolder(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-clothing-parts-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return folder;
}

function artPng(file, rect, color = [230, 226, 210, 255]) {
  const imageData = { width: SIZE, height: SIZE, data: blank() };
  if (rect) fill(imageData, rect, color);
  writePngRgba(file, imageData);
  return file;
}

test('part ref: 下絵とガイドを書き出し、袖の終わりと服の範囲を記録する', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const report = exportClothingReference(source, { out: path.join(folder, 'ref') });
  assert.equal(report.ok, true);
  assert.deepEqual(report.canvas, { width: SIZE, height: SIZE });
  assert.deepEqual(report.layerBounds, { left: 8, top: 20, right: 56, bottom: 46, pixels: 48 * 8 + 24 * 18 });
  assert.equal(report.sleeveEndY, 28);
  for (const file of Object.values(report.files)) assert.equal(fs.existsSync(path.resolve(STATE_ROOT, '..', file)), true, file);
  const underlay = readPngRgba(path.join(folder, 'ref', 'ref-underlay.png'));
  assert.deepEqual([underlay.width, underlay.height], [SIZE, SIZE]);
  // 下絵は白背景なので、服も髪も無い左上は白。
  assert.deepEqual([...underlay.data.slice(0, 4)], [255, 255, 255, 255]);
  const guides = readPngRgba(path.join(folder, 'ref', 'ref-guides.png'));
  assert.notDeepEqual(Buffer.from(guides.data), Buffer.from(underlay.data));
  // 服だけを抜き出した画像は透明背景のまま。
  const layer = readPngRgba(path.join(folder, 'ref', 'ref-Topwear.png'));
  assert.equal(layer.data[3], 0);
  assert.equal(fs.existsSync(path.join(folder, 'ref', 'ref.json')), true);
});


test('part add: 服の直後に1層だけ足し、元の層と入力PSDを変えない', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const sourceHash = sha256File(source);
  const result = addClothingPart(source, {
    png: artPng(path.join(folder, 'overshirt.png'), { left: 14, top: 22, right: 50, bottom: 40 }),
    name: 'OverShirt',
    out: path.join(folder, 'run'),
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.layerCount, 6);
  for (const [key, value] of Object.entries(result.checks)) assert.equal(value, true, key);
  assert.deepEqual(result.artBounds, { left: 14, top: 22, right: 50, bottom: 40, pixels: 36 * 18 });
  assert.equal(result.overlapsFacePixels, 0);
  assert.equal(sha256File(source), sourceHash);
  const written = readPsd(fs.readFileSync(path.join(folder, 'run', 'character-overshirt.psd')), { useImageData: true, useRawThumbnail: true });
  const names = written.children.map((layer) => layer.name);
  assert.equal(names.indexOf('OverShirt'), names.indexOf('Topwear') + 1);
  const report = JSON.parse(fs.readFileSync(path.join(folder, 'run', 'report.json'), 'utf8'));
  assert.equal(report.checks.originalLayersExact, true);
  assert.equal(report.placeholder, false);
});

test('part add --placeholder: 仮の絵でも検証まで通る（本番の絵の代わり）', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const result = addClothingPart(source, { name: 'OverShirt', placeholder: true, out: path.join(folder, 'run') });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.placeholder, true);
  assert.ok(result.artBounds.pixels > 0);
  // 前開きのすき間（キャンバス中央から幅34px）は透明になる。
  const art = readPngRgba(path.join(folder, 'run', 'OverShirt.png'));
  const centerX = Math.round((545 + 725) / 2);
  assert.equal(art.data[(30 * SIZE + centerX) * 4 + 3], 0);
});

test('part add: 大きさ・名前・入れる位置・中身の誤りを日本語で止める', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const small = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4) };
  for (let i = 0; i < small.data.length; i += 4) small.data.set([200, 200, 200, 255], i);
  writePngRgba(path.join(folder, 'small.png'), small);
  assert.throws(() => addClothingPart(source, { png: path.join(folder, 'small.png'), name: 'OverShirt', out: path.join(folder, 'a') }), /キャンバスと同じ 64×64/);
  const png = artPng(path.join(folder, 'ok.png'), { left: 14, top: 22, right: 50, bottom: 40 });
  assert.throws(() => addClothingPart(source, { png, name: 'Topwear', out: path.join(folder, 'b') }), /既にあります/);
  assert.throws(() => addClothingPart(source, { png, name: '1st', out: path.join(folder, 'c') }), /英字で始まる/);
  assert.throws(() => addClothingPart(source, { png, name: 'OverShirt', after: 'Cape', out: path.join(folder, 'd') }), /Cape レイヤーがありません/);
  assert.throws(() => addClothingPart(source, { png: artPng(path.join(folder, 'empty.png')), name: 'OverShirt', out: path.join(folder, 'e') }), /全透明/);
  assert.throws(() => addClothingPart(source, { name: 'OverShirt', out: path.join(folder, 'f') }), /--png/);
});

test('part add: 顔にかかる絵は重なり画素として知らせる（止めはしない）', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const result = addClothingPart(source, {
    png: artPng(path.join(folder, 'too-high.png'), { left: 24, top: 10, right: 40, bottom: 30 }),
    name: 'OverShirt',
    out: path.join(folder, 'run'),
  });
  assert.equal(result.ok, true);
  assert.ok(result.overlapsFacePixels > 0);
});

test('compositePsd: 背景色を敷け、非表示の層は重ねない', (t) => {
  const folder = tempFolder(t);
  const file = fixturePsd(folder);
  const psd = readPsd(fs.readFileSync(file), { useImageData: true, useRawThumbnail: true });
  assert.equal(compositePsd(psd).data[3], 0);
  const white = compositePsd(psd, { background: [255, 255, 255] });
  assert.deepEqual([...white.data.slice(0, 4)], [255, 255, 255, 255]);
  psd.children[1].hidden = true;
  const withoutTopwear = compositePsd(psd, { background: [255, 255, 255] });
  const pixel = (30 * SIZE + 30) * 4;
  assert.notDeepEqual([...withoutTopwear.data.slice(pixel, pixel + 3)], [40, 120, 150]);
});

test('estimateSleeveEndY: 最も広い行より下で幅が細くなる最初の行', () => {
  const imageData = { width: SIZE, height: SIZE, data: blank() };
  fill(imageData, { left: 8, top: 20, right: 56, bottom: 28 }, [1, 1, 1, 255]);
  fill(imageData, { left: 20, top: 28, right: 44, bottom: 40 }, [1, 1, 1, 255]);
  assert.equal(estimateSleeveEndY(imageData), 28);
  assert.equal(estimateSleeveEndY({ width: SIZE, height: SIZE, data: blank() }), null);
});

test('placeArtwork: 拡大・移動・縮小を面積平均で行う', () => {
  // 2×2 の絵（赤・緑・青・透明）。
  const source = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
  source.data.set([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
  const at = (image, x, y) => [...image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];

  // 2倍: 1画素が 2×2 に広がる。
  const doubled = placeArtwork(source, { scale: 2, width: 4, height: 4 });
  assert.deepEqual(at(doubled, 0, 0), [255, 0, 0, 255]);
  assert.deepEqual(at(doubled, 1, 1), [255, 0, 0, 255]);
  assert.deepEqual(at(doubled, 3, 0), [0, 255, 0, 255]);
  assert.deepEqual(at(doubled, 3, 3), [0, 0, 0, 0]);

  // 移動: 指定した分だけ右下へずれ、残りは透明。
  const moved = placeArtwork(source, { scale: 2, offsetX: 1, offsetY: 1, width: 4, height: 4 });
  assert.equal(at(moved, 0, 0)[3], 0);
  assert.deepEqual(at(moved, 1, 1), [255, 0, 0, 255]);

  // 1/2倍: 4画素の平均。透明は色に混ぜず、アルファだけ 3/4 に下がる。
  const halved = placeArtwork(source, { scale: 0.5, width: 1, height: 1 });
  assert.deepEqual(at(halved, 0, 0), [85, 85, 85, 191]);

  // キャンバスの外にはみ出した絵は切り捨てる。
  const clipped = placeArtwork(source, { scale: 2, offsetX: -1, offsetY: -1, width: 4, height: 4 });
  assert.deepEqual(at(clipped, 0, 0), [255, 0, 0, 255]);
  assert.equal(at(clipped, 3, 3)[3], 0);

  assert.throws(() => placeArtwork(source, { scale: 0, width: 4, height: 4 }), /0 より大きい/);
});

test('part add --scale/--offset: 小さい絵をキャンバスに収めてから1層足す', (t) => {
  const folder = tempFolder(t);
  const source = fixturePsd(folder);
  const small = { width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4) };
  for (let i = 0; i < small.data.length; i += 4) small.data.set([210, 205, 195, 255], i);
  writePngRgba(path.join(folder, 'small.png'), small);
  const result = addClothingPart(source, {
    png: path.join(folder, 'small.png'),
    name: 'OverShirt',
    scale: 2,
    offset: '16,20',
    out: path.join(folder, 'run'),
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.transform, { scale: 2, offsetX: 16, offsetY: 20, sourceWidth: 16, sourceHeight: 16 });
  // 16×16 を2倍して (16,20) に置くので、服の範囲は 32×32。
  assert.deepEqual(result.artBounds, { left: 16, top: 20, right: 48, bottom: 52, pixels: 32 * 32 });
  const art = readPngRgba(path.join(folder, 'run', 'OverShirt.png'));
  assert.equal(art.data[(0 * SIZE + 0) * 4 + 3], 0);
  // 位置の指定が壊れているときは日本語で止める。
  assert.throws(
    () => addClothingPart(source, { png: path.join(folder, 'small.png'), name: 'Cape', offset: 'left,top', out: path.join(folder, 'ng') }),
    /数値で指定/,
  );
});
