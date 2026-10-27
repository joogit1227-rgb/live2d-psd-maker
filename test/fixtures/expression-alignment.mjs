import fs from 'node:fs';
import path from 'node:path';
import { writePsdBuffer } from 'ag-psd';
import '../../src/psd.mjs';

function pixels(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(color, i);
  data.set([230, 77, 19, 1], 0);
  if (width * height > 1) data.set([17, 99, 205, 0], 4);
  return { width, height, data };
}

export function alignmentFixture(source, { bodyLayers = 3, opaqueComposite = false } = {}) {
  fs.mkdirSync(source, { recursive: true });
  const body = [
    { name: 'Face', left: 18, top: 8, imageData: pixels(28, 40, [240, 195, 160, 255]) },
    { name: 'Mouth', left: 28, top: 31, imageData: pixels(8, 4, [170, 40, 60, 255]) },
    { name: 'FrontHair', left: 28, top: 30, imageData: pixels(2, 8, [50, 80, 120, 255]) },
  ];
  for (let index = 0; index < bodyLayers - 3; index++) {
    body.unshift({ name: `Original_${index}`, left: 10, top: 10,
      imageData: pixels(2, 2, [20 + index, 90, 120, 100 + index]) });
  }
  fs.writeFileSync(path.join(source, 'body.psd'), writePsdBuffer({ width: 64, height: 64,
    imageData: pixels(64, 64, opaqueComposite ? [240, 195, 160, 255] : [0, 0, 0, 0]), children: body }, { generateThumbnail: false }));
  const roles = { 'mouse_open_2.psd': [101, 207], 'mouse-smile.psd': [301, 97],
    'ぷんすか口.psd': [13, 511], 'スマイルあごパーツ.psd': [501, 709] };
  for (const [name, [left, top]] of Object.entries(roles)) {
    fs.writeFileSync(path.join(source, name), writePsdBuffer({ width: 1000, height: 1200,
      children: [{ name: 'piece', left, top, imageData: pixels(8, 4, [180, 60, 80, 255]) }] },
    { generateThumbnail: false }));
  }
}
