// 「モデルの見た目」ページ。
// 完成した PSD を読み取り、レイヤーを重なり順に重ねて1枚の絵にする。
// そのうえで、アプリ側の上下のずらし（src/hopLift.mjs）を毎フレーム足し、
// ジャンプの持ち上げが正しく効いているかを確かめられるようにする。
// PSD2Live を起動しなくても、重なり順・不透明度・位置を目で見て確認できる。

import { HOP_DURATION, hopOffsetDisplayPx, hopOffsetPx } from '../../src/hopLift.mjs';
import { bustGarmentSpan, bustSwayPx, bustWarpBands } from '../../src/bustSway.mjs';

interface ModelLayer {
  index: number;
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  visible: boolean;
  opacity: number;
  url: string;
}

interface ModelSummary {
  id: string;
  label: string;
  width: number;
  height: number;
  layerCount: number;
  visibleLayerCount: number;
  hiddenLayerCount: number;
}

interface ModelDetail extends ModelSummary {
  layers: ModelLayer[];
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

// 描画用のコンテキストは、取れなかった時点で打ち切る（以降は非 null として扱う）。
function requireContext(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const found = target.getContext('2d');
  if (!found) throw new Error('この画面では描画できません。');
  return found;
}

const canvas = requireElement<HTMLCanvasElement>('#stage');
const context = requireContext(canvas);
// レイヤーを重ねた結果を置いておく画布。毎フレームの合成を避けるために1回だけ作る。
const composite = document.createElement('canvas');
const compositeContext = requireContext(composite);
// 胸の揺れ（予定）を見るときは、胸を覆う服だけを毎フレーム描き直す。
// そのため「服より後ろ」「服より前」を別々の画布にしておく（重なり順は変えない）。
// 上に羽織る服を足したときも同じようにまとめて動かせるよう、動かす層は
// 「Topwear から Neck の手前まで」の全部（＝服の層）を対象にする。
const belowCanvas = document.createElement('canvas');
const belowContext = requireContext(belowCanvas);
const aboveCanvas = document.createElement('canvas');
const aboveContext = requireContext(aboveCanvas);
let swayLayers: { layer: ModelLayer; image: HTMLImageElement }[] = [];

const selectNode = requireElement<HTMLSelectElement>('#model-select');
const playNode = requireElement<HTMLButtonElement>('#play');
const resetNode = requireElement<HTMLButtonElement>('#reset');
const liftNode = requireElement<HTMLInputElement>('#lift');
const timeNode = requireElement<HTMLInputElement>('#time');
const statusNode = requireElement<HTMLElement>('#status');
const emptyNode = requireElement<HTMLElement>('#empty');
const emptyLeadNode = requireElement<HTMLElement>('#empty-lead');
const panelNode = requireElement<HTMLElement>('#panel');
const stageWrap = requireElement<HTMLElement>('#stage-wrap');
const readTime = requireElement<HTMLElement>('#read-time');
const readOffset = requireElement<HTMLElement>('#read-offset');
const readScreen = requireElement<HTMLElement>('#read-screen');
const readMode = requireElement<HTMLElement>('#read-mode');
const bustNode = requireElement<HTMLInputElement>('#bust');
const bustGainNode = requireElement<HTMLInputElement>('#bust-gain');
const readBust = requireElement<HTMLElement>('#read-bust');
const setNote = requireElement<HTMLElement>('#set-note');

let models: ModelSummary[] = [];
let model: ModelDetail | null = null;
let time = 0;
let playing = false;
let lastStamp = 0;
// 読み込み中に別のモデルへ切り替えられたとき、古い結果で上書きしないための番号。
let pendingSelection = 0;

function signed(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}px`;
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

// 見えているレイヤーだけを、PSD の並び順（後ろ→前）に重ねる。
// 位置は画像側で切り詰めてあるので、元の位置へ置くだけでよい。
function buildComposite(target: ModelDetail, images: Map<number, HTMLImageElement>): void {
  composite.width = target.width;
  composite.height = target.height;
  compositeContext.clearRect(0, 0, composite.width, composite.height);
  for (const layer of target.layers) {
    const image = images.get(layer.index);
    if (!image) continue;
    compositeContext.globalAlpha = layer.opacity;
    compositeContext.drawImage(image, layer.left, layer.top, layer.width, layer.height);
  }
  compositeContext.globalAlpha = 1;

  // 胸の揺れを見るとき用に、服（Topwear〜Neck の手前）を境に前後へ分けて重ねておく。
  swayLayers = [];
  for (const target2 of [belowContext, aboveContext]) {
    target2.canvas.width = target.width;
    target2.canvas.height = target.height;
    target2.clearRect(0, 0, target.width, target.height);
  }
  const span = bustGarmentSpan(target.layers.map((layer) => layer.name));
  const startIndex = span ? span.start : -1;
  const endIndex = span ? span.end : -1;
  target.layers.forEach((layer, index) => {
    const image = images.get(layer.index);
    if (!image) return;
    if (index >= startIndex && index < endIndex) {
      swayLayers.push({ layer, image });
      return;
    }
    const destination = index < endIndex ? belowContext : aboveContext;
    destination.globalAlpha = layer.opacity;
    destination.drawImage(image, layer.left, layer.top, layer.width, layer.height);
  });
  belowContext.globalAlpha = 1;
  aboveContext.globalAlpha = 1;
  if (swayLayers.length === 0) {
    // 服が見つからないモデルでは、この下見は使えない。
    bustNode.checked = false;
    bustNode.disabled = true;
    bustGainNode.disabled = true;
  }
}

// 服の胸のあたりだけを上下にずらして描く（`DeformBust` の下見）。
// モデルのキャンバス座標で、横3本の帯をそれぞれ縦に伸縮させる。枠の外は動かさない。
function drawLayerSway(layer: ModelLayer, image: HTMLImageElement, amountPx: number): void {
  if (!model) return;
  const bands = bustWarpBands(amountPx, { canvasSize: model.width });
  // 前後の画布を貼るときに不透明度が漏れないよう、ここだけで切り替える。
  context.globalAlpha = layer.opacity;
  const last = bands[bands.length - 1];
  // 枠の外（画像の上端〜枠の上、枠の下〜画像の下端）はそのまま描く。
  const frameTop = bands[0].sy - layer.top;
  const frameBottom = last.sy + last.sh - layer.top;
  if (frameTop > 0) {
    context.drawImage(image, 0, 0, layer.width, frameTop, layer.left, layer.top, layer.width, frameTop);
  }
  if (frameBottom < layer.height) {
    context.drawImage(
      image,
      0,
      frameBottom,
      layer.width,
      layer.height - frameBottom,
      layer.left,
      layer.top + frameBottom,
      layer.width,
      layer.height - frameBottom,
    );
  }
  for (const band of bands) {
    const from = Math.max(0, band.sy - layer.top);
    const to = Math.min(layer.height, band.sy + band.sh - layer.top);
    if (to <= from) continue;
    // 帯の一部だけが画像に入るときは、行の比率で destination も詰める。
    const scale = band.destHeight / band.sh;
    const destTop = band.destTop + (from - (band.sy - layer.top)) * scale;
    context.drawImage(
      image,
      0,
      from,
      layer.width,
      to - from,
      layer.left,
      destTop,
      layer.width,
      (to - from) * scale,
    );
  }
  context.globalAlpha = 1;
}

function displayHeightCss(): number {
  return canvas.getBoundingClientRect().height;
}

function draw(): void {
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!model) return;

  // ずらしはアプリ側と同じ式で計算する（正＝上、y は下向きなので引く）。
  const offset = liftNode.checked ? hopOffsetPx(time, { canvasSize: model.width }) : 0;
  const displayHeight = displayHeightCss();
  const screenOffset = liftNode.checked && displayHeight > 0
    ? hopOffsetDisplayPx(time, { displayHeight, canvasSize: model.width })
    : 0;

  // 胸の揺れ（予定）の量。強さのつまみは 0〜120%（120% で 18px = 近似で確認した上限）。
  const sway = bustNode.checked && swayLayers.length > 0
    ? bustSwayPx(time, { canvasSize: model.width }) * (Number(bustGainNode.value) / 100)
    : 0;

  // 動かす前の位置を薄く残して、どれだけ持ち上がったかを見比べられるようにする。
  if (offset !== 0) {
    context.save();
    context.globalAlpha = 0.2;
    context.drawImage(composite, 0, 0);
    context.restore();
  }
  if (sway !== 0 && swayLayers.length > 0) {
    // 服だけを描き直し、前後はあらかじめ重ねた画布から貼る（重なり順は変えない）。
    context.save();
    context.translate(0, -offset);
    context.drawImage(belowCanvas, 0, 0);
    for (const entry of swayLayers) drawLayerSway(entry.layer, entry.image, sway);
    context.drawImage(aboveCanvas, 0, 0);
    context.restore();
  } else {
    context.drawImage(composite, 0, -offset);
  }

  readTime.textContent = `${time.toFixed(2)} 秒`;
  readOffset.textContent = `${signed(offset)}（キャンバス）`;
  readScreen.textContent = liftNode.checked ? signed(screenOffset) : 'ずらしていません';
  readBust.textContent = bustNode.checked
    ? (Math.round(sway) === 0 ? '0px' : `${signed(sway)}（${sway > 0 ? '上' : '下'}）`)
    : '見ていません';
  readMode.textContent = liftNode.checked
    ? 'いまの表示：アプリで持ち上げた見え方'
    : 'いまの表示：持ち上げていません';
  statusNode.textContent = `${model.label}：${time.toFixed(2)} 秒 / ${HOP_DURATION.toFixed(2)} 秒`;
  if (timeNode.value !== time.toFixed(2)) timeNode.value = time.toFixed(2);
}

function tick(stamp: number): void {
  if (!playing) return;
  const delta = lastStamp === 0 ? 0 : (stamp - lastStamp) / 1000;
  lastStamp = stamp;
  time += delta;
  if (time > HOP_DURATION) time = 0;
  draw();
  requestAnimationFrame(tick);
}

function stop(): void {
  playing = false;
  lastStamp = 0;
  playNode.textContent = '再生';
  playNode.setAttribute('aria-pressed', 'false');
}

function start(): void {
  if (!model) return;
  if (time >= HOP_DURATION) time = 0;
  playing = true;
  lastStamp = 0;
  playNode.textContent = '停止';
  playNode.setAttribute('aria-pressed', 'true');
  requestAnimationFrame(tick);
}

function loadImage(url: string, name: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`レイヤーの絵を読めませんでした（${name}）。`));
    image.src = url;
  });
}

function describeLayers(target: ModelDetail): string {
  const parts = [`${target.layerCount}枚のレイヤーのうち${target.visibleLayerCount}枚を重ねています。`];
  if (target.hiddenLayerCount > 0) parts.push(`非表示の${target.hiddenLayerCount}枚は重ねていません。`);
  parts.push(`（${target.width}×${target.height}）`);
  return parts.join('');
}

async function selectModel(id: string): Promise<void> {
  const token = ++pendingSelection;
  stop();
  statusNode.textContent = 'モデルの情報を読み込んでいます…';

  let detail: ModelDetail;
  try {
    const response = await fetch(`/api/model-preview/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`モデルを読めませんでした（${response.status}）。`);
    detail = (await response.json()) as ModelDetail;
  } catch (error) {
    if (token === pendingSelection) statusNode.textContent = message(error, 'モデルを読めませんでした。');
    return;
  }
  if (token !== pendingSelection) return;

  // 重ねないレイヤーの絵は取りに行かない（非表示のぶんだけ転送を減らす）。
  const visible = detail.layers.filter((layer) => layer.visible);
  const images = new Map<number, HTMLImageElement>();
  let loaded = 0;
  statusNode.textContent = `レイヤーを読み込んでいます…（0/${visible.length}）`;
  try {
    await Promise.all(visible.map(async (layer) => {
      const image = await loadImage(layer.url, layer.name);
      if (token !== pendingSelection) return;
      images.set(layer.index, image);
      loaded += 1;
      statusNode.textContent = `レイヤーを読み込んでいます…（${loaded}/${visible.length}）`;
    }));
  } catch (error) {
    if (token === pendingSelection) statusNode.textContent = message(error, 'レイヤーの絵を読めませんでした。');
    return;
  }
  if (token !== pendingSelection) return;

  model = detail;
  time = 0;
  buildComposite(detail, images);
  setControlsEnabled(true);
  canvas.width = detail.width;
  canvas.height = detail.height;
  canvas.style.aspectRatio = `${detail.width} / ${detail.height}`;
  timeNode.min = '0';
  timeNode.max = String(HOP_DURATION);
  timeNode.step = '0.01';
  timeNode.value = '0';
  setNote.textContent = describeLayers(detail);
  draw();
}

function setControlsEnabled(enabled: boolean): void {
  selectNode.disabled = !enabled;
  timeNode.disabled = !enabled;
  playNode.disabled = !enabled;
  resetNode.disabled = !enabled;
  liftNode.disabled = !enabled;
  // 胸の揺れの下見は、胸を覆う服があるモデルでだけ使える。
  bustNode.disabled = !enabled || swayLayers.length === 0;
  bustGainNode.disabled = bustNode.disabled || !bustNode.checked;
}

async function loadModels(): Promise<void> {
  const response = await fetch('/api/model-preview', { cache: 'no-store' });
  if (!response.ok) throw new Error(`モデルの一覧を読めませんでした（${response.status}）。`);
  const data = (await response.json()) as { items?: ModelSummary[] };
  models = data.items ?? [];
  selectNode.replaceChildren();
  for (const item of models) selectNode.append(new Option(`${item.label}（${item.layerCount}枚）`, item.id));
  const hasModel = models.length > 0;
  setControlsEnabled(hasModel);
  // 見るものが無いときに触れない設定だけを並べても意味がないので、案内だけを出す。
  panelNode.hidden = !hasModel;
  emptyNode.hidden = hasModel;
  stageWrap.hidden = !hasModel;
  if (!hasModel) {
    statusNode.textContent = '見られるモデルがありません。';
    return;
  }
  selectNode.value = models[0].id;
  await selectModel(models[0].id);
}

playNode.addEventListener('click', () => {
  if (playing) stop();
  else start();
});
resetNode.addEventListener('click', () => {
  stop();
  time = 0;
  draw();
});
liftNode.addEventListener('change', () => draw());
bustNode.addEventListener('change', () => {
  bustGainNode.disabled = !bustNode.checked;
  draw();
});
bustGainNode.addEventListener('input', () => draw());
timeNode.addEventListener('input', () => {
  stop();
  time = Number(timeNode.value);
  draw();
});
selectNode.addEventListener('change', () => {
  time = 0;
  void selectModel(selectNode.value);
});
window.addEventListener('resize', () => draw());

void loadModels().catch((error: unknown) => {
  // 一覧の読み込み自体が失敗したときは、案内の見出しを残したまま理由を差し替える。
  emptyLeadNode.textContent = message(error, 'モデルの一覧を読み込めませんでした。');
  panelNode.hidden = true;
  emptyNode.hidden = false;
  stageWrap.hidden = true;
});
