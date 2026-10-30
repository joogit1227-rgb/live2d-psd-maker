import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readPngRgba, writePngRgba } from '../src/psd.mjs';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { preserveComposite } from '../src/expressionPsd.mjs';

const root = process.argv[2];
if (!root) throw new Error('作業フォルダを指定してください。');

const mk = (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) });
initializeCanvas(mk, mk);

const setPixel = (data, width, x, y, rgba) => {
  if (x < 0 || y < 0 || x >= width || y >= data.length / 4 / width) return;
  data.set(rgba, (y * width + x) * 4);
};

function repairNormal(input, output) {
  // 参照画像から口と顎の点だけを抜き出した派生素材を、そのまま使用する。
  // 描き直しや色補正は行わず、元PSD側の画素には触れない。
  const reference = path.join(root, 'assets', 'Mouth_Normal-reference-e.png');
  if (!fs.existsSync(reference)) throw new Error(`参照素材がありません: ${reference}`);
  fs.copyFileSync(reference, output);
}

function repairHalfOpen(input, output) {
  const image = readPngRgba(input);
  const { data, width } = image;
  const left = 620; const right = 649; const center = (left + right) / 2;
  const outline = [70, 35, 32, 225];
  const pink = [164, 88, 96, 225];
  // Replace the broken lower fringe with one continuous, compact curved mouth.
  const spans = [[170, 622, 647], [171, 622, 647], [172, 624, 645],
    [173, 626, 643], [174, 628, 641], [175, 631, 638], [176, 633, 636]];
  for (let y = 169; y <= 178; y += 1) {
    for (let x = left; x <= right; x += 1) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);
  }
  for (const [y, spanLeft, spanRight] of spans) {
    for (let x = spanLeft; x <= spanRight; x += 1) {
      const edge = x === spanLeft || x === spanRight || y === 170 || y === 176;
      setPixel(data, width, x, y, edge ? outline : pink);
    }
  }
  writePngRgba(output, image);
}

const normal = path.join(root, 'assets', 'Mouth_Normal-lipcolor-v1.png');
const half = path.join(root, 'assets', 'Mouth_HalfOpen-upper-outline-v3.png');
const chin = path.join(root, 'assets', 'Smile_Jaw-reference-e-dot.png');
repairNormal(path.join(root, 'diagnostics', 'Mouth_Normal.png'), normal);
repairHalfOpen(path.join(root, 'assets', 'Mouth_HalfOpen-upper-outline.png'), half);
// 顎の点も参照画像から抜き出した派生素材をそのまま使用する。
const chinReference = path.join(root, 'assets', 'Smile_Jaw-reference-e-dot.png');
if (!fs.existsSync(chinReference)) throw new Error(`顎の点の参照素材がありません: ${chinReference}`);

const originalFile = path.join(root, 'working', 'eyes-46.psd');
const outputFile = path.join(root, 'working', 'eyes-45-mouth-color-fixed.psd');
const original = fs.readFileSync(originalFile);
const psd = readPsd(new Uint8Array(original), { useImageData: true, useRawThumbnail: true });
const normalLayer = psd.children.find((layer) => layer.name === 'Mouth_Normal');
const halfLayer = psd.children.find((layer) => layer.name === 'Mouth_HalfOpen');
const jawLayer = psd.children.find((layer) => layer.name === 'Smile_Jaw');
if (!normalLayer || !halfLayer) throw new Error('対象の口レイヤーが見つかりません。');
normalLayer.imageData = readPngRgba(normal);
halfLayer.imageData = readPngRgba(half);
if (jawLayer) { jawLayer.imageData = readPngRgba(chin); jawLayer.hidden = false; }
const angryIndex = psd.children.findIndex((layer) => layer.name === 'Mouth_Angry');
if (angryIndex >= 0) psd.children.splice(angryIndex, 1);
const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
fs.writeFileSync(outputFile, preserveComposite(original, Buffer.from(generated)), { flag: 'w' });

const check = readPsd(new Uint8Array(fs.readFileSync(outputFile)), { useImageData: true, useRawThumbnail: true });
const manifest = {
  schemaVersion: 1,
  source: path.relative(root, originalFile),
  output: path.relative(root, outputFile),
  layerCount: check.children.length,
  repaired: ['Mouth_Normal', 'Mouth_HalfOpen', 'Smile_Jaw(visible)'],
  mouthAngry: 'removed-from-derived-work-copy',
  originalSha256: crypto.createHash('sha256').update(original).digest('hex'),
  outputSha256: crypto.createHash('sha256').update(fs.readFileSync(outputFile)).digest('hex'),
  sourcePreserved: crypto.createHash('sha256').update(fs.readFileSync(originalFile)).digest('hex') === crypto.createHash('sha256').update(original).digest('hex'),
  mouthReference: 'assets/Mouth_Normal-reference-e.png',
  jawReference: 'assets/Smile_Jaw-reference-e-dot.png',
  mouthReferenceMode: 'reference-pixels-only-with-transparent-background',
};
fs.writeFileSync(path.join(root, 'diagnostics', 'mouth-color-fix-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'w' });
console.log(JSON.stringify(manifest));
