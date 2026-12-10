import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  HOP_AIR_KEYS,
  HOP_CANVAS_SIZE,
  HOP_DURATION,
  HOP_OFFSET_KEYS,
  HOP_OFFSET_MAX,
  HOP_RIG_FEET_RISE_KEYS,
  hopAirPx,
  hopCameraRect,
  hopOffsetDisplayPx,
  hopOffsetPx,
  validateKeys,
} from '../src/hopLift.mjs';
import { MOTION_DEFINITIONS } from '../src/motionDefinitions.mjs';

// 「アプリ側で上下へずらす」量が、モデル側の hop モーションと合っていること
// （沈み込みでは足が床に残り、伸び上がりでは浮くこと）を数値で確かめる。
// 実際の描画での確認は .still2rig-psd/psd2live-portable/render-hop-lift.mjs。

const HOP = MOTION_DEFINITIONS.find((definition) => definition.name === 'hop');

test('offset is derived from the air height minus the measured rig feet rise', () => {
  assert.equal(HOP_OFFSET_KEYS.length, HOP_AIR_KEYS.length);
  assert.equal(HOP_OFFSET_KEYS.length, HOP_RIG_FEET_RISE_KEYS.length);
  for (let i = 0; i < HOP_OFFSET_KEYS.length; i += 1) {
    const [time, offset] = HOP_OFFSET_KEYS[i];
    assert.equal(time, HOP_AIR_KEYS[i][0]);
    assert.equal(time, HOP_RIG_FEET_RISE_KEYS[i][0]);
    const expected = Math.round((HOP_AIR_KEYS[i][1] - HOP_RIG_FEET_RISE_KEYS[i][1]) * 100) / 100;
    assert.equal(offset, expected);
  }
  // 2026-10-31: 軽いジャンプにしたので、頂点のずらしは 40 − (−2.5) = 42.5px。
  assert.equal(HOP_OFFSET_MAX, 42.5);
  assert.equal(HOP_OFFSET_KEYS[HOP_OFFSET_KEYS.length - 1][0], HOP_DURATION);
});

test('rejects broken key lists', () => {
  assert.throws(() => validateKeys([[0, 0]]), /2点以上/);
  assert.throws(() => validateKeys([[0.1, 0], [1, 0]]), /t=0/);
  assert.throws(() => validateKeys([[0, 0], [0.8, 0], [0.5, 3], [1.15, 0]]), /昇順/);
  assert.throws(() => validateKeys([[0, 0], [0.5, 0]]), /モーションの長さ/);
  assert.throws(() => validateKeys([[0, 0], [1.15, -5]], { allowNegative: false }), /0以上/);
  assert.throws(() => validateKeys([[0, 0], [1.15, 'x']]), /数値/);
  assert.throws(() => validateKeys([[0, 0], [1.15]]), /\[秒, px\]/);
});

test('squats push the model down so the feet stay planted', () => {
  // モーション側（ParamBodyLean）の極値と、上下のずれのタイミングを突き合わせる。
  const lean = HOP.curves.find((curve) => curve.id === 'ParamBodyLean').keys;
  const interior = lean.slice(1, -1).map((key, index) => ({ key, before: lean[index][1], after: lean[index + 2][1] }));
  const squats = interior.filter(({ key, before, after }) => key[1] > before && key[1] > after).map(({ key }) => key[0]);
  const apexes = interior.filter(({ key, before, after }) => key[1] < before && key[1] < after).map(({ key }) => key[0]);

  assert.deepEqual(squats, [0.14, 0.62]);
  assert.deepEqual(apexes, [0.3, 0.78]);
  assert.equal(HOP.duration, HOP_DURATION);

  for (const time of squats) {
    assert.ok(hopOffsetPx(time) < -10, `沈み込み t=${time} で足が浮いたままです（下へ押していません）。`);
    assert.equal(hopAirPx(time), 0);
  }
  assert.equal(hopAirPx(apexes[0]), 40);
  assert.ok(hopOffsetPx(apexes[0]) > hopAirPx(apexes[0]));
  assert.ok(hopAirPx(apexes[1]) > 0);
  for (const time of [0, HOP_DURATION]) {
    assert.equal(hopOffsetPx(time), 0);
    assert.equal(hopAirPx(time), 0);
  }
});

test('offset plus rig rise equals the intended air height at every key', () => {
  for (let i = 0; i < HOP_OFFSET_KEYS.length; i += 1) {
    const [time] = HOP_OFFSET_KEYS[i];
    const air = hopOffsetPx(time) + HOP_RIG_FEET_RISE_KEYS[i][1];
    assert.ok(Math.abs(air - hopAirPx(time)) < 0.011, `t=${time}: 浮き ${air} / 期待 ${hopAirPx(time)}`);
  }
});

test('is continuous and zero outside the motion', () => {
  let previous = hopOffsetPx(0);
  let maxStep = 0;
  for (let time = 0.001; time <= HOP_DURATION + 1e-9; time += 0.001) {
    const value = hopOffsetPx(time);
    maxStep = Math.max(maxStep, Math.abs(value - previous));
    previous = value;
  }
  // 1ミリ秒あたりの変化。急なのは着地（0.42→0.46 秒で 27px）でも 1.1px 程度。
  assert.ok(maxStep < 2, `1ミリ秒あたり ${maxStep}px 動きました（キーが粗すぎます）。`);
  assert.equal(previous, 0);
  assert.equal(hopOffsetPx(-1), 0);
  assert.equal(hopOffsetPx(HOP_DURATION + 3), 0);
  assert.throws(() => hopOffsetPx(Number.NaN), /数値/);
  assert.throws(() => hopOffsetPx('0.3'), /数値/);
});

test('rises to the apex and comes back down between the two hops', () => {
  const samples = [];
  for (let time = 0.14; time <= 0.46 + 1e-9; time += 0.02) samples.push([time, hopAirPx(time)]);
  const peak = samples.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  assert.equal(peak[1], 40);
  // 「軽いジャンプ」のままであること（キャンバスの4%以下）。大きくすると、脚を畳む
  // 動きが無いぶん宙に浮いて見える（docs/hop-motion.md）。
  assert.ok(peak[1] / HOP_CANVAS_SIZE <= 0.04, `頂点がキャンバスの ${(peak[1] / HOP_CANVAS_SIZE * 100).toFixed(1)}% まで上がっています。`);
  assert.ok(peak[0] > 0.2 && peak[0] < 0.4, `頂点が t=${peak[0]} にあります。`);
  assert.equal(samples[samples.length - 1][1], 0);
  // 2回目は1回目より低い（跳ね返りの2回目）。
  assert.ok(hopAirPx(0.78) < hopAirPx(0.3));
});

test('scales canvas px to the display and to other canvas sizes', () => {
  assert.equal(hopOffsetPx(0.3, { canvasSize: 640 }), 21.25);
  assert.ok(Math.abs(hopOffsetDisplayPx(0.3, { displayHeight: 600 }) - 42.5 * 600 / HOP_CANVAS_SIZE) < 1e-9);
  assert.equal(hopOffsetDisplayPx(0.14, { displayHeight: 600 }), hopOffsetPx(0.14) * 600 / HOP_CANVAS_SIZE);
  assert.ok(hopOffsetPx(0.14) < -10);
  assert.throws(() => hopOffsetDisplayPx(0.3, {}), /高さ/);
  assert.throws(() => hopOffsetPx(0.3, { canvasSize: 0 }), /キャンバスサイズ/);
});

test('camera rect keeps room above and below the model', () => {
  const rest = hopCameraRect(0);
  assert.equal(rest.top, -Math.ceil(HOP_OFFSET_MAX));
  assert.equal(rest.width, HOP_CANVAS_SIZE);
  assert.equal(rest.height, HOP_CANVAS_SIZE + Math.ceil(HOP_OFFSET_MAX) - Math.min(0, hopOffsetPx(0.14)));
  const apex = hopCameraRect(0.3, { headroom: 96, margin: 48 });
  assert.equal(apex.top, -96 + HOP_OFFSET_MAX);
  // 視点の上端はキャンバスの上端より上に留まる＝頭がフレームから出ない。
  assert.ok(apex.top < 0);
  assert.equal(apex.width, HOP_CANVAS_SIZE + 96);
  // 押し下げる局面でも足元が切れない余裕がある（高さは全フレーム共通）。
  const squat = hopCameraRect(0.14, { headroom: 96, margin: 48 });
  assert.ok(squat.top < apex.top);
  assert.ok(Math.abs(squat.height - apex.height) < 1e-9);
  assert.throws(() => hopCameraRect(0, { headroom: 40 }), /余白/);
  assert.throws(() => hopCameraRect(0, { margin: -1 }), /余白（左右）/);
});
