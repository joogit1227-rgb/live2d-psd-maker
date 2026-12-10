import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateCharacter } from '../../contract/validateCharacter.mjs';
import { encodePngRgba } from '../../../src/psd.mjs';

const source = new URL('../../fixtures/phase1/', import.meta.url);
const root = new URL('../../../.still2rig-psd/phase1-final/', import.meta.url);
const target = new URL('assets/audit/', root);
mkdirSync(new URL('assets/', target), { recursive: true });
const shared = JSON.parse(readFileSync(new URL('character.json', source), 'utf8'));
for (const asset of shared.assets) cpSync(new URL(asset.path, source), new URL(asset.path, target));
writeFileSync(new URL('shared.json', target), JSON.stringify(shared));

function asset(id, size, paint) {
  const data = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const color = paint(x, y);
      if (color) data.set(color, (y * size + x) * 4);
    }
  }
  const png = encodePngRgba({ width: size, height: size, data });
  const path = 'assets/' + id + '.png';
  writeFileSync(new URL(path, target), png);
  return { id, path, byteLength: png.length, sha256: createHash('sha256').update(png).digest('hex') };
}

const pattern = structuredClone(shared);
pattern.id = 'phase1-uv-pattern';
const uvColors = [[218, 45, 38, 255], [30, 155, 66, 255], [41, 82, 222, 255], [242, 172, 25, 255]];
pattern.assets.push(asset('uv-pattern', 8, (x, y) => uvColors[(x >= 4 ? 1 : 0) + (y >= 4 ? 2 : 0)]));
pattern.parts.find(part => part.id === 'limb').assetId = 'uv-pattern';
writeFileSync(new URL('pattern.json', target), JSON.stringify(pattern));
const opacity = structuredClone(shared);
opacity.id = 'phase1-opacity';
for (const part of opacity.parts) part.opacity = 0.5;
writeFileSync(new URL('opacity.json', target), JSON.stringify(opacity));

const stress = {
  schemaVersion: 1, id: 'phase1-representative-load',
  canvas: { width: 1024, height: 1024 }, requiredFeatures: ['parts', 'bones', 'meshes', 'expressions'],
  assets: [], parts: [], meshes: [], expressions: [],
  bones: [
    { id: 'stable', parentId: null, x: 0, y: 0, rotationDeg: 0 },
    { id: 'sway', parentId: 'stable', x: 512, y: 512, rotationDeg: 0 },
  ],
};
for (let i = 0; i < 30; i++) {
  const id = 'load-' + i;
  const meshed = i < 20;
  const movable = i % 2 === 1;
  const color = [50 + (i * 17) % 180, 55 + (i * 29) % 170, 70 + (i * 11) % 155, 185];
  stress.assets.push(asset(id, 1024, (x, y) => {
    const cx = meshed ? 512 : 75, cy = meshed ? 512 : 70;
    const rx = meshed ? 460 : 66, ry = meshed ? 400 : 58;
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 ? color : null;
  }));
  stress.parts.push({
    id, assetId: id, boneId: movable ? 'sway' : 'stable', drawOrder: i, visible: true, opacity: 0.84,
    x: 36 + (i % 6) * 162 - (movable ? 512 : 0),
    y: 42 + Math.floor(i / 6) * 184 - (movable ? 512 : 0),
    pivotX: 0, pivotY: 0,
  });
  if (meshed) {
    const vertices = [], triangles = [];
    for (let row = 0; row < 10; row++) {
      for (let col = 0; col < 10; col++) {
        const index = row * 10 + col;
        const u = col / 9, v = row / 9;
        vertices.push({ x: u * 178, y: v * 164, u, v,
          weights: [{ boneId: 'stable', value: 1 - u }, { boneId: 'sway', value: u }] });
        if (row < 9 && col < 9) triangles.push([index, index + 1, index + 10], [index + 1, index + 11, index + 10]);
      }
    }
    stress.meshes.push({ id: 'mesh-' + i, partId: id, vertices, triangles });
  }
}
stress.assets.push(asset('load-closed', 1024, (x, y) =>
  x > 12 && x < 135 && y > 65 && y < 75 ? [41, 67, 105, 210] : null));
stress.expressions.push({
  id: 'blink', partId: 'load-29', defaultVariantId: 'open',
  variants: [{ id: 'open', assetId: 'load-29' }, { id: 'closed', assetId: 'load-closed' }],
});
for (const document of [shared, pattern, opacity, stress]) {
  const errors = validateCharacter(document);
  if (errors.length) throw new Error(errors.join('\n'));
}
writeFileSync(new URL('load.json', target), JSON.stringify(stress));
console.log(fileURLToPath(target));
