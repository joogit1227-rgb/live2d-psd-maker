// 跳ねるときに「モデル全体を上下へずらす」量を計算する、再生側（アプリ）の処理。
//
// 現行モデルには全体を平行移動するパラメータが無いため（docs/hop-motion.md）、
// 足が地面から離れる高さは .motion3.json では出せません。モデルの中の
// スクワット＆ストレッチ（`hop` モーション）に、この上下のずれを足すと
// 足が浮いたジャンプに見えます。
//
// 値は2つを分けて持ちます。
//   HOP_AIR_KEYS           : 足が地面からどれだけ浮いていてほしいか（設計値）
//   HOP_RIG_FEET_RISE_KEYS : 姿勢だけで足元が浮いてしまう量（実測値）
// アプリが実際に与えるずれは「浮いてほしい高さ − 姿勢で浮く分」で、
// HOP_OFFSET_KEYS として組み立てます。しゃがんだときに足が宙に浮かないのは
// この引き算のおかげです（沈み込みでは負の値＝下へ押す）。
//
// 単位はモデルのキャンバス px（1280×1280、正＝上）。時間の基準は
// `hop` モーションと同じ 1.15 秒です。
//
// 2026-10-31: 跳ぶ高さを 70px → 40px（キャンバスの 3.1%）へ軽くした。
// 軽いジャンプで足りるため。**時刻と姿勢（`hop` のカーブ）は変えていない。**
// 時刻を動かすと、姿勢で浮く量の実測値（HOP_RIG_FEET_RISE_KEYS）と
// モーション側の頂点がずれて「足が床に残る」補正が合わなくなるので、
// 変えたのは高さだけです（再計測には PSD2Live とトークンが必要）。

export const HOP_DURATION = 1.15;
export const HOP_CANVAS_SIZE = 1280;

// [秒, 地面からの高さ(キャンバスpx)]。0.14/0.62 秒が踏み切り前の沈み込み。
// 飛行中は放物線（重力と同じ形）で、頂点は 0.30秒=40px、2回目は 0.78秒=16px
// （軽く弾むジャンプ。身長に対して 3% ほど）。0.14〜0.46 秒と
// 0.66〜0.90 秒が宙に浮いている区間です。
export const HOP_AIR_KEYS = [
  [0, 0],
  [0.14, 0],
  [0.18, 17.5],
  [0.22, 30],
  [0.26, 37.5],
  [0.3, 40],
  [0.34, 37.5],
  [0.38, 30],
  [0.42, 17.5],
  [0.46, 0],
  [0.62, 0],
  [0.66, 0],
  [0.7, 8.9],
  [0.74, 14.2],
  [0.78, 16],
  [0.82, 14.2],
  [0.86, 8.9],
  [0.9, 0],
  [0.95, 0],
  [1.15, 0],
];

// [秒, 浮き量(キャンバスpx)]。同じ時刻で1フレームずつ描いて測った値。
// 計測: .still2rig-psd/psd2live-portable/measure-hop-ground.mjs
//       → .still2rig-psd/_tmp/preview/hop-lift/pose-rise.json
// 沈み込み（0.14/0.62 秒）で +17〜19px、伸びきった頂点では −2px 前後になる。
export const HOP_RIG_FEET_RISE_KEYS = [
  [0, 0],
  [0.14, 18.8],
  [0.18, 13.8],
  [0.22, 3.8],
  [0.26, -1.3],
  [0.3, -2.5],
  [0.34, -1.3],
  [0.38, 0],
  [0.42, 2.5],
  [0.46, 3.8],
  [0.62, 16.3],
  [0.66, 12.5],
  [0.7, 5],
  [0.74, 0],
  [0.78, -1.3],
  [0.82, -1.3],
  [0.86, 0],
  [0.9, 0],
  [0.95, 0],
  [1.15, 0],
];

const round2 = (value) => Math.round(value * 100) / 100;

export const HOP_OFFSET_KEYS = HOP_AIR_KEYS.map(([time, air]) => {
  const rise = HOP_RIG_FEET_RISE_KEYS.find(([at]) => at === time);
  if (!rise) throw new Error(`HOP_RIG_FEET_RISE_KEYS に t=${time} の実測値がありません。`);
  return [time, round2(air - rise[1])];
});

export const HOP_OFFSET_MAX = Math.max(...HOP_OFFSET_KEYS.map(([, px]) => px));
export const HOP_OFFSET_MIN = Math.min(...HOP_OFFSET_KEYS.map(([, px]) => px));

const EPSILON = 1e-9;

function assertTime(time) {
  if (typeof time !== 'number' || !Number.isFinite(time)) {
    throw new Error('時刻は数値（秒）で指定してください。');
  }
  return time;
}

// キーの並び（昇順・0から始まる・最後がモーションの長さ）を検査する。
// 編集で壊れたときに、描画結果ではなく読み込み時点で気づけるようにする。
export function validateKeys(keys, { label = '上下のずれ', allowNegative = true, duration = HOP_DURATION } = {}) {
  if (!Array.isArray(keys) || keys.length < 2) throw new Error(`${label}のキーを2点以上指定してください。`);
  const points = keys.map((key, index) => {
    if (!Array.isArray(key) || key.length !== 2) throw new Error(`${label}: keys[${index}] は [秒, px] で指定してください。`);
    const [time, px] = key;
    assertTime(time);
    if (typeof px !== 'number' || !Number.isFinite(px)) throw new Error(`${label}: keys[${index}] の px は数値で指定してください。`);
    if (!allowNegative && px < 0) throw new Error(`${label}: keys[${index}] の px は0以上にしてください。`);
    return [time, px];
  });
  if (Math.abs(points[0][0]) > EPSILON) throw new Error(`${label}: 最初のキーを t=0 にしてください。`);
  if (Math.abs(points[points.length - 1][0] - duration) > EPSILON) {
    throw new Error(`${label}: 最後のキーを t=${duration}（モーションの長さ）にしてください。`);
  }
  for (let i = 1; i < points.length; i += 1) {
    if (!(points[i][0] > points[i - 1][0])) throw new Error(`${label}: キーの時刻は昇順にしてください（t=${points[i][0]}）。`);
  }
  return points;
}

validateKeys(HOP_AIR_KEYS, { label: '地面からの高さ', allowNegative: false });
validateKeys(HOP_RIG_FEET_RISE_KEYS, { label: '姿勢での浮き', allowNegative: true });
validateKeys(HOP_OFFSET_KEYS, { label: '上下のずれ', allowNegative: true });

// 0→1 の滑らかな補間。キーとキーの間を等速で結ぶと、頂点と着地で
// 折れ線に見えるため、両端で速度0になる曲線を使う。
function smoothstep(ratio) {
  return ratio * ratio * (3 - 2 * ratio);
}

function sampleKeys(keys, time, canvasSize) {
  const last = keys[keys.length - 1][0];
  let value = keys[keys.length - 1][1];
  if (time > 0 && time < last) {
    for (let i = 0; i + 1 < keys.length; i += 1) {
      const [t0, v0] = keys[i];
      const [t1, v1] = keys[i + 1];
      if (time < t0 || time > t1) continue;
      const ratio = t1 - t0 <= EPSILON ? 1 : (time - t0) / (t1 - t0);
      value = v0 + (v1 - v0) * smoothstep(ratio);
      break;
    }
  } else if (time <= 0) {
    value = keys[0][1];
  }
  return value * (canvasSize / HOP_CANVAS_SIZE);
}

function assertCanvas(canvasSize) {
  if (typeof canvasSize !== 'number' || !Number.isFinite(canvasSize) || canvasSize <= 0) {
    throw new Error('キャンバスサイズは正の数で指定してください。');
  }
  return canvasSize;
}

// アプリがモデルへ与える上下のずれ（キャンバスpx、正＝上、負＝下）。
// y が下向きの座標系では modelY = baseY - hopOffsetPx(t) として使います。
/**
 * @param {number} time モーション開始からの秒数
 * @param {{ canvasSize?: number }} [options]
 * @returns {number} キャンバスpx（正＝上）
 */
export function hopOffsetPx(time, { canvasSize = HOP_CANVAS_SIZE } = {}) {
  return sampleKeys(HOP_OFFSET_KEYS, assertTime(time), assertCanvas(canvasSize));
}

// 足が地面から浮いている高さ（キャンバスpx、設計値）。確認用。
/**
 * @param {number} time モーション開始からの秒数
 * @param {{ canvasSize?: number }} [options]
 * @returns {number} キャンバスpx
 */
export function hopAirPx(time, { canvasSize = HOP_CANVAS_SIZE } = {}) {
  return sampleKeys(HOP_AIR_KEYS, assertTime(time), assertCanvas(canvasSize));
}

// 画面に表示するときの px。displayHeight はモデルのキャンバス高さが
// 画面上で何pxになっているか（＝表示倍率 × キャンバス高さ）。
// 例: キャンバス1280を高さ600pxで表示 → 頂点のずれは 42.5 * 600 / 1280 ≒ 20px。
/**
 * @param {number} time モーション開始からの秒数
 * @param {{ displayHeight: number, canvasSize?: number }} options
 * @returns {number} 表示px（正＝上）
 */
export function hopOffsetDisplayPx(time, { displayHeight, canvasSize = HOP_CANVAS_SIZE } = {}) {
  if (typeof displayHeight !== 'number' || !Number.isFinite(displayHeight) || displayHeight <= 0) {
    throw new Error('表示時の高さを正の数（px）で指定してください。');
  }
  return hopOffsetPx(time, { canvasSize }) * (displayHeight / canvasSize);
}

// カメラ（視点）を動かして描く場合の矩形。視点を下へずらすとモデルは
// フレームの中で上へ動く（＝アプリ側でずらすのと同じ見え方）。
// 上は最大の持ち上げ、下は最大の押し下げのぶん広げるので、頭も足も切れません。
/**
 * @param {number} time モーション開始からの秒数
 * @param {{ canvasWidth?: number, canvasHeight?: number, headroom?: number, margin?: number }} [options]
 * @returns {{ left: number, top: number, width: number, height: number }} キャンバスpx の矩形
 */
export function hopCameraRect(time, { canvasWidth = HOP_CANVAS_SIZE, canvasHeight = HOP_CANVAS_SIZE, headroom = Math.ceil(HOP_OFFSET_MAX), margin = 0 } = {}) {
  for (const [label, value] of [['キャンバス幅', canvasWidth], ['キャンバス高さ', canvasHeight], ['余白（上）', headroom], ['余白（左右）', margin]]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`${label} は0以上の数で指定してください。`);
    }
  }
  const ratio = canvasHeight / HOP_CANVAS_SIZE;
  if (headroom + EPSILON < HOP_OFFSET_MAX * ratio) {
    throw new Error('上の余白が足りません。頭が切れないよう、最大の持ち上げ量以上にしてください。');
  }
  return {
    left: -margin,
    top: -headroom + hopOffsetPx(time, { canvasSize: canvasHeight }),
    width: canvasWidth + margin * 2,
    height: canvasHeight + headroom + Math.max(0, -HOP_OFFSET_MIN) * ratio + margin,
  };
}
