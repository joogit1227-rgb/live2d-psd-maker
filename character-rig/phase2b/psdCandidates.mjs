import { createHash } from 'node:crypto';
import { readPsd } from 'ag-psd';
import { encodePngRgba } from '../../src/psd.mjs';

const maxPixels = 4096 * 4096;
export const maxPsdBytes = 32 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');

export function psdCandidates(bytes) {
  if (bytes.length < 26 || bytes.length > maxPsdBytes ||
      bytes.toString('ascii', 0, 4) !== '8BPS' || bytes.readUInt16BE(4) !== 1) throw new Error('対応するPSDを選んでください。');
  const height = bytes.readUInt32BE(14), width = bytes.readUInt32BE(18);
  if (!width || !height || width * height > maxPixels || bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3) {
    throw new Error('RGB・8ビットのPSDを使ってください。');
  }
  const options = { useImageData: true, skipCompositeImageData: true, skipThumbnail: true };
  const inspect = readPsd(bytes, { ...options, skipLayerImageData: true });
  let pixels = 0;
  function checkLayers(layers) {
    for (const layer of layers) {
      if (layer.children) checkLayers(layer.children);
      else pixels += Math.max(0, (layer.right ?? 0) - (layer.left ?? 0)) *
        Math.max(0, (layer.bottom ?? 0) - (layer.top ?? 0));
    }
  }
  checkLayers(inspect.children ?? []);
  if (pixels > maxPixels * 3) throw new Error('レイヤーの合計画素数が上限を超えました。');
  const psd = readPsd(bytes, options);
  const inputSha256 = digest(bytes), candidates = [], warnings = [];
  let totalBytes = 0;
  function visit(layers, parentVisible = true) {
    for (const layer of layers) {
      const name = layer.name?.trim().slice(0, 120) || 'PSDレイヤー';
      const visible = parentVisible && !layer.hidden;
      const supported = !layer.effects && !layer.mask && !layer.vectorMask && !layer.clipping &&
        !layer.adjustment && !layer.text && !layer.placedLayer;
      const blend = layer.blendMode ?? 'normal';
      if (layer.children && supported && ['normal', 'pass through'].includes(blend) && (layer.opacity ?? 1) === 1) {
        visit(layer.children, visible);
      } else if (!layer.children && layer.imageData && supported && blend === 'normal') {
        const png = encodePngRgba(layer.imageData);
        totalBytes += png.length;
        if (totalBytes > maxPsdBytes || candidates.length >= 150) throw new Error('取り込めるレイヤーの容量または枚数を超えました。');
        candidates.push({ name, data: png.toString('base64'), left: layer.left ?? 0, top: layer.top ?? 0,
          width: layer.imageData.width, height: layer.imageData.height, opacity: layer.opacity ?? 1, visible,
          source: { kind: 'psd', sha256: digest(png), inputSha256 } });
      } else {
        warnings.push(name + 'は効果や形式の違いがあるため候補に含めませんでした。');
      }
    }
  }
  visit(psd.children ?? []);
  if (!candidates.length) throw new Error('読み込める画像レイヤーがありません。');
  return { width, height, candidates, warnings };
}
