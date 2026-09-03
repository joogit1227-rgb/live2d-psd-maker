import fs from 'node:fs';
import path from 'node:path';
import { inspectPsd, readPngRgba } from './psd.mjs';
import { loadDefaults, loadLayerMap, readJson, relativeProjectPath, writeJson } from './utils.mjs';

// PSD の品質ゲート。契約に基づく構造チェック（必須レイヤー・前後関係・可視性）と、
// 表情レイヤーの位置・画風検査を行い、qa-report.json を出力する。
function centroid(image, predicate = () => true, threshold = 16) {
  let sx = 0;
  let sy = 0;
  let weight = 0;
  let pixels = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (!predicate(x, y)) continue;
      const alpha = image.data[(y * image.width + x) * 4 + 3];
      if (alpha <= threshold) continue;
      sx += x * alpha;
      sy += y * alpha;
      weight += alpha;
      pixels += 1;
    }
  }
  return weight ? { x: sx / weight, y: sy / weight, pixels } : null;
}

function distance(a, b) {
  if (!a || !b) return Number.POSITIVE_INFINITY;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function findLayerFile(layerDir, names) {
  return names.map((name) => path.join(layerDir, name)).find((file) => fs.existsSync(file));
}

/**
 * For required targets that are missing from the built PSD, distinguish:
 *   - 'missing' : no source file exists under processed/layers
 *   - 'empty'   : a source file exists but has zero visible pixels
 *                 (e.g. See-through produced a fully transparent mouth.png)
 * This lets the UI tell "口レイヤーが生成されなかった" from "元画像の問題".
 */
function requiredLayerIssues(contract, layerDir, positions, alphaThreshold) {
  const issues = [];
  const required = [...new Set(contract.layers.filter((entry) => entry.required).map((entry) => entry.target))];
  for (const target of required) {
    if (positions.has(target)) continue;
    const entry = (contract.layers || []).find((candidate) => candidate.target === target);
    if (!entry) {
      issues.push({ target, issue: 'missing', source: null });
      continue;
    }
    const names = Array.isArray(entry.sources) ? entry.sources : entry.source ? [entry.source] : [];
    const sourceFile = findLayerFile(layerDir, names);
    if (!sourceFile) {
      issues.push({ target, issue: 'missing', source: null });
      continue;
    }
    const image = readPngRgba(sourceFile);
    let visible = 0;
    for (let i = 3; i < image.data.length; i += 4) {
      if (image.data[i] > alphaThreshold) visible += 1;
    }
    issues.push(visible === 0
      ? { target, issue: 'empty', source: path.basename(sourceFile) }
      : { target, issue: 'unexpected-missing', source: path.basename(sourceFile) });
  }
  return issues;
}

function artworkStats(image, alphaThreshold) {
  let left = image.width;
  let top = image.height;
  let right = 0;
  let bottom = 0;
  let visiblePixels = 0;
  let brightPixels = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const index = (y * image.width + x) * 4;
      if (image.data[index + 3] <= alphaThreshold) continue;
      visiblePixels += 1;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
      const luminance = (image.data[index] * 299 + image.data[index + 1] * 587 + image.data[index + 2] * 114) / 1000;
      if (luminance > 235) brightPixels += 1;
    }
  }
  if (!visiblePixels) return { bbox: null, visiblePixels: 0, fillRatio: null, brightPixelRatio: null };
  const bboxPixels = (right - left) * (bottom - top);
  return {
    bbox: [left, top, right, bottom],
    visiblePixels,
    fillRatio: Number((visiblePixels / bboxPixels).toFixed(4)),
    brightPixelRatio: Number((brightPixels / visiblePixels).toFixed(4)),
  };
}

function mouthArtworkQuality(layerDir, canvasWidth, canvasHeight, quality) {
  // 口レイヤーが「線画のみ」か（肌色の矩形パッチや高輝度な塗りを含まないか）を
  // 検査する。口以外を口レイヤーに混ぜると、変形時に口周辺の肌まで動いてしまう。
  const mouthOpenFile = findLayerFile(layerDir, ['mouth_open.png']);
  const mouthCloseFile = findLayerFile(layerDir, ['mouth_close.png', 'mouth.png']);
  const open = mouthOpenFile ? artworkStats(readPngRgba(mouthOpenFile), quality.alphaThreshold) : null;
  const close = mouthCloseFile ? artworkStats(readPngRgba(mouthCloseFile), quality.alphaThreshold) : null;
  const maximumVisiblePixels = Math.max(
    quality.mouthMaxVisiblePixelsFloor,
    Math.round(canvasWidth * canvasHeight * quality.mouthMaxVisiblePixelRatio),
  );
  const maximumWidth = Math.max(20, Math.round(canvasWidth * quality.mouthMaxWidthRatio));
  const maximumHeight = Math.max(12, Math.round(canvasHeight * quality.mouthMaxHeightRatio));
  const compact = (stats) => stats && stats.bbox
    && stats.visiblePixels <= maximumVisiblePixels
    && stats.bbox[2] - stats.bbox[0] <= maximumWidth
    && stats.bbox[3] - stats.bbox[1] <= maximumHeight;
  return {
    close,
    open,
    checks: {
      compactCloseMouth: Boolean(compact(close)),
      compactOpenMouth: Boolean(compact(open)),
      closedMouthIsLineArtwork: Boolean(close && close.fillRatio <= quality.mouthCloseMaxFillRatio),
      noBrightMouthFill: Boolean(
        close && open
        && close.brightPixelRatio <= quality.mouthMaxBrightPixelRatio
        && open.brightPixelRatio <= quality.mouthMaxBrightPixelRatio
      ),
    },
    thresholds: {
      maximumVisiblePixels,
      maximumWidth,
      maximumHeight,
      closeMaximumFillRatio: quality.mouthCloseMaxFillRatio,
      maximumBrightPixelRatio: quality.mouthMaxBrightPixelRatio,
    },
  };
}

function expressionRegistration(layerDir, canvasWidth, tolerance) {
  // 表情レイヤー（口開き・閉じ目）が元の口・目と同じ位置に登録されているかを
  // 重心のズレで検査する。See-through 由来の表情は位置ずれしやすいため、
  // 許容差（tolerance）以内に収まることを確認する。
  const mouthOpenFile = findLayerFile(layerDir, ['mouth_open.png']);
  const mouthCloseFile = findLayerFile(layerDir, ['mouth_close.png', 'mouth.png']);
  const iridesFile = findLayerFile(layerDir, ['irides.png']);
  const eyeCloseFile = findLayerFile(layerDir, ['eye_close.png']);
  const mouthOpen = mouthOpenFile ? centroid(readPngRgba(mouthOpenFile)) : null;
  const mouthClose = mouthCloseFile ? centroid(readPngRgba(mouthCloseFile)) : null;
  const mouthError = distance(mouthOpen, mouthClose);
  const center = canvasWidth / 2;
  const irides = iridesFile ? readPngRgba(iridesFile) : null;
  const eyeClose = eyeCloseFile ? readPngRgba(eyeCloseFile) : null;
  const irisLeft = irides ? centroid(irides, (x) => x < center) : null;
  const irisRight = irides ? centroid(irides, (x) => x >= center) : null;
  const closeLeft = eyeClose ? centroid(eyeClose, (x) => x < center) : null;
  const closeRight = eyeClose ? centroid(eyeClose, (x) => x >= center) : null;
  const eyeLeftXError = irisLeft && closeLeft ? Math.abs(irisLeft.x - closeLeft.x) : Number.POSITIVE_INFINITY;
  const eyeRightXError = irisRight && closeRight ? Math.abs(irisRight.x - closeRight.x) : Number.POSITIVE_INFINITY;
  const eyeLeftYError = irisLeft && closeLeft ? Math.abs(irisLeft.y - closeLeft.y) : Number.POSITIVE_INFINITY;
  const eyeRightYError = irisRight && closeRight ? Math.abs(irisRight.y - closeRight.y) : Number.POSITIVE_INFINITY;
  return {
    present: { mouthOpen: Boolean(mouthOpen), mouthClose: Boolean(mouthClose), eyeCloseLeft: Boolean(closeLeft), eyeCloseRight: Boolean(closeRight) },
    errorsPx: {
      mouth: Number.isFinite(mouthError) ? Number(mouthError.toFixed(3)) : null,
      eyeLeftX: Number.isFinite(eyeLeftXError) ? Number(eyeLeftXError.toFixed(3)) : null,
      eyeRightX: Number.isFinite(eyeRightXError) ? Number(eyeRightXError.toFixed(3)) : null,
      eyeLeftY: Number.isFinite(eyeLeftYError) ? Number(eyeLeftYError.toFixed(3)) : null,
      eyeRightY: Number.isFinite(eyeRightYError) ? Number(eyeRightYError.toFixed(3)) : null,
    },
    checks: {
      mouthWithinTolerance: Number.isFinite(mouthError) && mouthError <= tolerance,
      eyesHorizontallyRegistered: eyeLeftXError <= tolerance && eyeRightXError <= tolerance,
      eyesVerticallyPlausible: eyeLeftYError <= tolerance * 4 && eyeRightYError <= tolerance * 4,
    },
    thresholds: { mouthDistance: tolerance, eyeHorizontal: tolerance, eyeVertical: tolerance * 4 },
  };
}

export function runQa({ psdFile, layerDir, buildReportFile, reportFile, contract = loadLayerMap() }) {
  const defaults = loadDefaults();
  const build = readJson(buildReportFile);
  const psd = inspectPsd(psdFile);
  const names = psd.layers.map((layer) => layer.name);
  const positions = new Map(names.map((name, index) => [name, index]));
  const required = [...new Set(contract.layers.filter((entry) => entry.required).map((entry) => entry.target))];
  const before = (back, front) => !positions.has(back) || !positions.has(front) || positions.get(back) < positions.get(front);
  const visible = psd.layers.every((layer) => {
    if (!layer.imageData) return false;
    for (let index = 3; index < layer.imageData.data.length; index += 4) if (layer.imageData.data[index] > defaults.quality.alphaThreshold) return true;
    return false;
  });
  const isAnime25 = contract.layers.some((entry) => entry.requiredForProduction);

  let orderChecks;
  let registration = null;
  let mouthArtwork = null;
  if (isAnime25) {
    orderChecks = {
      armsBehindTopwear: before('handwear', 'topwear'),
      bodyBehindNeck: before('topwear', 'neck') && before('handwear', 'neck'),
      neckBehindFace: before('neck', 'face'),
      facePartsInFront: ['eyewhite', 'irides', 'eyelash', 'eyebrow', 'mouth_close', 'mouth_open', 'eye_close'].every((name) => before('face', name)),
      frontHairInFront: ['face', 'eyewhite', 'irides', 'mouth_close', 'eye_close'].every((name) => before(name, 'front hair')),
    };
    registration = expressionRegistration(layerDir, psd.width, defaults.quality.registrationTolerancePixels);
    mouthArtwork = mouthArtworkQuality(layerDir, psd.width, psd.height, defaults.quality);
  } else {
    // body レイヤーは contract 上で Face より前に並ぶレイヤー全て。
    // ポーズ分割で ArmL/ArmR が細分化レイヤー（UpperArm_* / Forearm_* /
    // Hand_*）に置き換わっても、Face より後ろ（背中側）にあることを同じ
    // 規則で検証できる。粗い ArmL/ArmR が残る場合もそのまま対象になる。
    const contractTargets = (contract.layers || []).map((entry) => entry.target);
    const faceIndex = contractTargets.indexOf('Face');
    const bodyTargets = faceIndex >= 0
      ? contractTargets.slice(0, faceIndex)
      : ['BackHair', 'Bottomwear', 'Topwear', 'Neck'];
    const faceParts = ['EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR', 'EyebrowL', 'EyebrowR', 'Nose', 'Mouth'];
    orderChecks = {
      bodyBehindFace: bodyTargets.filter((name) => positions.has(name)).every((name) => before(name, 'Face')),
      facePartsInFront: faceParts.filter((name) => positions.has(name)).every((name) => before('Face', name)),
      frontHairInFront: ['Face', ...faceParts].filter((name) => positions.has(name)).every((name) => before(name, 'FrontHair')),
    };
  }

  const checks = {
    requiredLayers: required.every((name) => positions.has(name)),
    uniqueLayerNames: new Set(names).size === names.length,
    visibleLayerPixels: visible,
    ...orderChecks,
    productionExpressions: isAnime25 ? build.missingProduction.length === 0 && build.placeholders.length === 0 : true,
    expressionRegistration: registration ? Object.values(registration.checks).every(Boolean) : true,
    expressionArtwork: mouthArtwork ? Object.values(mouthArtwork.checks).every(Boolean) : true,
  };
  // 構造ブロッカー（必須・順序・可視性）に加え、表情レイヤーの登録状態も
  // productionReady の条件に含める。ここでの productionReady は PSD 構造と
  // 表情登録の自動判定であり、変形品質・モーションは対象外（limitations 参照）。
  const blockingChecks = Object.fromEntries(Object.entries(checks).filter(([name]) => !['productionExpressions', 'expressionRegistration', 'expressionArtwork'].includes(name)));
  const structuralPass = Object.values(blockingChecks).every(Boolean);
  const productionReady = structuralPass && checks.productionExpressions && checks.expressionRegistration && checks.expressionArtwork;
  // 必須レイヤーが PSD に無い場合の理由（missing / empty）を記録する。
  // empty は See-through が mouth.png 等を「透明な空レイヤー」として生成した
  // ケースで、単なるソース欠落（missing）とは区別して UI に伝える。
  const requiredIssues = requiredLayerIssues(contract, layerDir, positions, defaults.quality.alphaThreshold);
  const report = {
    schemaVersion: 1,
    contract: isAnime25 ? 'anime25' : 'live2d',
    psd: relativeProjectPath(psdFile),
    canvas: [psd.width, psd.height],
    layerOrder: names,
    checks,
    requiredIssues,
    structuralPass,
    productionReady,
    registration,
    mouthArtwork,
    limitations: [
      'Production readiness here covers PSD structure and expression registration, not deformation quality in a particular renderer.',
      'Paper-slip, hair physics, seams, and motion continuity require a renderer adapter that records frames against configs/motion-qa-contract.json.',
    ],
  };
  writeJson(reportFile, report);
  return report;
}
