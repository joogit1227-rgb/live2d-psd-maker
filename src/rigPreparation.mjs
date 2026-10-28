import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readPsd } from 'ag-psd';
import { readPngRgba, writePngRgba } from './psd.mjs';
import { psdIccInfo } from './psdRoundtrip.mjs';
import { STATE_ROOT, sha256File, writeJson } from './utils.mjs';

const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
export const RIG_PREPARATIONS_ROOT = path.join(STATE_ROOT, 'rig-preparations');

function classification(name) {
  const side = /(?:_|)(L|R)$/.exec(name)?.[1];
  const base = name.replace(/_?[LR]$/, '');
  const role = ({ FrontHair: 'front_hair', BackHair: 'back_hair', Face: 'face', Nose: 'nose',
    Ear: 'ears', EyeWhite: 'eyewhite', Eye: 'irides', Eyelash: 'eyelash', Eyebrow: 'eyebrow',
    Eye_Sleep: 'eye_close', Eye_Smile: 'eye_close', Mouth: 'mouth_close', Mouth_Normal: 'mouth_close',
    Mouth_Open: 'mouth_open', Mouth_Smile: 'mouth_close', Mouth_Angry: 'mouth_close',
    Mouth_Punsuka: 'mouth_close', Neck: 'neck', Topwear: 'topwear',
    Shoulder: 'handwear', UpperArm: 'handwear', Elbow: 'handwear', Forearm: 'handwear', Hand: 'handwear',
    Thigh: 'legwear', Knee: 'legwear', LowerLeg: 'legwear', Foot: 'footwear' })[base] || null;
  return { role, side: side === 'L' ? 'left' : side === 'R' ? 'right' : 'none',
    requiresReview: !role || /^(Eye|Ear|Mouth)/.test(base),
    initialScope: /^(FrontHair|BackHair|Face|Nose|Eye|Ear|Mouth)/.test(base) ? 'face' : 'deferred' };
}

// 元PSDはバイト列のままコピーする。非表示差分も含めて全レイヤーを退避し、
// 分類の提案は別JSONへ書く。提案を元PSDやリグへ自動採用しない。
export function prepareRigInput(source, { expectedSourceSha256, root = RIG_PREPARATIONS_ROOT } = {}) {
  if (!source) throw new Error('準備するPSDファイルを指定してください。');
  const bytes = fs.readFileSync(path.resolve(source)), hash = digest(bytes);
  if (expectedSourceSha256 && expectedSourceSha256 !== hash) throw new Error('入力PSDのハッシュが指定値と一致しません。');
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== '8BPS'
    || bytes.readUInt16BE(4) !== 1 || bytes.readUInt16BE(22) !== 8 || bytes.readUInt16BE(24) !== 3) {
    throw new Error('この準備処理は8bit RGBのPSDに対応しています。');
  }
  const psd = readPsd(bytes, { useImageData: true, useRawThumbnail: true });
  if (!psd.children?.length || psd.children.some((layer) => layer.children || !layer.imageData)) {
    throw new Error('現在は平坦な画素レイヤーのPSDが対象です。');
  }
  const icc = psdIccInfo(bytes);
  const id = `rig-prep-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const folder = path.join(root, id), directory = path.join(folder, 'processed/rig');
  fs.mkdirSync(path.join(directory, 'source-layers'), { recursive: true });
  const manifest = { schemaVersion: 1, id, kind: 'psd2live-preparation',
    createdAt: new Date().toISOString(), status: 'preparing', ok: false,
    input: { file: 'input/original.psd', sha256: hash }, adopted: false, rigGenerated: false,
    cubism53Verified: false, colorConversion: false, icc };
  try {
    fs.mkdirSync(path.join(folder, 'input'));
    fs.writeFileSync(path.join(folder, manifest.input.file), bytes, { flag: 'wx' });
    const layers = psd.children.map((layer, index) => {
      const file = `source-layers/${String(index).padStart(3, '0')}.png`;
      writePngRgba(path.join(directory, file), layer.imageData);
      const rgbaSha256 = digest(layer.imageData.data), decoded = readPngRgba(path.join(directory, file));
      if (digest(decoded.data) !== rgbaSha256 || decoded.width !== layer.imageData.width
        || decoded.height !== layer.imageData.height) throw new Error('退避したPNGのRGBA検証に失敗しました。');
      return { index, name: layer.name || '', file,
        rect: [layer.left, layer.top, layer.right, layer.bottom],
        size: [decoded.width, decoded.height], visible: !layer.hidden,
        opacity: layer.opacity ?? 1, blendMode: layer.blendMode || 'normal', rgbaSha256,
        suggestion: classification(layer.name || '') };
    });
    const duplicates = [];
    for (let index = 0; index < layers.length; index++) {
      for (let other = index + 1; other < layers.length; other++) {
        const a = layers[index], b = layers[other];
        if (a.rgbaSha256 === b.rgbaSha256 && JSON.stringify(a.rect) === JSON.stringify(b.rect)
          && JSON.stringify(a.size) === JSON.stringify(b.size)) duplicates.push([index, other]);
      }
    }
    writeJson(path.join(directory, 'plan.json'), { schemaVersion: 1, applyAutomatically: false,
      engine: { name: 'PSD2Live', auditedRevision: '5695935520783565566485c2b0d6e04618cb43e0' },
      settings: { runtimeTarget: 'Cubism53', textureUpscale: { scale: 1 },
        mouthOutlineEnabled: false, seeThroughBrows: false, seeThroughEyes: false },
      scope: 'face-first', layers, duplicateRgbaPairs: duplicates,
      reviewRequired: ['左右重複レイヤーの扱い', '目3種類・口4種類と瞬き・口開閉の両立',
        '非表示差分の出力設定', 'Cubism 5.3で開く・別名保存・再読込'],
      exclusions: ['Smile_Jawの自動連動', '大きな肘の屈曲', '全身への自動展開'] });
    manifest.canvas = [psd.width, psd.height];
    manifest.layerCount = layers.length;
    manifest.hiddenLayerCount = layers.filter((layer) => !layer.visible).length;
    manifest.duplicateRgbaPairCount = duplicates.length;
    manifest.plan = 'processed/rig/plan.json';
    manifest.checks = { sourceUnchanged: sha256File(path.resolve(source)) === hash,
      copyByteExact: sha256File(path.join(folder, manifest.input.file)) === hash,
      allLayerPngRgbaExact: true };
    manifest.ok = Object.values(manifest.checks).every(Boolean);
    if (!manifest.ok) throw new Error('元PSDまたは退避コピーの一致検証に失敗しました。');
    manifest.status = 'prepared-needs-review';
  } catch (error) {
    manifest.status = 'failed';
    manifest.ok = false;
    // エラー本文を保存せず、私有パスが別のログへ流れることを防ぐ。
    manifest.error = '準備または一致検証に失敗しました。元PSDは上書きしていません。';
    throw error;
  } finally {
    writeJson(path.join(folder, 'manifest.json'), manifest);
  }
  return { ...manifest, folder, report: path.join(folder, 'manifest.json'), plan: path.join(directory, 'plan.json') };
}
