import fs from 'node:fs';
import path from 'node:path';
import { inspectPsd, readPngRgba } from './psd.mjs';
import { loadDefaults, loadLayerContract, relativeProjectPath, writeJson } from './utils.mjs';

// PSD の品質ゲート。Live2D 契約（layer-contract.json）に基づく構造チェック
// （必須レイヤー・前後関係・可視性・必須レイヤーの missing / empty）を行い、
// qa-report.json を出力する。変形品質・モーションは対象外。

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

export function runQa({ psdFile, layerDir, buildReportFile, reportFile, contract = loadLayerContract() }) {
  const defaults = loadDefaults();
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
  const orderChecks = {
    bodyBehindFace: bodyTargets.filter((name) => positions.has(name)).every((name) => before(name, 'Face')),
    facePartsInFront: faceParts.filter((name) => positions.has(name)).every((name) => before('Face', name)),
    frontHairInFront: ['Face', ...faceParts].filter((name) => positions.has(name)).every((name) => before(name, 'FrontHair')),
  };

  const checks = {
    requiredLayers: required.every((name) => positions.has(name)),
    uniqueLayerNames: new Set(names).size === names.length,
    visibleLayerPixels: visible,
    ...orderChecks,
  };
  const structuralPass = Object.values(checks).every(Boolean);
  // productionReady = PSD 構造の自動判定（変形品質・モーションは対象外）。
  const productionReady = structuralPass;
  // 必須レイヤーが PSD に無い場合の理由（missing / empty）を記録する。
  // empty は See-through が mouth.png 等を「透明な空レイヤー」として生成した
  // ケースで、単なるソース欠落（missing）とは区別して UI に伝える。
  const requiredIssues = requiredLayerIssues(contract, layerDir, positions, defaults.quality.alphaThreshold);
  const report = {
    schemaVersion: 1,
    contract: 'live2d',
    psd: relativeProjectPath(psdFile),
    canvas: [psd.width, psd.height],
    layerOrder: names,
    checks,
    requiredIssues,
    structuralPass,
    productionReady,
    limitations: [
      'Production readiness covers PSD structure and required layers, not deformation quality in a particular renderer.',
    ],
  };
  writeJson(reportFile, report);
  return report;
}
