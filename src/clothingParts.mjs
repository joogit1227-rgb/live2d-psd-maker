// 完成PSDに「上に着る服」を1枚足すための入口。
//
// できること:
//  - `part ref`  : 描くための下絵（白背景の合成）と、位置合わせ用のガイド線を書き出す
//  - `part add`  : 透過PNGを層として1枚足し、元の層が無傷なことを読み戻しで検証する
//
// 前提（実測値）: 完成PSDの各層はキャンバス全面（1280×1280）の RGBA。
// そのため上着のPNGも **キャンバスと同じ大きさ** で描けば、位置合わせの計算は要りません。
// 数値の根拠は `docs/clothing-layers.md`。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readPsd, writePsdBuffer } from 'ag-psd';
import { BUST_WARP_RECT } from './bustSway.mjs';
import { layerState, preserveComposite } from './expressionPsd.mjs';
import { runQa } from './qa.mjs';
import { readPngRgba, writePngRgba } from './psd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { PROJECT_ROOT, STATE_ROOT, loadDefaults, relativeProjectPath, writeJson } from './utils.mjs';

const READ_OPTIONS = { useImageData: true, useRawThumbnail: true };
const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');

export const CLOTHING_ROOT = path.join(STATE_ROOT, 'clothing');
// 上に着せるので、服の層（Topwear）の **直後＝手前** に入れる。
export const ADD_DEFAULT_AFTER = 'Topwear';
export const LAYER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

// ガイド画像の色（`docs/clothing-layers.md` の説明と同じ色を使う）。
export const GUIDE_COLORS = Object.freeze({
  canvas: [120, 120, 120], // キャンバスの外周
  bust: [232, 120, 60], // 胸の揺れの枠（この外は揺れない）
  sleeve: [60, 120, 220], // 服の袖が終わる高さ（腕が外に出る位置）
  center: [150, 150, 150], // 体の中心
});

function runId(prefix) {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
}

// レポートにはプロジェクト相対パスしか書かない（ローカル絶対パスを残さない規約）。
// そのため出力先はプロジェクト内に限る。
function resolveOut(out, prefix) {
  const folder = out ? path.resolve(out) : path.join(CLOTHING_ROOT, runId(prefix));
  const relative = path.relative(PROJECT_ROOT, folder);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('--out はプロジェクト内のフォルダを指定してください（例: .still2rig-psd/clothing/ref）。');
  }
  return folder;
}

function readFlatPsd(file) {
  const bytes = fs.readFileSync(file);
  const psd = readPsd(bytes, READ_OPTIONS);
  if (!psd.children?.length) throw new Error('レイヤーのあるPSDを指定してください。');
  if (psd.children.some((layer) => layer.children || !layer.imageData)) {
    throw new Error('グループ化されていない（平坦な）PSDを指定してください。');
  }
  return { bytes, psd };
}

// 透過画素を持つ層を、奥→手前の順に重ねる（straight alpha の source-over）。
function alphaOver(destination, source, opacity = 1) {
  for (let i = 0; i < destination.length; i += 4) {
    const sa = (source[i + 3] / 255) * opacity;
    if (sa <= 0) continue;
    const da = destination[i + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) continue;
    for (let channel = 0; channel < 3; channel += 1) {
      destination[i + channel] = Math.round((source[i + channel] * sa + destination[i + channel] * da * (1 - sa)) / outA);
    }
    destination[i + 3] = Math.round(outA * 255);
  }
}

/**
 * PSD の表示レイヤーを1枚の画像に重ねる。
 * @param {object} psd readPsd の結果
 * @param {{ background?: number[] | null }} [options] background は [r,g,b]（既定は透明）
 */
export function compositePsd(psd, { background = null } = {}) {
  const width = psd.width;
  const height = psd.height;
  const data = new Uint8ClampedArray(width * height * 4);
  if (background) {
    for (let i = 0; i < data.length; i += 4) data.set([background[0], background[1], background[2], 255], i);
  }
  for (const layer of psd.children) {
    if (layer.hidden || !layer.imageData) continue;
    if (layer.imageData.width !== width || layer.imageData.height !== height) continue;
    alphaOver(data, layer.imageData.data, layer.opacity ?? 1);
  }
  return { width, height, data };
}

function alphaBounds(image, threshold) {
  const { width, height, data } = image;
  let left = width, top = height, right = -1, bottom = -1, pixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      pixels += 1;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return pixels === 0 ? null : { left, top, right: right + 1, bottom: bottom + 1, pixels };
}

function opacityAt(image, x, y) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0;
  return image.data[(y * image.width + x) * 4 + 3];
}

// 元の絵の画素を、行き先の画素が覆う範囲で平均する（面積平均法）。
// 縮小しても 1px の輪郭線が消えにくく、透明部分の色が黒ずまないよう、
// 色はアルファで重み付けしてから平均する。
function sampleArea(image, sx0, sy0, sx1, sy1) {
  const { width, data } = image;
  const xStart = Math.max(0, Math.floor(sx0));
  const xEnd = Math.min(image.width, Math.ceil(sx1));
  const yStart = Math.max(0, Math.floor(sy0));
  const yEnd = Math.min(image.height, Math.ceil(sy1));
  if (xEnd <= xStart || yEnd <= yStart) return null;
  let r = 0, g = 0, b = 0, alpha = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    const wy = Math.min(y + 1, sy1) - Math.max(y, sy0);
    if (wy <= 0) continue;
    for (let x = xStart; x < xEnd; x += 1) {
      const wx = Math.min(x + 1, sx1) - Math.max(x, sx0);
      if (wx <= 0) continue;
      const index = (y * width + x) * 4;
      const weight = wx * wy;
      const sa = data[index + 3] / 255;
      if (sa > 0) {
        r += data[index] * sa * weight;
        g += data[index + 1] * sa * weight;
        b += data[index + 2] * sa * weight;
        alpha += sa * weight;
      }
    }
  }
  const area = (sx1 - sx0) * (sy1 - sy0);
  if (area <= 0 || alpha <= 0) return null;
  return [r / alpha, g / alpha, b / alpha, Math.round(Math.min(1, alpha / area) * 255)];
}

/**
 * 上着の絵をキャンバスへ収める（拡大縮小と位置決め）。
 * 絵が 1280×1280 でないとき、または体に合わせて動かしたいときに使う。
 * @param {{ width: number, height: number, data: Uint8ClampedArray }} image 元の絵
 * @param {{ scale?: number, offsetX?: number, offsetY?: number, width: number, height: number }} options
 *   scale は拡大率（1 = 元の大きさ）、offsetX/offsetY はキャンバス左上からのずれ。
 * @returns {{ width: number, height: number, data: Uint8ClampedArray }} キャンバスと同じ大きさの絵
 */
export function placeArtwork(image, { scale = 1, offsetX = 0, offsetY = 0, width, height }) {
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('--scale は 0 より大きい数を指定してください。');
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) throw new Error('--offset は「X,Y」の形で指定してください（例: 375,186）。');
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy0 = (y - offsetY) / scale;
    const sy1 = (y + 1 - offsetY) / scale;
    if (sy1 <= 0 || sy0 >= image.height) continue;
    for (let x = 0; x < width; x += 1) {
      const sx0 = (x - offsetX) / scale;
      const sx1 = (x + 1 - offsetX) / scale;
      if (sx1 <= 0 || sx0 >= image.width) continue;
      const pixel = sampleArea(image, sx0, sy0, sx1, sy1);
      if (!pixel) continue;
      data.set([Math.round(pixel[0]), Math.round(pixel[1]), Math.round(pixel[2]), pixel[3]], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

// 「375,186」形式の位置指定を数値に直す。
function parseOffset(offset) {
  if (offset === undefined || offset === null) return [0, 0];
  const parts = Array.isArray(offset) ? offset : String(offset).split(',');
  if (parts.length !== 2) throw new Error('--offset は「X,Y」の形で指定してください（例: 375,186）。');
  const values = parts.map((value) => Number(String(value).trim()));
  if (values.some((value) => !Number.isFinite(value))) throw new Error('--offset は数値で指定してください（例: 375,186）。');
  return values;
}


function drawDot(image, x, y, color) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  image.data.set([color[0], color[1], color[2], 255], (y * image.width + x) * 4);
}

// 2px の線（縮小しても見える太さ）。
function drawLine(image, x0, y0, x1, y1, color) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let step = 0; step <= steps; step += 1) {
    const ratio = steps === 0 ? 0 : step / steps;
    const x = Math.round(x0 + (x1 - x0) * ratio);
    const y = Math.round(y0 + (y1 - y0) * ratio);
    drawDot(image, x, y, color);
    drawDot(image, x + 1, y, color);
    drawDot(image, x, y + 1, color);
  }
}

function drawRect(image, rect, color) {
  drawLine(image, rect.left, rect.top, rect.right - 1, rect.top, color);
  drawLine(image, rect.left, rect.bottom - 1, rect.right - 1, rect.bottom - 1, color);
  drawLine(image, rect.left, rect.top, rect.left, rect.bottom - 1, color);
  drawLine(image, rect.right - 1, rect.top, rect.right - 1, rect.bottom - 1, color);
}

// 服の袖が終わる高さ（＝腕が服の外に出る高さ）を輪郭の幅から推定する。
// 上着の袖丈を決めるときの目安で、厳密な境界ではない。
export function estimateSleeveEndY(image, { threshold = 16, ratio = 0.7 } = {}) {
  const widths = [];
  let maxWidth = 0, maxY = 0;
  for (let y = 0; y < image.height; y += 1) {
    let min = image.width, max = -1;
    for (let x = 0; x < image.width; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] <= threshold) continue;
      if (x < min) min = x;
      if (x > max) max = x;
    }
    if (max < 0) continue;
    const width = max - min + 1;
    widths.push([y, width]);
    if (width > maxWidth) { maxWidth = width; maxY = y; }
  }
  // いちばん広い行（＝肩と袖）より下で、幅が細くなった最初の行。
  // 上から探すと襟（首まわり）で止まってしまうため、必ず最広行より下から探す。
  for (const [y, width] of widths) {
    if (y <= maxY) continue;
    if (width >= maxWidth * ratio) continue;
    return y;
  }
  return null;
}

/**
 * 上着を描くための下絵とガイドを書き出す。
 * @param {string} file 元のPSD（完成45層など）
 * @param {{ out?: string, layer?: string, background?: number[] }} [options]
 */
export function exportClothingReference(file, { out, layer = 'Topwear', background = [255, 255, 255] } = {}) {
  const source = path.resolve(file);
  const { psd } = readFlatPsd(source);
  const target = psd.children.find((entry) => entry.name === layer);
  if (!target) throw new Error(`${layer} レイヤーがありません。--layer で服の層を指定してください。`);
  const threshold = loadDefaults().quality.alphaThreshold;
  const folder = resolveOut(out, 'ref');
  fs.mkdirSync(folder, { recursive: true });

  const canvas = compositePsd(psd, { background: null });
  const underlay = compositePsd(psd, { background });
  const bounds = alphaBounds(target.imageData, threshold);
  const sleeveEndY = estimateSleeveEndY(target.imageData, { threshold });
  const guides = { width: underlay.width, height: underlay.height, data: new Uint8ClampedArray(underlay.data) };
  drawRect(guides, { left: 0, top: 0, right: guides.width, bottom: guides.height }, GUIDE_COLORS.canvas);
  drawRect(guides, BUST_WARP_RECT, GUIDE_COLORS.bust);
  if (bounds) {
    if (sleeveEndY !== null) {
      drawLine(guides, Math.max(0, bounds.left - 8), sleeveEndY, Math.min(guides.width - 1, bounds.right + 7), sleeveEndY, GUIDE_COLORS.sleeve);
    }
    const centerX = Math.round((bounds.left + bounds.right) / 2);
    for (let y = bounds.top; y < bounds.bottom; y += 8) {
      drawLine(guides, centerX, y, centerX, Math.min(bounds.bottom - 1, y + 4), GUIDE_COLORS.center);
    }
  }

  const files = {
    canvas: path.join(folder, 'ref-canvas.png'),
    underlay: path.join(folder, 'ref-underlay.png'),
    guides: path.join(folder, 'ref-guides.png'),
    layer: path.join(folder, `ref-${layer}.png`),
  };
  writePngRgba(files.canvas, canvas);
  writePngRgba(files.underlay, underlay);
  writePngRgba(files.guides, guides);
  writePngRgba(files.layer, target.imageData);

  const report = {
    ok: true,
    source: relativeProjectPath(source),
    sourceSha256: digest(fs.readFileSync(source)),
    folder: relativeProjectPath(folder),
    canvas: { width: psd.width, height: psd.height },
    layer,
    layerBounds: bounds,
    sleeveEndY,
    guides: {
      colors: GUIDE_COLORS,
      bustRect: BUST_WARP_RECT,
      note: 'オレンジ=胸の揺れの枠 / 青=袖の終わりの目安 / 灰=キャンバス外周と体の中心',
    },
    files: Object.fromEntries(Object.entries(files).map(([key, value]) => [key, relativeProjectPath(value)])),
  };
  writeJson(path.join(folder, 'ref.json'), report);
  return report;
}

/**
 * 仮の上着（本番の絵ではない）を作る。既存の服の画素を明るく染め、前を開ける。
 * 絵がまだ無いときに「配線と検証が通るか」を先に確かめるためのもの。
 * @param {{ imageData: object }} layer 元にする層（Topwear など）
 * @param {{ base?: object, gapWidth?: number, tint?: number[], threshold?: number }} [options]
 */
export function derivePlaceholderArt(layer, { base = BUST_WARP_RECT, gapWidth = 34, tint = [198, 194, 184], threshold = 16 } = {}) {
  const { width, height } = layer.imageData;
  const data = new Uint8ClampedArray(layer.imageData.data);
  const centerX = Math.round((base.left + base.right) / 2);
  const gapLeft = centerX - Math.round(gapWidth / 2);
  const gapRight = gapLeft + gapWidth;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      if (data[index + 3] <= threshold) continue;
      if (x >= gapLeft && x < gapRight) { data[index + 3] = 0; continue; }
      for (let channel = 0; channel < 3; channel += 1) {
        data[index + channel] = Math.min(255, tint[channel] + data[index + channel] * 0.22);
      }
    }
  }
  return { width, height, data };
}

/**
 * 上着の透過PNGを1層として足す。元の層は1バイトも変えない（読み戻しで検証）。
 * @param {string} file 元のPSD
 * @param {{ png?: string, name: string, after?: string, out?: string, placeholder?: boolean,
 *   scale?: number | string, offset?: string | number[] }} options
 *   scale / offset を渡すと、絵をキャンバスへ収めてから入れる（`placeArtwork`）。
 */
export function addClothingPart(file, { png, name, after = ADD_DEFAULT_AFTER, out, placeholder = false, scale, offset } = {}) {
  if (!placeholder && !png) throw new Error('--png で上着の透過PNGを指定してください。');
  if (typeof name !== 'string' || !LAYER_NAME_PATTERN.test(name)) {
    throw new Error('層の名前は英字で始まる英数字とアンダースコア（例: OverShirt）で指定してください。');
  }
  const source = path.resolve(file);
  const { bytes: original, psd } = readFlatPsd(source);
  if (psd.children.some((layer) => layer.name === name)) throw new Error(`${name} という層が既にあります。別の名前を指定してください。`);
  const afterIndex = psd.children.findIndex((layer) => layer.name === after);
  if (afterIndex < 0) throw new Error(`${after} レイヤーがありません。--after で入れる位置を指定してください。`);

  const threshold = loadDefaults().quality.alphaThreshold;
  const pngFile = png ? path.resolve(png) : null;
  if (!placeholder && !fs.existsSync(pngFile)) throw new Error(`PNGが見つかりません: ${pngFile}`);
  const drawn = placeholder ? derivePlaceholderArt(psd.children[afterIndex], { threshold }) : readPngRgba(pngFile);
  // --scale / --offset が無ければ、絵はそのまま（キャンバスと同じ大きさで描かれている前提）。
  const transformed = scale !== undefined || offset !== undefined;
  const factor = scale === undefined ? 1 : Number(scale);
  const [offsetX, offsetY] = parseOffset(offset);
  const art = transformed
    ? placeArtwork(drawn, { scale: factor, offsetX, offsetY, width: psd.width, height: psd.height })
    : drawn;
  const transform = transformed
    ? { scale: factor, offsetX, offsetY, sourceWidth: drawn.width, sourceHeight: drawn.height }
    : null;
  if (art.width !== psd.width || art.height !== psd.height) {
    throw new Error(`上着のPNGはキャンバスと同じ ${psd.width}×${psd.height} で保存してください（いまは ${art.width}×${art.height}）。大きさが違うときは --scale と --offset で合わせられます。`);
  }
  const bounds = alphaBounds(art, threshold);
  if (!bounds) throw new Error('上着のPNGが全透明です。背景を透過にしたまま、服の部分を描いてください。');
  const face = psd.children.find((layer) => layer.name === 'Face');
  let overlapsFacePixels = 0;
  if (face) {
    for (let y = bounds.top; y < bounds.bottom; y += 1) {
      for (let x = bounds.left; x < bounds.right; x += 1) {
        if (opacityAt(art, x, y) <= threshold) continue;
        if (opacityAt(face.imageData, x, y) > threshold) overlapsFacePixels += 1;
      }
    }
  }

  const folder = resolveOut(out, 'part');
  fs.mkdirSync(folder, { recursive: true });
  const artCopy = path.join(folder, `${name}.png`);
  // キャンバスへ収めた絵・仮の絵は書き出し、元のPNGそのままならバイト単位で複製する。
  if (placeholder || transformed) writePngRgba(artCopy, art);
  else fs.copyFileSync(pngFile, artCopy);

  const before = psd.children.map(layerState);
  psd.children.splice(afterIndex + 1, 0, { name, left: 0, top: 0, right: psd.width, bottom: psd.height,
    hidden: false, opacity: 1, blendMode: 'normal', imageData: art });
  const generated = writePsdBuffer(psd, { generateThumbnail: false, trimImageData: false, noBackground: true });
  const output = preserveComposite(original, generated);
  const psdFile = path.join(folder, `character-${name.toLowerCase()}.psd`);
  fs.writeFileSync(psdFile, output, { flag: 'wx' });

  const written = readPsd(output, READ_OPTIONS);
  const names = written.children.map((layer) => layer.name);
  const added = written.children.filter((layer) => layer.name === name);
  const checks = {
    layerCountExact: written.children.length === before.length + 1,
    originalLayersExact: JSON.stringify(before) === JSON.stringify(written.children.filter((layer) => layer.name !== name).map(layerState)),
    addedOnce: added.length === 1,
    addedAboveTarget: names.indexOf(name) === names.indexOf(after) + 1,
    addedPixelsExact: added.length === 1 && digest(added[0].imageData.data) === digest(art.data),
    iccExact: JSON.stringify(psdIccInfo(original)) === JSON.stringify(psdIccInfo(output)),
    cachedCompositeKept: digest(readPsd(original, READ_OPTIONS).imageData.data) === digest(written.imageData.data),
    inputUnchanged: digest(fs.readFileSync(source)) === digest(original),
  };
  const layerDir = path.join(folder, 'layers');
  fs.mkdirSync(layerDir, { recursive: true });
  let structuralQa;
  try {
    const qa = runQa({ psdFile, layerDir, reportFile: path.join(folder, 'qa-report.json') });
    structuralQa = { structuralPass: qa.structuralPass, checks: qa.checks };
  } catch (error) {
    structuralQa = { error: error instanceof Error ? error.message : String(error) };
  }
  const report = {
    ok: Object.values(checks).every(Boolean),
    name,
    after,
    placeholder,
    transform,
    source: relativeProjectPath(source),
    art: relativeProjectPath(artCopy),
    artSha256: digest(fs.readFileSync(artCopy)),
    canvas: { width: psd.width, height: psd.height },
    artBounds: bounds,
    overlapsFacePixels,
    layerCount: names.length,
    layerOrder: names,
    checks,
    structuralQa,
    notes: [
      'PSD の統合表示（サムネイル）は元のままです。Live2D とプレビューはレイヤーを重ねるので、足した服は表示されます。',
      '胸の揺れは Topwear から Neck の手前までをまとめて動かすので、この位置に入れた服も一緒に動きます。',
    ],
    psd: relativeProjectPath(psdFile),
  };
  writeJson(path.join(folder, 'report.json'), report);
  return { ...report, folder: relativeProjectPath(folder), reportFile: relativeProjectPath(path.join(folder, 'report.json')) };
}
