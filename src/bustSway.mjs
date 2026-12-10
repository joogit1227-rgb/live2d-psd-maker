// 胸の揺れ（踏み切りと着地）の「予定している値」。
//
// 現行リグには胸を動かすパラメータが無いため（docs/hop-motion.md）、いまは
// `hop` モーションに入れられません（無いパラメータにキーを書くと `motion validate` が止まる）。
// そこで、ここに **リグができたあと `src/motionDefinitions.mjs` へそのまま移す値** を置き、
// 先に「モデルの見た目」ページ（webui/model.html）で動きの大きさを確かめられるようにしています。
//
// 数値の根拠（PSD を測った実測と、動かしてよい上限）:
// - 胸の枠: `.still2rig-psd/_tmp/diag/chest-region.mjs`（胸は服 Topwear 1枚の中）
// - 上限の検証: `.still2rig-psd/_tmp/diag/bust-sway-sim.mjs`
//   （45層を合成し Topwear だけを 4×4 ワープ。上へ 15px・18px 動かして体に隙間 0px。
//     枠を x=500〜770 に広げると 12px で 52px の隙間が出るので、x は 545〜725 が必須）
// - 裾の追加（48層の実測）: `.still2rig-psd/_tmp/diag/warp-sim.mjs`
//   （完成PSDを合成し、胸の枠と裾の枠で列ごとに動かす。裾は ±4.5px で穴 0。
//     裾の実測は y=636、袖の終わりは y=471、白シャツの左右の端は 432〜823）
//
// 動かす量は胸が主（±15px）で、裾はその 30%（±4.5px）だけ付いてきます。裾を胸と同じだけ
// 動かすと「服が上下に伸び縮みしている」ように見えてしまうため、あえて小さくしています。
//
// 単位はモデルのキャンバス px（1280×1280、正＝上）。時間の基準は `hop` と同じ 1.15 秒です。

import { validateKeys } from './hopLift.mjs';

export const BUST_DURATION = 1.15;
export const BUST_CANVAS_SIZE = 1280;

// 胸ワープデフォーマ `DeformBust` の枠（キャンバスpx）。端の行・列は固定する。
export const BUST_WARP_RECT = Object.freeze({ left: 545, right: 725, top: 280, bottom: 470 });

// 裾ワープデフォーマ `DeformHem` の枠（キャンバスpx）。端の行・列は固定する。
// 上は袖の終わり（y=471）より下、下は裾（y=636）より下。左右は白シャツの端（432〜823）の外側。
export const BUST_HEM_RECT = Object.freeze({ left: 420, right: 850, top: 480, bottom: 680 });
// 48層の実測値: 服のいちばん下の不透明な行。裾ワープの「いちばん大きく動く」高さ。
export const BUST_HEM_LINE = 636;
// 裾ワープの横の分割数。左右の端（420 / 850）は固定なので、端の1区画で動きが 0 に戻る。
export const BUST_HEM_COLUMNS = 10;

// 裾が胸に付いてくる割合。0.3 で、胸 15px に対し裾 4.5px（560px 表示で約 2px）。
export const BUST_HEM_FOLLOW = 0.3;

// 裾ワープの縦の重み（[y, 胸の量に対する割合]）。480 と 680 は固定（服の外・裾の下）。
export const BUST_HEM_PROFILE = [
  [480, 0],
  [560, 0.35],
  [BUST_HEM_LINE, 1],
  [680, 0],
];

// 胸ワープの縦の重み。上端と下端は固定し、内側の2本の行を同じ量だけ動かす
// （＝中央の帯が平行移動し、上下の帯でなだらかにつながる）。
const CHEST_BAND_HEIGHT = (BUST_WARP_RECT.bottom - BUST_WARP_RECT.top) / 3;
export const BUST_CHEST_PROFILE = [
  [BUST_WARP_RECT.top, 0],
  [BUST_WARP_RECT.top + CHEST_BAND_HEIGHT, 1],
  [BUST_WARP_RECT.top + CHEST_BAND_HEIGHT * 2, 1],
  [BUST_WARP_RECT.bottom, 0],
];

// 動かせる量の上限（デフォーマのキーで動かす量）。近似で隙間が出ないのは 18px まで。
export const BUST_SWAY_LIMIT = 18;
// 裾の上限（同じ 18px に対する 30%）。
export const BUST_HEM_LIMIT = BUST_SWAY_LIMIT * BUST_HEM_FOLLOW;
// `ParamBust` の範囲。値をそのまま px として使う（+15 で 15px 上、−15 で 15px 下）。
export const BUST_PARAM_RANGE = Object.freeze({ min: -15, max: 15 });

// [秒, px]。＋で上、−で下。体の動きに対して胸が「遅れて付いてくる」向き。
// 踏み切り（0.18〜0.26）でいちばん下がり、着地（0.46）でいちばん大きく沈む。
export const BUST_SWAY_KEYS = [
  [0, 0],
  [0.08, 1.5],
  [0.14, 3],
  [0.18, -6],
  [0.22, -9],
  [0.26, -3],
  [0.3, 5],
  [0.36, 3],
  [0.42, 0],
  [0.46, -15],
  [0.5, 7],
  [0.54, -5],
  [0.58, 2.5],
  [0.62, 1],
  [0.66, 2],
  [0.7, -6],
  [0.74, -2],
  [0.78, 4],
  [0.84, 2],
  [0.9, -10],
  [0.94, 4.5],
  [0.98, -2],
  [1.02, 0.8],
  [1.08, 0],
  [1.15, 0],
];

validateKeys(BUST_SWAY_KEYS, { label: '胸の揺れ', duration: BUST_DURATION });

export const BUST_SWAY_MAX = Math.max(...BUST_SWAY_KEYS.map(([, px]) => px));
export const BUST_SWAY_MIN = Math.min(...BUST_SWAY_KEYS.map(([, px]) => px));

const EPSILON = 1e-9;

// 両端で速度0になる曲線（hopLift と同じ。等速で結ぶと折れ線に見えるため）。
function smoothstep(ratio) {
  return ratio * ratio * (3 - 2 * ratio);
}

function assertNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}は数値で指定してください。`);
  return value;
}

// キャンバスサイズの倍率（1280 なら 1）。0 や負の値は描けないので弾く。
function canvasRatio(canvasSize) {
  if (!Number.isFinite(canvasSize) || canvasSize <= 0) throw new Error('キャンバスサイズは正の数で指定してください。');
  return canvasSize / BUST_CANVAS_SIZE;
}

/**
 * 指定した時刻の、胸を動かす量（キャンバスpx、正＝上）。
 * @param {number} time モーション開始からの秒数
 * @param {{ canvasSize?: number }} [options]
 * @returns {number}
 */
export function bustSwayPx(time, { canvasSize = BUST_CANVAS_SIZE } = {}) {
  assertNumber(time, '時刻');
  if (!Number.isFinite(canvasSize) || canvasSize <= 0) throw new Error('キャンバスサイズは正の数で指定してください。');
  let value = BUST_SWAY_KEYS[BUST_SWAY_KEYS.length - 1][1];
  if (time <= 0) {
    value = BUST_SWAY_KEYS[0][1];
  } else if (time < BUST_DURATION) {
    for (let i = 0; i + 1 < BUST_SWAY_KEYS.length; i += 1) {
      const [t0, v0] = BUST_SWAY_KEYS[i];
      const [t1, v1] = BUST_SWAY_KEYS[i + 1];
      if (time < t0 || time > t1) continue;
      const ratio = t1 - t0 <= EPSILON ? 1 : (time - t0) / (t1 - t0);
      value = v0 + (v1 - v0) * smoothstep(ratio);
      break;
    }
  }
  return value * (canvasSize / BUST_CANVAS_SIZE);
}

/**
 * 重みの表を「横3本（または4本）の帯を縦にずらす」形に分解する。
 * 4×4 の格子（端の行は固定・内側の行を同じ量だけ動かす）は、縦方向には
 * 「上の帯が縮む・真ん中の帯がそのまま動く・下の帯が伸びる」と同じ形になる。
 * @param {[number, number][]} profile [y, 割合] の並び（y は昇順）
 * @param {number} amountPx 動かす量（キャンバスpx、正＝上）
 * @param {number} ratio キャンバスサイズの倍率
 * @returns {{ sy: number, sh: number, destTop: number, destHeight: number }[]}
 */
function bandsFromProfile(profile, amountPx, ratio) {
  const bands = [];
  for (let index = 0; index + 1 < profile.length; index += 1) {
    const [y0, w0] = profile[index];
    const [y1, w1] = profile[index + 1];
    // 各帯の「上端が動く量」と「下端が動く量」（正＝上）。
    const topMove = amountPx * w0;
    const bottomMove = amountPx * w1;
    bands.push({
      sy: y0 * ratio,
      sh: (y1 - y0) * ratio,
      destTop: (y0 - topMove) * ratio,
      destHeight: (y1 - y0 + topMove - bottomMove) * ratio,
    });
  }
  return bands;
}

/**
 * 胸のワープを「横3本の帯を縦にずらす」形に分解する（`DeformBust` の下見用）。
 * @param {number} amountPx 動かす量（キャンバスpx、正＝上）
 * @param {{ canvasSize?: number }} [options]
 * @returns {{ sy: number, sh: number, destTop: number, destHeight: number }[]} キャンバスpx
 */
export function bustChestBands(amountPx, { canvasSize = BUST_CANVAS_SIZE } = {}) {
  assertNumber(amountPx, '動かす量');
  const ratio = canvasRatio(canvasSize);
  return bandsFromProfile(BUST_CHEST_PROFILE, amountPx, ratio);
}

/**
 * 裾のワープを帯に分解する（`DeformHem` の下見用）。量は胸の 30%。
 * @param {number} amountPx 胸を動かす量（キャンバスpx、正＝上）
 * @param {{ canvasSize?: number }} [options]
 * @returns {{ sy: number, sh: number, destTop: number, destHeight: number }[]} キャンバスpx
 */
export function bustHemBands(amountPx, { canvasSize = BUST_CANVAS_SIZE } = {}) {
  assertNumber(amountPx, '動かす量');
  const ratio = canvasRatio(canvasSize);
  return bandsFromProfile(BUST_HEM_PROFILE, amountPx * BUST_HEM_FOLLOW, ratio);
}

/**
 * 胸と裾を合わせた帯（画面がそのまま描ける形。y の小さい順に連続している）。
 * 胸の帯は 280〜470、あいだの 470〜480 は動かない帯、裾の帯は 480〜680。
 * 画面は「帯を順に描く」ので、**動かない区間も1本の帯として返す**
 * （抜かすと、服の上に横1本の隙間が空く）。
 * @param {number} amountPx 胸を動かす量（キャンバスpx、正＝上）
 * @param {{ canvasSize?: number }} [options]
 * @returns {{ sy: number, sh: number, destTop: number, destHeight: number }[]} キャンバスpx
 */
export function bustWarpBands(amountPx, { canvasSize = BUST_CANVAS_SIZE } = {}) {
  assertNumber(amountPx, '動かす量');
  const ratio = canvasRatio(canvasSize);
  const gapTop = BUST_WARP_RECT.bottom * ratio;
  const gapBottom = BUST_HEM_RECT.top * ratio;
  const fixed = gapBottom > gapTop
    ? [{ sy: gapTop, sh: gapBottom - gapTop, destTop: gapTop, destHeight: gapBottom - gapTop }]
    : [];
  return [
    ...bandsFromProfile(BUST_CHEST_PROFILE, amountPx, ratio),
    ...fixed,
    ...bandsFromProfile(BUST_HEM_PROFILE, amountPx * BUST_HEM_FOLLOW, ratio),
  ];
}

/**
 * 裾が動く量（キャンバスpx、正＝上）。胸の 30%。
 * @param {number} amountPx 胸を動かす量
 * @param {{ canvasSize?: number }} [options]
 * @returns {number}
 */
export function bustHemPx(amountPx, { canvasSize = BUST_CANVAS_SIZE } = {}) {
  assertNumber(amountPx, '動かす量');
  return amountPx * BUST_HEM_FOLLOW * canvasRatio(canvasSize);
}

/**
 * 胸を覆う服の層（`Topwear` から `Neck` の手前まで）を、PSD の奥→手前の並びから求める。
 *
 * 胸のワープは「服ごと動かす」ものなので、上に羽織る服（例: `OverShirt`）を足したときは
 * `Topwear` の直後に入れておけば、同じ範囲として一緒に動く。腕の層は `Topwear` より
 * 奥にあるので範囲に入らない（腕は別のデフォーマで動かす）。
 * @param {string[]} layerNames PSD のレイヤー名（奥→手前）
 * @returns {{ start: number, end: number } | null} end は範囲に含めない。服が無ければ null
 */
export function bustGarmentSpan(layerNames) {
  if (!Array.isArray(layerNames)) throw new Error('レイヤー名の一覧を配列で指定してください。');
  const named = (name) => typeof name === 'string' ? name.trim() : '';
  const start = layerNames.findIndex((name) => named(name) === 'Topwear');
  if (start < 0) return null;
  const neck = layerNames.findIndex((name, index) => index > start && named(name) === 'Neck');
  return { start, end: neck >= 0 ? neck : layerNames.length };
}
