import { maskBounds, maskedAlpha, renderMask } from './mask.mjs';

export function maskCanvas(image, values, size, { region, color, coverageOnly } = {}) {
  const rect = region ?? maskBounds(values, size) ??
    { x: 0, y: 0, width: 1, height: 1 };
  const canvas = new OffscreenCanvas(rect.width, rect.height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  paintMask(context, image, values, size, rect, rect, color, coverageOnly);
  return { canvas, rect };
}

export function paintMask(context, image, values, size, region, origin, color, coverageOnly) {
  const { x, y, width, height } = region;
  const left = x - origin.x, top = y - origin.y;
  context.clearRect(left, top, width, height);
  if (!coverageOnly) context.drawImage(image, x, y, width, height, left, top, width, height);
  const pixels = context.getImageData(left, top, width, height);
  for (let row = 0; row < height; row++) {
    let from = (y + row) * size.width + x;
    for (let col = 0; col < width; col++) {
      const index = (row * width + col) * 4;
      const coverage = values[from++];
      pixels.data[index + 3] = coverageOnly ? coverage : maskedAlpha(pixels.data[index + 3], coverage);
      if (color) pixels.data.set(color, index);
    }
  }
  context.putImageData(pixels, left, top);
}

// PNG output is trimmed against the actual alpha, including source transparency.
export async function exportMasked(image, mask, tiles, size, fullSize = false) {
  const values = renderMask(mask, tiles, size);
  const region = fullSize ? { x: 0, y: 0, width: size.width, height: size.height } : undefined;
  const { canvas, rect } = maskCanvas(image, values, size, { region });
  if (fullSize) return { rect, blob: await canvas.convertToBlob({ type: 'image/png' }) };
  const context = canvas.getContext('2d');
  const rgba = context.getImageData(0, 0, rect.width, rect.height).data;
  const alpha = new Uint8Array(rect.width * rect.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
  const used = maskBounds(alpha, rect);
  if (!used) {
    const empty = new OffscreenCanvas(1, 1);
    return { rect: { x: 0, y: 0, width: 1, height: 1 }, blob: await empty.convertToBlob({ type: 'image/png' }) };
  }
  const cropped = new OffscreenCanvas(used.width, used.height);
  cropped.getContext('2d').drawImage(canvas, used.x, used.y, used.width, used.height, 0, 0, used.width, used.height);
  const blob = await cropped.convertToBlob({ type: 'image/png' });
  return { blob, rect: { ...used, x: rect.x + used.x, y: rect.y + used.y } };
}
