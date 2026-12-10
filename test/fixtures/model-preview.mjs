import fs from 'node:fs';
import path from 'node:path';

import { initializeCanvas, writePsdBuffer } from 'ag-psd';

// 「モデルの見た目」ページのテスト用 PSD。絵は使わず、位置と不透明度と
// 表示・非表示だけが分かる色の四角を置く。
// レイヤー名は重なり順（後ろ→前）で、この並びを期待値として使う。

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

function blank(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function paint(image, { left = 0, top = 0, width = image.width, height = image.height, color }) {
  const [r, g, b, a = 255] = color;
  for (let y = top; y < top + height; y += 1) {
    for (let x = left; x < left + width; x += 1) {
      const at = (y * image.width + x) * 4;
      image.data[at] = r;
      image.data[at + 1] = g;
      image.data[at + 2] = b;
      image.data[at + 3] = a;
    }
  }
  return image;
}

export const MODEL_PREVIEW_LAYER_NAMES = ['Back', 'Padded', 'Hidden', 'Eye', 'Mouth', 'Front'];

export function modelPreviewFixture(root, { id = 'fixture', width = 64, height = 64 } = {}) {
  ensureCanvas();
  const psd = {
    width,
    height,
    children: [
      // キャンバス全体を覆う一番奥のレイヤー。
      { name: 'Back', left: 0, top: 0, imageData: paint(blank(width, height), { color: [40, 80, 160, 255] }) },
      // 透明な余白を持つレイヤー（20x20 のうち (5,5) の 4x4 だけ不透明）。
      {
        name: 'Padded',
        left: 10,
        top: 12,
        imageData: paint(blank(20, 20), { left: 5, top: 5, width: 4, height: 4, color: [220, 60, 60, 255] }),
      },
      // 非表示レイヤー。重ねない。
      { name: 'Hidden', left: 2, top: 2, hidden: true, imageData: paint(blank(8, 8), { color: [10, 200, 10, 255] }) },
      // グループ。中身だけを平坦化して重ねる。
      {
        name: 'Face',
        children: [
          { name: 'Eye', left: 20, top: 30, imageData: paint(blank(10, 6), { color: [250, 250, 250, 255] }) },
          { name: 'Mouth', left: 22, top: 40, imageData: paint(blank(6, 4), { color: [120, 30, 30, 255] }) },
        ],
      },
      // 半透明レイヤー。
      { name: 'Front', left: 40, top: 40, opacity: 0.5, imageData: paint(blank(8, 8), { color: [250, 220, 40, 255] }) },
    ],
  };
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, `${id}.psd`);
  fs.writeFileSync(file, writePsdBuffer(psd, { generateThumbnail: false }));
  return file;
}
