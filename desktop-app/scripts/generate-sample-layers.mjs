#!/usr/bin/env node
// サンプル PSD 生成のためのテスト用レイヤー群と入力画像を生成する。
// 既存の writePngRgba（src/psd.mjs）を使い、フルキャンバス RGBA レイヤーを書き出す。
// 実画像の代わりに単純な図形を使うため、変形品質の検証は対象外（構造チェックの疎通が目的）。
import fs from 'node:fs';
import path from 'node:path';
import { writePngRgba } from '../../src/psd.mjs';

const SIZE = 256;
const SKIN = [245, 200, 170];
const HAIR = [120, 80, 50];
const BACK_HAIR = [80, 55, 35];

function parseArgs(argv) {
  const options = {};
  for (const token of argv) {
    if (token.startsWith('--output-dir=')) options.outputDir = token.slice('--output-dir='.length);
    else if (token.startsWith('--input=')) options.input = token.slice('--input='.length);
  }
  if (!options.outputDir || !options.input) {
    console.error('Usage: generate-sample-layers.mjs --output-dir=DIR --input=FILE');
    process.exit(1);
  }
  return options;
}

function blank() {
  // 全透明（アルファ0）のフルキャンバス画像を作る。各レイヤーはこの上に
  // 図形を描いて作る（PSD 組み立てはフルキャンバス RGBA を前提とする）。
  return { width: SIZE, height: SIZE, data: new Uint8ClampedArray(SIZE * SIZE * 4) };
}

function fill(image, x0, y0, x1, y1, r, g, b, a = 255) {
  // 矩形を指定色で塗る。テストデータなので形状・輪郭の正確さは問わない。
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * image.width + x) * 4;
      image.data[i] = r;
      image.data[i + 1] = g;
      image.data[i + 2] = b;
      image.data[i + 3] = a;
    }
  }
  return image;
}

function layer(draw) {
  // 空キャンバスへ draw コールバックで図形を描き、1枚のレイヤーとして返す。
  const image = blank();
  draw(image);
  return image;
}

// Live2D 契約（configs/layer-contract.json）で必須のレイヤーを作る。
// 必須: Face / EyeWhiteL / EyeWhiteR / EyeL / EyeR / Mouth。
const layers = {
  'back hair.png': layer((img) => fill(img, 56, 32, 200, 88, ...BACK_HAIR)),
  'topwear.png': layer((img) => fill(img, 64, 192, 192, 224, 90, 120, 200)),
  'neck.png': layer((img) => fill(img, 104, 160, 152, 200, 230, 185, 155)),
  'face.png': layer((img) => fill(img, 96, 96, 160, 160, ...SKIN)),
  'eyewhite.png': layer((img) => {
    fill(img, 64, 96, 112, 128, 255, 255, 255);
    fill(img, 144, 96, 192, 128, 255, 255, 255);
  }),
  'irides.png': layer((img) => {
    fill(img, 72, 100, 104, 124, 40, 40, 40);
    fill(img, 152, 100, 184, 124, 40, 40, 40);
  }),
  'mouth.png': layer((img) => fill(img, 112, 140, 144, 152, 200, 80, 80)),
  'front hair.png': layer((img) => fill(img, 64, 48, 192, 96, ...HAIR)),
};

function main() {
  const { outputDir, input } = parseArgs(process.argv.slice(2));
  fs.mkdirSync(outputDir, { recursive: true });
  // Live2D 契約の必須レイヤー（Face/EyeWhiteL/R/EyeL/R/Mouth）を含むレイヤー群を書き出す。
  for (const [name, image] of Object.entries(layers)) {
    writePngRgba(path.join(outputDir, name), image);
  }
  // prepare 用の入力画像（単純なキャラクター風の 1 枚）。
  const inputImage = blank();
  fill(inputImage, 96, 96, 160, 160, ...SKIN);
  fill(inputImage, 64, 48, 192, 96, ...HAIR);
  fs.mkdirSync(path.dirname(input), { recursive: true });
  writePngRgba(input, inputImage);
  console.log(JSON.stringify({ outputDir, input, layers: Object.keys(layers).length }));
}

main();
