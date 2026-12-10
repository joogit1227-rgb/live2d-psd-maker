import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BUST_CANVAS_SIZE,
  BUST_DURATION,
  BUST_HEM_COLUMNS,
  BUST_HEM_FOLLOW,
  BUST_HEM_LIMIT,
  BUST_HEM_LINE,
  BUST_HEM_RECT,
  BUST_PARAM_RANGE,
  BUST_SWAY_KEYS,
  BUST_SWAY_LIMIT,
  BUST_SWAY_MAX,
  BUST_SWAY_MIN,
  BUST_WARP_RECT,
  bustChestBands,
  bustGarmentSpan,
  bustHemBands,
  bustHemPx,
  bustSwayPx,
  bustWarpBands,
} from '../src/bustSway.mjs';
import { validateKeys } from '../src/hopLift.mjs';

// 画面の行（dest）→ 元の絵の行（source）。帯の並びから逆算する（`webui/src/modelPreview.ts` と同じ式）。
function destToSource(bands, destRow) {
  for (const band of bands) {
    if (destRow < band.destTop || destRow >= band.destTop + band.destHeight) continue;
    return band.sy + ((destRow - band.destTop) / band.destHeight) * band.sh;
  }
  return destRow;
}

// 胸の揺れは「あとでリグに配線する」予定の値。動かす量が上限（近似で隙間が出ない 18px）を
// 超えていないこと、着地と踏み切りの両方で振れていることを数値で確かめる。
// 実際の見た目は「モデルの見た目」ページ（npm run preview → /model.html）で確認する。

test('keys stay inside the measured safety limit and the parameter range', () => {
  assert.doesNotThrow(() => validateKeys(BUST_SWAY_KEYS, { label: '胸の揺れ', duration: BUST_DURATION }));
  for (const [time, px] of BUST_SWAY_KEYS) {
    assert.ok(time >= 0 && time <= BUST_DURATION);
    assert.ok(Math.abs(px) <= BUST_SWAY_LIMIT, `t=${time} の ${px}px は上限 ${BUST_SWAY_LIMIT}px を超えています。`);
    assert.ok(px >= BUST_PARAM_RANGE.min && px <= BUST_PARAM_RANGE.max, `t=${time} の ${px} はパラメータの範囲外です。`);
  }
  // 上限は「近似シミュレーションで体に隙間が出ない」と確認した 18px。
  assert.equal(BUST_SWAY_LIMIT, 18);
  assert.equal(BUST_PARAM_RANGE.min, -15);
  assert.equal(BUST_PARAM_RANGE.max, 15);
});

test('dips at the take-off and at each landing', () => {
  // 踏み切り（0.22 秒）で体が先に上がり、胸が遅れて下がる。
  assert.equal(bustSwayPx(0.22), -9);
  // 着地（0.46 秒）で胸だけが下へ残る＝いちばん大きい。
  assert.equal(bustSwayPx(0.46), -15);
  assert.equal(BUST_SWAY_MIN, -15);
  // 頂点（0.30 秒）では追いついて上へ。
  assert.equal(bustSwayPx(0.3), 5);
  assert.ok(BUST_SWAY_MAX > 0);
  // 2回目の着地は1回目より小さい。
  assert.equal(bustSwayPx(0.9), -10);
  assert.ok(bustSwayPx(0.9) > bustSwayPx(0.46));
  for (const time of [0, BUST_DURATION]) assert.equal(bustSwayPx(time), 0);
  assert.equal(bustSwayPx(-1), 0);
  assert.equal(bustSwayPx(BUST_DURATION + 2), 0);
});

test('is continuous enough for 60fps playback', () => {
  let previous = bustSwayPx(0);
  let maxStep = 0;
  for (let time = 0.001; time <= BUST_DURATION + 1e-9; time += 0.001) {
    const value = bustSwayPx(time);
    maxStep = Math.max(maxStep, Math.abs(value - previous));
    previous = value;
  }
  // 1ミリ秒あたりの変化。いちばん急な着地（0.42→0.46 秒で 15px）でも 0.4px 程度。
  assert.ok(maxStep < 1, `1ミリ秒あたり ${maxStep}px 動きました（キーが粗すぎます）。`);
  assert.equal(previous, 0);
});

test('scales to other canvas sizes and rejects bad input', () => {
  assert.equal(bustSwayPx(0.46, { canvasSize: 640 }), -7.5);
  assert.equal(bustSwayPx(0.46, { canvasSize: BUST_CANVAS_SIZE }), -15);
  assert.throws(() => bustSwayPx(Number.NaN), /数値/);
  assert.throws(() => bustSwayPx(0.4, { canvasSize: 0 }), /キャンバスサイズ/);
});

test('chest warp rect stays inside the shirt so the pinned edges sit on the art', () => {
  // Topwear の実測 bbox は (483,209)–(786,559)。枠の端は必ず服の内側に置く。
  assert.ok(BUST_WARP_RECT.left > 483 && BUST_WARP_RECT.right < 786);
  assert.ok(BUST_WARP_RECT.top > 209 && BUST_WARP_RECT.bottom < 559);
  // 脇の下の空洞（x 536〜600 / 690〜732）を含めない。含めると上へ動かしたとき隙間が開く。
  assert.ok(BUST_WARP_RECT.left >= 545 && BUST_WARP_RECT.right <= 725);
  assert.equal(BUST_WARP_RECT.right - BUST_WARP_RECT.left, 180);
  assert.equal(BUST_WARP_RECT.bottom - BUST_WARP_RECT.top, 190);
});

test('hem warp rect starts below the sleeves and ends below the hem, clear of the art on both sides', () => {
  // 48層の実測: 白シャツの袖は y=469/471 で終わる。枠を上へ広げると袖まで動いてしまう。
  assert.ok(BUST_HEM_RECT.top > 471);
  // 48層の実測: 服のいちばん下は y=636。枠の下端はその下（服が無い所）に置き、そこで動きを 0 に戻す。
  assert.equal(BUST_HEM_LINE, 636);
  assert.ok(BUST_HEM_RECT.bottom >= BUST_HEM_LINE + 30);
  // 48層の実測: 白シャツの左右の端は 432〜823。枠の端はその外側＝固定しても服に触れない。
  assert.ok(BUST_HEM_RECT.left < 432);
  assert.ok(BUST_HEM_RECT.right > 823);
  // 胸の枠（545〜725）より広い。裾は胸より外側にあるので、同じ枠では届かない。
  assert.ok(BUST_HEM_RECT.left < BUST_WARP_RECT.left);
  assert.ok(BUST_HEM_RECT.right > BUST_WARP_RECT.right);
  // 横の分割は6本以上。端の1区画だけで動きが 0 に戻るので、少なすぎると裾が傾いて見える。
  assert.ok(BUST_HEM_COLUMNS >= 6);
});

test('the hem follows the chest by 30% and stays well under the chest amount', () => {
  assert.equal(BUST_HEM_FOLLOW, 0.3);
  assert.equal(bustHemPx(15), 4.5);
  assert.equal(bustHemPx(-15), -4.5);
  assert.equal(bustHemPx(15, { canvasSize: 640 }), 2.25);
  assert.ok(Math.abs(BUST_HEM_LIMIT - BUST_SWAY_LIMIT * 0.3) < 1e-9);
  // 上限まで動かしても裾は 6px 未満（あからさまに揺らさない）。
  assert.ok(bustHemPx(BUST_SWAY_LIMIT) < 6);
  assert.throws(() => bustHemPx(Number.NaN), /数値/);
  assert.throws(() => bustHemPx(5, { canvasSize: 0 }), /キャンバスサイズ/);
});

test('splits the chest warp into three bands that meet without gaps', () => {
  const bands = bustChestBands(15);
  assert.equal(bands.length, 3);
  const height = (BUST_WARP_RECT.bottom - BUST_WARP_RECT.top) / 3;
  bands.forEach((band, index) => {
    assert.equal(band.sy, BUST_WARP_RECT.top + height * index);
    assert.ok(Math.abs(band.sh - height) < 1e-9);
  });
  // 上端は固定、下端も固定。真ん中の帯はそのまま 15px 上がる。
  assert.equal(bands[0].destTop, BUST_WARP_RECT.top);
  assert.equal(bands[2].destTop + bands[2].destHeight, BUST_WARP_RECT.bottom);
  assert.ok(Math.abs(bands[1].destTop - (bands[1].sy - 15)) < 1e-9);
  assert.ok(Math.abs(bands[1].destHeight - bands[1].sh) < 1e-9);
  // 上の帯は縮み、下の帯は伸びる（メッシュを動かしたときと同じ形）。
  assert.ok(bands[0].destHeight < bands[0].sh);
  assert.ok(bands[2].destHeight > bands[2].sh);
  // 帯どうしは隙間なくつながる。
  for (let i = 0; i + 1 < bands.length; i += 1) {
    assert.ok(Math.abs(bands[i].destTop + bands[i].destHeight - bands[i + 1].destTop) < 1e-9);
  }
  // 0 なら何も変わらない。
  for (const band of bustChestBands(0)) {
    assert.equal(band.destTop, band.sy);
    assert.equal(band.destHeight, band.sh);
  }
  // 下へ動かすと上下が入れ替わる。
  const down = bustChestBands(-15);
  assert.ok(down[0].destHeight > down[0].sh);
  assert.ok(down[2].destHeight < down[2].sh);
});

test('splits the hem warp into three bands: pinned top, hem 4.5px up, pinned bottom', () => {
  const bands = bustHemBands(15);
  assert.equal(bands.length, 3);
  // 上端（480）は固定。
  assert.equal(bands[0].sy, BUST_HEM_RECT.top);
  assert.equal(bands[0].destTop, BUST_HEM_RECT.top);
  // 裾（636）の行だけが 4.5px 上がる（胸の 30%）。
  const hem = bands.find((band) => band.sy === BUST_HEM_LINE);
  assert.ok(Math.abs(hem.destTop - (BUST_HEM_LINE - 4.5)) < 1e-9);
  // 下端（680）は固定。裾より下なので、ここで 0 に戻っても服には影響しない。
  assert.equal(bands[2].destTop + bands[2].destHeight, BUST_HEM_RECT.bottom);
  // 3本は隙間なくつながり、どれもつぶれない（＝絵が折り返さない）。
  for (let i = 0; i + 1 < bands.length; i += 1) {
    assert.ok(Math.abs(bands[i].destTop + bands[i].destHeight - bands[i + 1].destTop) < 1e-9);
  }
  for (const band of bands) assert.ok(band.destHeight > 0);
});

test('combined bands cover the chest and the hem without leaving an undrawn row', () => {
  for (const amount of [BUST_SWAY_LIMIT, -BUST_SWAY_LIMIT, 0]) {
    const bands = bustWarpBands(amount);
    // 胸3本＋動かない区間（470〜480）1本＋裾3本。
    assert.equal(bands.length, 7);
    // 前の帯の終わりが次の帯の始まりに一致する（隙間も重なりも無い）。
    // 隙間ができると画面でその行が描かれず、服に横1本の白い筋が入る。
    for (let i = 0; i + 1 < bands.length; i += 1) {
      assert.ok(
        Math.abs(bands[i].destTop + bands[i].destHeight - bands[i + 1].destTop) < 1e-9,
        `${i}本目と${i + 1}本目のあいだが空いています。`,
      );
    }
    // 470〜480 は動かない。
    assert.equal(bands[3].sy, BUST_WARP_RECT.bottom);
    assert.equal(bands[3].destTop, BUST_WARP_RECT.bottom);
    assert.equal(bands[3].destHeight, BUST_HEM_RECT.top - BUST_WARP_RECT.bottom);
    // 裾の帯は 480 から。
    assert.equal(bands[4].sy, BUST_HEM_RECT.top);
    // 元の行が入れ替わらない（＝絵が折り返さない）。
    let previous = destToSource(bands, 0);
    for (let y = 1; y <= 1280; y += 1) {
      const source = destToSource(bands, y);
      assert.ok(source >= previous, `y=${y} で行が入れ替わっています。`);
      previous = source;
    }
  }
  // 0 なら画面のどこも動かない。
  for (const band of bustWarpBands(0)) {
    assert.equal(band.destTop, band.sy);
    assert.equal(band.destHeight, band.sh);
  }
  assert.throws(() => bustWarpBands(Number.NaN), /数値/);
  assert.throws(() => bustWarpBands(5, { canvasSize: -1 }), /キャンバスサイズ/);
});

test('band geometry scales with the canvas size', () => {
  const bands = bustChestBands(15, { canvasSize: 640 });
  assert.equal(bands[0].sy, BUST_WARP_RECT.top / 2);
  assert.equal(bands[1].destTop, (BUST_WARP_RECT.top + (BUST_WARP_RECT.bottom - BUST_WARP_RECT.top) / 3) / 2 - 7.5);
  assert.ok(Math.abs(bands[2].destTop + bands[2].destHeight - BUST_WARP_RECT.bottom / 2) < 1e-9);
  assert.throws(() => bustChestBands(Number.NaN), /数値/);
  assert.throws(() => bustChestBands(5, { canvasSize: -1 }), /キャンバスサイズ/);

  // 裾も同じ倍率で縮む。640 では裾の 4.5px が 2.25px。
  const hem = bustHemBands(15, { canvasSize: 640 });
  assert.equal(hem[0].sy, BUST_HEM_RECT.top / 2);
  assert.equal(hem[2].destTop + hem[2].destHeight, BUST_HEM_RECT.bottom / 2);
  assert.ok(Math.abs(hem[1].destTop + hem[1].destHeight - (BUST_HEM_LINE / 2 - 2.25)) < 1e-9);
  assert.throws(() => bustHemBands(Number.NaN), /数値/);
});

// 服を増やすときの取り決め: 胸の揺れは「Topwear から Neck の手前まで」の層をまとめて動かす。
// 上に羽織る服（例: OverShirt）を Topwear の直後に入れれば、同じ枠で一緒に動く。
test('garment span covers Topwear and any layer worn over it', () => {
  const base = ['BackHair', 'Bottomwear', 'Hand_R', 'Hand_L', 'Topwear', 'Neck', 'Face', 'FrontHair'];
  const span = bustGarmentSpan(base);
  assert.deepEqual(span, { start: 4, end: 5 });
  assert.equal(base.slice(span.start, span.end).join(','), 'Topwear');

  const withOverShirt = ['BackHair', 'Hand_R', 'Topwear', 'OverShirt', 'Neck', 'Face'];
  const withSpan = bustGarmentSpan(withOverShirt);
  assert.deepEqual(withSpan, { start: 2, end: 4 });
  assert.equal(withOverShirt.slice(withSpan.start, withSpan.end).join(','), 'Topwear,OverShirt');

  // 腕（Topwear より奥）は入らない。前髪などの顔まわりも入らない。
  assert.ok(!withOverShirt.slice(withSpan.start, withSpan.end).includes('Hand_R'));
  assert.ok(!withOverShirt.slice(withSpan.start, withSpan.end).includes('Face'));
});

test('garment span handles missing layers and blank names', () => {
  // 服が無いモデルでは使わない（null）。
  assert.equal(bustGarmentSpan(['BackHair', 'Face', 'Mouth']), null);
  // Neck が無ければ末尾まで（実PSDには必ずあるが、無くても落ちないようにする）。
  assert.deepEqual(bustGarmentSpan(['Topwear', 'OverShirt']), { start: 0, end: 2 });
  // See-through の出力名は前後に空白が入ることがある。
  assert.deepEqual(bustGarmentSpan([' Topwear ', 'OverShirt', ' Neck ']), { start: 0, end: 2 });
  assert.throws(() => bustGarmentSpan('Topwear'), /配列/);
});
