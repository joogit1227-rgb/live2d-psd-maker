// PSDの画素をそのまま扱う。色変換や描き足しは行わない。
export function emptyImage(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

export function alphaBounds(image, threshold = 0) {
  let left = image.width, top = image.height, right = 0, bottom = 0;
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    if (image.data[(y * image.width + x) * 4 + 3] <= threshold) continue;
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  return right > left ? [left, top, right, bottom] : null;
}

export function alphaOver(base, top, left = 0, upper = 0, opacity = 1) {
  const output = { ...base, data: new Uint8ClampedArray(base.data) };
  for (let y = 0; y < top.height; y++) for (let x = 0; x < top.width; x++) {
    const bx = x + left, by = y + upper;
    if (bx < 0 || by < 0 || bx >= base.width || by >= base.height) continue;
    const p = (y * top.width + x) * 4, q = (by * base.width + bx) * 4;
    const a = top.data[p + 3] / 255 * opacity, b = output.data[q + 3] / 255;
    if (!a) continue;
    const alpha = a + b * (1 - a);
    for (let c = 0; c < 3; c++) output.data[q + c] = Math.round((top.data[p + c] * a + output.data[q + c] * b * (1 - a)) / alpha);
    output.data[q + 3] = Math.round(alpha * 255);
  }
  return output;
}

export function compositeLayers(psd) {
  let result = emptyImage(psd.width, psd.height);
  for (const layer of psd.children) {
    if (layer.hidden) continue;
    if ((layer.blendMode || 'normal') !== 'normal') throw new Error('この表情処理は通常の合成モードのみ対応しています。');
    result = alphaOver(result, layer.imageData, layer.left || 0, layer.top || 0, layer.opacity ?? 1);
  }
  return result;
}

export function cropImage(image, [left, top, right, bottom]) {
  const output = emptyImage(right - left, bottom - top);
  for (let y = 0; y < output.height; y++) for (let x = 0; x < output.width; x++) {
    const bx = left + x, by = top + y;
    if (bx >= 0 && by >= 0 && bx < image.width && by < image.height) {
      const p = (by * image.width + bx) * 4;
      output.data.set(image.data.subarray(p, p + 4), (y * output.width + x) * 4);
    }
  }
  return output;
}

export function imageDifference(before, after, allowed = null) {
  if (before.width !== after.width || before.height !== after.height) throw new Error('比較する画像の寸法が異なります。');
  let changedPixels = 0, outsideChangedPixels = 0, maxDifference = 0;
  for (let p = 0; p < before.data.length; p += 4) {
    let changed = false;
    for (let c = 0; c < 4; c++) {
      const d = Math.abs(before.data[p + c] - after.data[p + c]);
      maxDifference = Math.max(maxDifference, d); changed ||= d !== 0;
    }
    if (changed) { changedPixels++; if (allowed && !allowed[p / 4]) outsideChangedPixels++; }
  }
  return { exact: changedPixels === 0, changedPixels, outsideChangedPixels, maxDifference };
}

export function translateRgbaImage(image, dx, dy) {
  if (!Number.isInteger(dx) || !Number.isInteger(dy)) throw new Error('画像移動量は整数で指定してください。');
  const output = { ...image, data: new Uint8ClampedArray(image.data.length) };
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const tx = x + dx, ty = y + dy;
    if (tx < 0 || ty < 0 || tx >= image.width || ty >= image.height) continue;
    const source = (y * image.width + x) * 4, target = (ty * image.width + tx) * 4;
    output.data.set(image.data.subarray(source, source + 4), target);
  }
  return output;
}

// 口素材の不透明領域から外へ描き足さず、上端の輪郭だけを連続させる。
// 元素材は変更せず、PSD2Liveへ渡す派生PNGにだけ適用する。
export function reinforceMouthUpperOutline(image, threshold = 8) {
  const bounds = alphaBounds(image, threshold);
  if (!bounds) throw new Error('輪郭を補う口素材が空です。');
  const output = { ...image, data: new Uint8ClampedArray(image.data) };
  const boundary = [], lowerBoundary = [];
  for (let x = bounds[0]; x < bounds[2]; x++) {
    for (let y = bounds[1]; y < bounds[3]; y++) {
      const p = (y * image.width + x) * 4;
      if (image.data[p + 3] <= threshold) continue;
      boundary.push({ x, y, p, luminance: image.data[p] * 0.2126 + image.data[p + 1] * 0.7152 + image.data[p + 2] * 0.0722 });
      break;
    }
    for (let y = bounds[3] - 1; y >= bounds[1]; y--) {
      const p = (y * image.width + x) * 4;
      if (image.data[p + 3] <= threshold) continue;
      lowerBoundary.push({ x, y, p });
      break;
    }
  }
  if (boundary.length < 3) throw new Error('口の上端輪郭を特定できません。');
  const visible = [];
  for (let y = bounds[1]; y < bounds[3]; y++) for (let x = bounds[0]; x < bounds[2]; x++) {
    const p = (y * image.width + x) * 4;
    if (image.data[p + 3] < 128) continue;
    visible.push({ p, luminance: image.data[p] * 0.2126 + image.data[p + 1] * 0.7152 + image.data[p + 2] * 0.0722 });
  }
  const darkest = visible.sort((a, b) => a.luminance - b.luminance)
    .slice(0, Math.max(3, Math.ceil(visible.length * 0.1)));
  const color = [0, 1, 2].map((channel) => Math.round(darkest.reduce((sum, point) => sum + image.data[point.p + channel], 0) / darkest.length));
  let changedPixels = 0, alphaRaisedPixels = 0;
  // 小さい口素材では上下2pxずつの補強が重なって太くなるため、境界1pxだけを補う。
  const depth = 1;
  const paint = (point, direction) => {
    for (let offset = 0; offset < depth; offset++) {
      const p = point.p + direction * offset * image.width * 4;
      if (p >= output.data.length || output.data[p + 3] <= threshold) continue;
      const oldAlpha = output.data[p + 3];
      const targetAlpha = offset === 0 ? 255 : 220;
      if (color.some((value, channel) => output.data[p + channel] !== value) || oldAlpha < targetAlpha) changedPixels++;
      for (let channel = 0; channel < 3; channel++) output.data[p + channel] = color[channel];
      output.data[p + 3] = Math.max(oldAlpha, targetAlpha);
      if (oldAlpha < targetAlpha) alphaRaisedPixels++;
    }
  };
  for (const point of boundary) paint(point, 1);
  // 下端も既存の不透明領域内だけをなぞり、拡大時に途切れて見える低アルファ画素を補う。
  for (const point of lowerBoundary) paint(point, -1);
  return { image: output, report: { bounds, color, changedPixels, alphaRaisedPixels,
    transparentPixelsAdded: 0, columns: boundary.length, lowerColumns: lowerBoundary.length, depth } };
}

function layerPixel(layer, x, y) {
  const lx = x - (layer.left || 0), ly = y - (layer.top || 0), image = layer.imageData;
  return lx >= 0 && ly >= 0 && lx < image.width && ly < image.height ? (ly * image.width + lx) * 4 : -1;
}

function compositePixel(psd, x, y) {
  const rgba = [0, 0, 0, 0];
  for (const layer of psd.children) {
    if (layer.hidden) continue;
    const p = layerPixel(layer, x, y);
    if (p < 0) continue;
    const d = layer.imageData.data, a = d[p + 3] / 255 * (layer.opacity ?? 1), b = rgba[3] / 255;
    if (!a) continue;
    const alpha = a + b * (1 - a);
    for (let c = 0; c < 3; c++) rgba[c] = Math.round((d[p + c] * a + rgba[c] * b * (1 - a)) / alpha);
    rgba[3] = Math.round(alpha * 255);
  }
  return rgba;
}

// 重複レイヤーをまとめると、8bitの合成丸めが重なる順序が変わる。
// 許容値を超えた画素だけ、派生した半透明の目のRGBを最小限補正する。
export function reconcileEyeRounding(psd, reference, names, tolerance = 1) {
  const actual = compositeLayers(psd);
  let correctedPixels = 0, maxRgbAdjustment = 0;
  for (let p = 0; p < actual.data.length; p += 4) {
    if (![0, 1, 2].some((c) => Math.abs(actual.data[p + c] - reference.data[p + c]) > tolerance)) continue;
    const x = p / 4 % psd.width, y = Math.floor(p / 4 / psd.width);
    let candidate, bestWeight = 0, remaining = 1;
    for (const layer of [...psd.children].reverse()) {
      if (layer.hidden) continue;
      const q = layerPixel(layer, x, y);
      if (q < 0) continue;
      const a = layer.imageData.data[q + 3] / 255 * (layer.opacity ?? 1), weight = a * remaining;
      if (names.has(layer.name) && a > 0 && a < 1 && weight > bestWeight) { candidate = { layer, q }; bestWeight = weight; }
      remaining *= 1 - a;
    }
    if (!candidate) throw new Error('丸め補正を派生した目の半透明画素に限定できません。');
    const { layer, q } = candidate;
    for (let c = 0; c < 3; c++) {
      if (Math.abs(compositePixel(psd, x, y)[c] - reference.data[p + c]) <= tolerance) continue;
      const old = layer.imageData.data[q + c];
      let found = false;
      for (let step = 1; step <= 255 && !found; step++) for (const next of [old - step, old + step]) {
        if (next < 0 || next > 255) continue;
        layer.imageData.data[q + c] = next;
        if (Math.abs(compositePixel(psd, x, y)[c] - reference.data[p + c]) <= tolerance) {
          maxRgbAdjustment = Math.max(maxRgbAdjustment, Math.abs(old - next)); found = true; break;
        }
      }
      if (!found) throw new Error('目の合成丸めを許容値以内に補正できません。');
    }
    correctedPixels++;
  }
  return { correctedPixels, maxRgbAdjustment, tolerance };
}
