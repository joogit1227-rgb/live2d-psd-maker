import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { psdIccInfo, verifyPsdRoundtrip } from '../src/psdRoundtrip.mjs';
import { createAlignment } from '../src/expressionAlignment.mjs';
import { STATE_ROOT, readJson, sha256File } from '../src/utils.mjs';
import { alignmentFixture } from './fixtures/expression-alignment.mjs';

const python = path.join(STATE_ROOT, 'see-venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const available = fs.existsSync(python);

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(STATE_ROOT, 'test-psd-roundtrip-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(STATE_ROOT));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const sourceDir = path.join(folder, 'PSD');
  alignmentFixture(sourceDir);
  return { folder, sourceDir, source: path.join(sourceDir, 'body.psd') };
}

function addIcc(file) {
  const source = fs.readFileSync(file);
  const offset = 30 + source.readUInt32BE(26);
  const length = source.readUInt32BE(offset);
  const profile = Buffer.from('ICC-test-profile-bytes');
  const resource = Buffer.alloc(12 + profile.length + profile.length % 2);
  resource.write('8BIM', 0, 'ascii');
  resource.writeUInt16BE(1039, 4);
  resource.writeUInt32BE(profile.length, 8);
  profile.copy(resource, 12);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(length + resource.length);
  fs.writeFileSync(file, Buffer.concat([source.subarray(0, offset), size,
    source.subarray(offset + 4, offset + 4 + length), resource, source.subarray(offset + 4 + length)]));
  return profile;
}

test('PSD round-trip independently checks raw RGBA, position, visibility, layer order and unchanged input', { skip: !available }, (t) => {
  const { folder, source } = fixture(t);
  const before = sha256File(source);
  const result = verifyPsdRoundtrip(source, { expectedLayers: 3, root: path.join(folder, 'validation') });
  assert.equal(result.ok, true, result.error);
  assert.equal(sha256File(source), before);
  const report = readJson(result.report);
  assert.equal(report.agPsd.exact, true);
  assert.equal(report.independent.ok, true);
  assert.deepEqual(report.independent.pixelChanges, []);
  assert.equal(report.independent.before.layers.length, 3);
  assert.equal(report.icc.before.present, false);
});

test('embedded ICC loss is detected and blocks extraction and alignment', { skip: !available }, (t) => {
  const { folder, sourceDir, source } = fixture(t);
  const profile = addIcc(source);
  const before = sha256File(source);
  assert.equal(psdIccInfo(fs.readFileSync(source)).bytes, profile.length);
  const result = verifyPsdRoundtrip(source, { expectedLayers: 3, root: path.join(folder, 'validation') });
  assert.equal(result.ok, false);
  const report = readJson(result.report);
  assert.equal(report.icc.before.present, true);
  assert.equal(report.icc.after.present, false);
  assert.ok(report.failedChecks.includes('icc-resource'));
  const root = path.join(folder, 'sessions');
  assert.throws(() => createAlignment({ sourceDir, root }), /無加工再出力検証に失敗/);
  const session = path.join(root, fs.readdirSync(root)[0]);
  assert.deepEqual(fs.readdirSync(path.join(session, 'assets')), []);
  assert.deepEqual(fs.readdirSync(path.join(session, 'originals')), ['body.psd']);
  assert.equal(fs.existsSync(path.join(session, 'alignment.json')), false);
  assert.equal(sha256File(source), before);
});

test('wrong expected layer count fails before generating a rewritten PSD', (t) => {
  const { folder, source } = fixture(t);
  const result = verifyPsdRoundtrip(source, { expectedLayers: 34, root: path.join(folder, 'validation') });
  assert.equal(result.ok, false);
  assert.match(result.error, /レイヤー数/);
  assert.equal(fs.existsSync(path.join(result.folder, 'roundtrip.psd')), false);
});
