import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readPsd } from 'ag-psd';
import { createAlignment, saveAlignment } from '../src/expressionAlignment.mjs';
import { exportExpressionPsd, expressionExportFile, EXPRESSION_LAYERS, preserveComposite } from '../src/expressionPsd.mjs';
import { STATE_ROOT, readJson, sha256File } from '../src/utils.mjs';
import { alignmentFixture } from './fixtures/expression-alignment.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-expression-psd-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const sourceDir = path.join(folder, 'PSD'), root = path.join(folder, 'sessions');
  alignmentFixture(sourceDir, { bodyLayers: 34 });
  const config = createAlignment({ sourceDir, root });
  return { folder, sourceDir, root, config };
}

test('exports 38 layers with all originals, independently hidden expressions and identical default appearance', { skip: !fs.existsSync(python) }, (t) => {
  const { root, sourceDir, config } = fixture(t);
  const originalHashes = Object.fromEntries(fs.readdirSync(sourceDir).map((file) => [file, sha256File(path.join(sourceDir, file))]));
  const saved = saveAlignment(config.id, { expectedRevision: config.revision,
    adjustments: { open: { dx: 1.25, dy: -0.5, scale: 1.15, rotation: 10 },
      chin: { dx: -2, dy: 1, scale: 0.8, rotation: -7 } }, previewMouth: 'smile', chinEnabled: true }, { root });
  const result = exportExpressionPsd(config.id, { root, expectedRevision: saved.revision });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.layerCount, 38);
  const psd = readPsd(fs.readFileSync(result.psd), { useImageData: true, useRawThumbnail: true });
  assert.equal(psd.children.length, 38);
  assert.equal(psd.children.find((layer) => layer.name === 'Mouth').hidden, false);
  for (const name of Object.values(EXPRESSION_LAYERS)) assert.equal(psd.children.find((layer) => layer.name === name).hidden, true);
  const report = readJson(result.report);
  assert.equal(report.originalLayersExact, true);
  assert.equal(report.cachedCompositeExact, true);
  assert.equal(report.independent.defaultAppearance.changedPixels, 0);
  assert.equal(report.independent.cachedAppearance.changedPixels, 0);
  assert.deepEqual(report.additions.find((entry) => entry.role === 'open').adjustment, saved.parts.open.adjustment);
  assert.equal(report.smileJawLinked, false);
  assert.equal(report.jawPurpose, 'unconfirmed');
  for (const [file, hash] of Object.entries(originalHashes)) assert.equal(sha256File(path.join(sourceDir, file)), hash);
  assert.equal(expressionExportFile(config.id, result.exportId, { root }), result.psd);
  const firstHash = sha256File(result.psd);
  const repeated = exportExpressionPsd(config.id, { root, expectedRevision: saved.revision });
  assert.equal(repeated.ok, true, repeated.error);
  assert.notEqual(repeated.psd, result.psd);
  assert.equal(sha256File(result.psd), firstHash);
  fs.appendFileSync(result.psd, 'modified');
  assert.throws(() => expressionExportFile(config.id, result.exportId, { root }), /ハッシュ/);
});

test('stale revision and invalid geometry cannot produce a completed expression PSD', { skip: !fs.existsSync(python) }, (t) => {
  const { root, config } = fixture(t);
  assert.throws(() => exportExpressionPsd(config.id, { root, expectedRevision: 40 }), /更新/);
  const saved = saveAlignment(config.id, { expectedRevision: config.revision,
    adjustments: { open: { dx: -100, dy: 0, scale: 1, rotation: 0 } }, previewMouth: 'open', chinEnabled: false }, { root });
  const result = exportExpressionPsd(config.id, { root, expectedRevision: saved.revision });
  assert.equal(result.ok, false);
  assert.equal(result.psd, null);
  assert.match(result.error, /全透明またはキャンバス外/);
  assert.equal(fs.readdirSync(result.folder).some((name) => name.endsWith('layers.psd')), false);
});

test('cached composite copying rejects incompatible headers', () => {
  const original = Buffer.alloc(26), generated = Buffer.alloc(26);
  generated[12] = 1;
  assert.throws(() => preserveComposite(original, generated), /チャンネル/);
});
