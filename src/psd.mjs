import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { initializeCanvas, readPsd, writePsdBuffer } from 'ag-psd';
import { loadLayerContract, relativeProjectPath, sha256File, writeJson } from './utils.mjs';

function imageData(width, height) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

// ag-psd は PSD 書き出し時に Canvas 実装を要求するが、Node には存在しない。
// そこで最小のダミー実装を注入し、ag-psd は PSD コンテナの読み書きだけに使い、
// 画像のデコード/エンコードは自作実装（readPngRgba / writePngRgba）で行う。
initializeCanvas(
  (width, height) => ({ width, height, getContext: () => ({ createImageData: imageData }) }),
  imageData,
);

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function readPngRgba(file) {
  // 依存を増やさないための最小 PNG デコーダ（8bit グレー/RGB/RGBA、フィルタ対応）。
  // ag-psd が要求する { width, height, data } 形式で返す。
  const buffer = fs.readFileSync(file);
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error(`Not a PNG: ${path.basename(file)}`);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error(`Unsupported PNG encoding: ${path.basename(file)}`);
      }
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  const channels = new Map([[0, 1], [2, 3], [4, 2], [6, 4]]).get(colorType);
  if (!channels) throw new Error(`Unsupported PNG color type ${colorType}: ${path.basename(file)}`);
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const raw = Buffer.alloc(height * stride);
  let inputOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inputOffset++];
    const row = raw.subarray(y * stride, (y + 1) * stride);
    const previous = y ? raw.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const value = inflated[inputOffset++];
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous ? previous[x] : 0;
      const upLeft = previous && x >= channels ? previous[x - channels] : 0;
      if (filter === 0) row[x] = value;
      else if (filter === 1) row[x] = (value + left) & 255;
      else if (filter === 2) row[x] = (value + up) & 255;
      else if (filter === 3) row[x] = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) row[x] = (value + paeth(left, up, upLeft)) & 255;
      else throw new Error(`Unsupported PNG filter ${filter}: ${path.basename(file)}`);
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let source = 0, target = 0; source < raw.length; source += channels, target += 4) {
    if (colorType === 0) {
      rgba[target] = raw[source]; rgba[target + 1] = raw[source]; rgba[target + 2] = raw[source]; rgba[target + 3] = 255;
    } else if (colorType === 2) {
      rgba[target] = raw[source]; rgba[target + 1] = raw[source + 1]; rgba[target + 2] = raw[source + 2]; rgba[target + 3] = 255;
    } else if (colorType === 4) {
      rgba[target] = raw[source]; rgba[target + 1] = raw[source]; rgba[target + 2] = raw[source]; rgba[target + 3] = raw[source + 1];
    } else {
      rgba[target] = raw[source]; rgba[target + 1] = raw[source + 1]; rgba[target + 2] = raw[source + 2]; rgba[target + 3] = raw[source + 3];
    }
  }
  return { width, height, data: rgba };
}

function hasVisiblePixels(data) {
  for (let index = 3; index < data.length; index += 4) if (data[index] > 16) return true;
  return false;
}

function composite(layers, width, height) {
  const result = imageData(width, height);
  for (const layer of layers) {
    const source = layer.imageData.data;
    const target = result.data;
    for (let index = 0; index < source.length; index += 4) {
      const sourceAlpha = source[index + 3] / 255;
      if (sourceAlpha === 0) continue;
      const targetAlpha = target[index + 3] / 255;
      const outAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha);
      for (let channel = 0; channel < 3; channel += 1) {
        const value = (source[index + channel] * sourceAlpha + target[index + channel] * targetAlpha * (1 - sourceAlpha)) / outAlpha;
        target[index + channel] = Math.round(value);
      }
      target[index + 3] = Math.round(outAlpha * 255);
    }
  }
  return result;
}

/**
 * Expand a base layer contract with pose-split candidates.
 *
 * Arms (ArmL/ArmR): if every subdivided layer of that CHARACTER side
 * (UpperArm/Hand/Forearm) is `accepted` in the rig manifest, the coarse
 * Arm entry is replaced by the three subdivided layers. Otherwise the coarse
 * entry is kept (no duplicated arms on the same side).
 *
 * Legs: current Live2D contract has no coarse legwear/footwear layer, so
 * accepted Thigh/LowerLeg (plus Foot when accepted) are appended right after
 * Bottomwear. When legs are not accepted nothing is added and the PSD simply
 * has no leg subdivision (coarse leg layer is not present today).
 *
 * The manifest uses CHARACTER-side naming, so `UpperArm_L` is the character's
 * left upper arm (image right for a front-facing character). Sources fall
 * back to the original coarse layer when a candidate PNG is absent.
 */
export function expandPoseContract(baseContract, rigManifest) {
  const byTarget = new Map();
  for (const c of rigManifest?.candidates || []) byTarget.set(c.target, c);
  const sideAccepted = (side, parts) =>
    parts.every((part) => byTarget.get(`${part}_${side}`)?.quality === 'accepted');
  const layers = [];
  for (const entry of baseContract.layers) {
    if (entry.target === 'ArmL' || entry.target === 'ArmR') {
      const side = entry.target === 'ArmL' ? 'L' : 'R';
      if (sideAccepted(side, ARM_CORE)) {
        const parts = [...ARM_CORE];
        // Elbow 帯が accepted なら UpperArm と Forearm の間へ挿入。
        if (byTarget.get(`Elbow_${side}`)?.quality === 'accepted') {
          parts.splice(parts.indexOf('Forearm'), 0, 'Elbow');
        }
        // Shoulder も accepted なら先頭へ（無ければ粗い側で省略）。
        if (byTarget.get(`Shoulder_${side}`)?.quality === 'accepted') {
          parts.unshift('Shoulder');
        }
        for (const part of parts) {
          layers.push({
            target: `${part}_${side}`,
            sources: [`${part}_${side}.png`, ...(entry.sources || [])],
            required: entry.required,
          });
        }
        continue;
      }
      layers.push({ ...entry });
      continue;
    }
    if (entry.target === 'LegL' || entry.target === 'LegR') {
      // 脚も Arm と同じ思想。Thigh + LowerLeg が accepted なら細分化へ置換し
      // （Knee 帯は accepted のときだけ Thigh と LowerLeg の間へ、Foot は
      // accepted のときだけ追加）、そうでなければ粗い LegL/LegR を残す。
      const side = entry.target === 'LegL' ? 'L' : 'R';
      if (sideAccepted(side, LEG_CORE)) {
        const parts = [...LEG_CORE];
        if (byTarget.get(`Knee_${side}`)?.quality === 'accepted') {
          parts.splice(parts.indexOf('LowerLeg'), 0, 'Knee');
        }
        for (const part of parts) {
          layers.push({
            target: `${part}_${side}`,
            sources: [`${part}_${side}.png`, 'legwear.png'],
            required: entry.required,
          });
        }
        if (byTarget.get(`Foot_${side}`)?.quality === 'accepted') {
          layers.push({
            target: `Foot_${side}`,
            sources: [`Foot_${side}.png`, 'footwear.png'],
            required: false,
          });
        }
        continue;
      }
      layers.push({ ...entry });
      continue;
    }
    layers.push({ ...entry });
  }
  return { ...baseContract, layers };
}

// 腕・脚の細分化パーツ構成（Shoulder/Elbow/Knee は accepted のときだけ挿入）。
const ARM_CORE = ['UpperArm', 'Forearm', 'Hand'];
const ARM_PARTS = ['Shoulder', 'UpperArm', 'Elbow', 'Forearm', 'Hand'];
const LEG_CORE = ['Thigh', 'LowerLeg'];
const LEG_PARTS = ['Thigh', 'Knee', 'LowerLeg', 'Foot'];

/**
 * Apply user overrides to a copy of the rig manifest quality.
 *
 * overrides: { ArmL?: 'coarse'|'subdivided', ArmR?: 'coarse'|'subdivided' }
 *   - 'coarse'   -> force that side's arm candidates to non-accepted so the
 *                   coarse ArmL/ArmR entry is kept by expandPoseContract.
 *   - 'subdivided' -> only honoured when all three candidates are accepted;
 *                   otherwise the override is ignored (side stays automatic).
 *
 * Returns { manifest, refused } where `refused` lists overrides that could not
 * be applied (e.g. subdivided requested while candidates are missing).
 */
export function applyPoseOverrides(rigManifest, overrides = {}) {
  const candidates = (rigManifest.candidates || []).map((c) => ({ ...c }));
  const byTarget = new Map(candidates.map((c) => [c.target, c]));
  const refused = [];
  // Arm overrides: subdivided は UpperArm/Forearm/Hand の3つ accepted が必要
  // （Shoulder/Elbow は任意。coarse 指定時は Shoulder/Elbow 含む全部を落とす）。
  for (const side of ['L', 'R']) {
    const arm = overrides[`Arm${side}`];
    if (!arm) continue;
    if (arm === 'coarse') {
      for (const part of ARM_PARTS) {
        const c = byTarget.get(`${part}_${side}`);
        if (c && c.quality === 'accepted') c.quality = 'ambiguous';
      }
    } else if (arm === 'subdivided') {
      const allAccepted = ARM_CORE.every(
        (part) => byTarget.get(`${part}_${side}`)?.quality === 'accepted',
      );
      if (!allAccepted) refused.push(`Arm${side}`);
    }
  }
  // Leg overrides: subdivided は Thigh+LowerLeg の2つ accepted で可（Knee/Foot は任意）。
  for (const side of ['L', 'R']) {
    const leg = overrides[`Leg${side}`];
    if (!leg) continue;
    if (leg === 'coarse') {
      for (const part of LEG_PARTS) {
        const c = byTarget.get(`${part}_${side}`);
        if (c && c.quality === 'accepted') c.quality = 'ambiguous';
      }
    } else if (leg === 'subdivided') {
      const coreAccepted = LEG_CORE.every(
        (part) => byTarget.get(`${part}_${side}`)?.quality === 'accepted',
      );
      if (!coreAccepted) refused.push(`Leg${side}`);
    }
  }
  return { manifest: { ...rigManifest, candidates }, refused };
}

/**
 * Resolve a base layer contract to its final PSD layer set.
 *
 * Priority: user override -> automatic quality (rig manifest) -> coarse fallback.
 * Shared by the CLI finalize pipeline and the WebUI rebuild path so the two
 * never drift.
 */
export function resolvePoseContract(baseContract, rigManifest, overrides = {}) {
  const { manifest } = applyPoseOverrides(rigManifest, overrides);
  return expandPoseContract(baseContract, manifest);
}

/** Source file names for a contract entry (its `sources` array or single `source`). */
export function sourceNamesOf(entry) {
  if (Array.isArray(entry.sources)) return entry.sources;
  return entry.source ? [entry.source] : [];
}

/**
 * First source file name that actually exists under layerDir. Shared by
 * buildPsd (PSD assembly) and resolveLimbEffective (WebUI preview) so the
 * "which source is really used" answer never drifts between the two.
 */
export function firstExistingSource(entry, layerDir) {
  for (const name of sourceNamesOf(entry)) {
    if (fs.existsSync(path.join(layerDir, name))) return name;
  }
  return null;
}

/** 1 limb 種（Arm or Leg）の effective を、解決済み contract から求める共通処理。 */
function limbEffective(limbRoot, partRoot, fallbackSource, resolvedContract, layerDir) {
  const layers = resolvedContract.layers || [];
  const effective = {};
  for (const side of ['L', 'R']) {
    const limb = `${limbRoot}${side}`;
    const coarseEntry = layers.find((entry) => entry.target === limb);
    if (coarseEntry) {
      effective[limb] = { state: 'coarse', source: firstExistingSource(coarseEntry, layerDir) };
    } else if (layers.some((entry) => entry.target === `${partRoot}_${side}`)) {
      effective[limb] = { state: 'subdivided', source: null };
    } else {
      effective[limb] = { state: 'coarse', source: firstExistingSource({ sources: [fallbackSource] }, layerDir) };
    }
  }
  return effective;
}

/**
 * Effective limb state derived from a RESOLVED contract (output of
 * resolvePoseContract). Used by the WebUI to highlight the active candidate
 * set without re-implementing the coarse/subdivided decision in the frontend.
 *
 * Returns { ArmL, ArmR, LegL, LegR } where each is
 *   { state: 'coarse'|'subdivided', source } (source = actual PNG used when
 *   coarse, e.g. handwear-l.png / legwear.png / "whole original leg").
 */
export function resolveLimbEffective(resolvedContract, layerDir) {
  return {
    ...limbEffective('Arm', 'UpperArm', 'handwear.png', resolvedContract, layerDir),
    ...limbEffective('Leg', 'Thigh', 'legwear.png', resolvedContract, layerDir),
  };
}

// 旧名の互換エイリアス（Arm のみ。将来削除予定）。
export function resolveArmEffective(resolvedContract, layerDir) {
  const { ArmL, ArmR } = resolveLimbEffective(resolvedContract, layerDir);
  return { ArmL, ArmR };
}

export function buildPsd({ layerDir, output, reportFile, contract = loadLayerContract(), edits = null }) {
  const map = contract;
  const resolveOrderedTargets = () => {
    if (!edits?.order?.length) {
      const targets = [];
      for (const entry of map.layers) if (!targets.includes(entry.target)) targets.push(entry.target);
      return targets;
    }
    // edits.order は target 名の配列（WebUI の layers/order API と同じ規約）。
    const known = new Set(map.layers.map((entry) => entry.target));
    const ordered = [];
    for (const target of edits.order) {
      if (known.has(target) && !ordered.includes(target)) ordered.push(target);
    }
    for (const entry of map.layers) if (!ordered.includes(entry.target)) ordered.push(entry.target);
    return ordered;
  };
  const orderedTargets = resolveOrderedTargets();
  const selected = new Map();
  for (const entry of map.layers) {
    if (!orderedTargets.includes(entry.target)) orderedTargets.push(entry.target);
    const visible = edits?.visibility?.[entry.target] ?? true;
    if (!visible) continue;
    // 採用ソースは buildPsd と WebUI プレビューで同一の firstExistingSource が返す。
    const sourceName = firstExistingSource(entry, layerDir);
    if (!sourceName) continue;
    const source = path.join(layerDir, sourceName);
    if (!selected.has(entry.target)) selected.set(entry.target, { ...entry, source, sourceName });
  }

  const requiredTargets = [...new Set(map.layers.filter((entry) => entry.required).map((entry) => entry.target))];
  const missingRequired = requiredTargets.filter((target) => !selected.has(target));
  if (missingRequired.length) throw new Error(`Missing required layers: ${missingRequired.join(', ')}`);

  // レイヤーは契約（layer-contract.json）の並び順で配置する。
  // Live2D 契約では body → neck → face → 顔パーツ → front hair の順になり、
  // 先に置いたレイヤーほど後ろ（下）に描画される。Cubism はこの順序を
  // 「後ろから前」の積み重ねとして読み込む前提。
  const layers = [];
  let width = 0;
  let height = 0;
  for (const target of orderedTargets) {
    const item = selected.get(target);
    if (!item) continue;
    const data = readPngRgba(item.source);
    if (!hasVisiblePixels(data.data)) continue;
    if (!width) ({ width, height } = data);
    if (data.width !== width || data.height !== height) throw new Error(`Layer dimensions differ: ${path.basename(item.source)}`);
    layers.push({ name: target, left: 0, top: 0, right: width, bottom: height, imageData: data });
  }
  const names = layers.map((layer) => layer.name);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const psd = { width, height, imageData: composite(layers, width, height), children: layers };
  fs.writeFileSync(output, writePsdBuffer(psd));
  // 一見不要に見えるラウンドトリップ検証:
  // ag-psd のバージョン差異で書き出し後のレイヤー順が変わることがあり、
  // それがあると Cubism での表示順が崩れる。書いた直後に読み戻して
  // レイヤー名・順序が一致することを保証する。
  const check = readPsd(new Uint8Array(fs.readFileSync(output)), {
    skipLayerImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
  });
  const writtenNames = (check.children || []).map((layer) => layer.name);
  if (JSON.stringify(writtenNames) !== JSON.stringify(names)) throw new Error('PSD layer order changed during round-trip validation.');
  const report = {
    schemaVersion: 1,
    output: relativeProjectPath(output),
    bytes: fs.statSync(output).size,
    sha256: sha256File(output),
    canvas: [width, height],
    layerOrder: names,
  };
  writeJson(reportFile, report);
  return report;
}

export function inspectPsd(file) {
  const psd = readPsd(new Uint8Array(fs.readFileSync(file)), {
    useImageData: true,
    skipCompositeImageData: true,
    skipThumbnail: true,
  });
  return {
    width: psd.width,
    height: psd.height,
    layers: (psd.children || []).map((layer) => ({ name: layer.name, imageData: layer.imageData })),
  };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, payload) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length, 0);
  const name = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, payload])), 0);
  return Buffer.concat([length, name, payload, crc]);
}

export function encodePngRgba(image) {
  // 依存を増やさないための最小 PNG エンコーダ（RGBA・フィルタなし）。
  // ファイルへ書く用途（writePngRgba）と、WebUI の合成ビューが画像を
  // メモリ上で配信する用途（webui/modelPreviewServer.mjs）の両方から使う。
  const { width, height, data } = image;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + stride);
    raw[row] = 0; // filter: none
    for (let x = 0; x < stride; x += 1) raw[row + 1 + x] = data[y * stride + x];
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function writePngRgba(file, image) {
  // 分割候補の保存や中間レイヤーの書き出しに使う。
  // 中身は encodePngRgba と同じ（ここでは保存先の作成だけを足す）。
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePngRgba(image));
}

export function splitImageLeftRight(image, alphaThreshold = 16) {
  // アルファ値で重み付けした重心 X を境界に、レイヤーを左右へ分ける。
  // 元レイヤーは変更せず、分割候補（-l / -r）を別ファイルとして返す。
  const { width, height, data } = image;
  let sx = 0;
  let weight = 0;
  let pixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha <= alphaThreshold) continue;
      sx += x * alpha;
      weight += alpha;
      pixels += 1;
    }
  }
  if (!weight) return null;
  const splitX = sx / weight;
  const left = imageData(width, height);
  const right = imageData(width, height);
  let leftPixels = 0;
  let rightPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      const alpha = data[index + 3];
      if (alpha <= alphaThreshold) continue;
      const target = x <= splitX ? left : right;
      const targetData = x <= splitX ? left.data : right.data;
      targetData[index] = data[index];
      targetData[index + 1] = data[index + 1];
      targetData[index + 2] = data[index + 2];
      targetData[index + 3] = alpha;
      if (x <= splitX) leftPixels += 1; else rightPixels += 1;
    }
  }
  return { left, right, splitX: Number(splitX.toFixed(2)), leftPixels, rightPixels, totalPixels: pixels };
}
