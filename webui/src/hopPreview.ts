// 「動きの確認」ページ。
// PSD2Live で書き出した「モデルの中の動きだけ」のフレームに、アプリ側の
// 上下のずらし（src/hopLift.mjs）を毎フレーム足して描く。
// ずらしを切るとモデルの中の動きだけになるので、跳ね方の違いを比べられる。

import { HOP_CANVAS_SIZE, hopAirPx, hopOffsetDisplayPx, hopOffsetPx } from '../../src/hopLift.mjs';

interface PreviewFrame {
  time: number;
  name: string;
  url: string;
  offsetPx: number;
  airPx: number;
}

interface PreviewSet {
  id: string;
  label: string;
  motion: string;
  note: string;
  duration: number;
  modelCanvasSize: number;
  image: { width: number; height: number };
  imagePxPerCanvasPx: number;
  floorImageY: number | null;
  frames: PreviewFrame[];
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

const canvas = requireElement<HTMLCanvasElement>('#stage');

// 描画用のコンテキストは、取れなかった時点で打ち切る（以降は非 null として扱う）。
function requireContext(target: HTMLCanvasElement): CanvasRenderingContext2D {
  const found = target.getContext('2d');
  if (!found) throw new Error('この画面では描画できません。');
  return found;
}

const context = requireContext(canvas);

const selectNode = requireElement<HTMLSelectElement>('#preview-set');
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
const readAir = requireElement<HTMLElement>('#read-air');
const readOffset = requireElement<HTMLElement>('#read-offset');
const readMode = requireElement<HTMLElement>('#read-mode');
const setNote = requireElement<HTMLElement>('#set-note');

let sets: PreviewSet[] = [];
let set: PreviewSet | null = null;
let images: HTMLImageElement[] = [];
let time = 0;
let playing = false;
let lastStamp = 0;

function signed(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}px`;
}

function nearestIndex(target: number): number {
  if (!set) return 0;
  let best = 0;
  let bestGap = Infinity;
  set.frames.forEach((frame, index) => {
    const gap = Math.abs(frame.time - target);
    if (gap < bestGap) {
      bestGap = gap;
      best = index;
    }
  });
  return best;
}

// 画像1px が画面で何px になるか。これを使って「モデルのキャンバス高さが
// 画面上で何px か」を出し、ずらし量を表示px に直す。
function cssPixelsPerImagePixel(): number {
  const box = canvas.getBoundingClientRect();
  return canvas.height > 0 ? box.height / canvas.height : 0;
}

function displayHeightCss(): number {
  if (!set) return 0;
  return HOP_CANVAS_SIZE * set.imagePxPerCanvasPx * cssPixelsPerImagePixel();
}

function draw(): void {
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (!set) return;
  const index = nearestIndex(time);
  const frame = set.frames[index];
  const image = images[index];
  const cssPerImage = cssPixelsPerImagePixel();
  const displayHeight = displayHeightCss();
  // ずらしはアプリ側と同じ式（hopOffsetDisplayPx）で計算し、画面px を画像px に戻して描く。
  const offsetCss = liftNode.checked && displayHeight > 0 ? hopOffsetDisplayPx(time, { displayHeight }) : 0;
  const offsetImage = cssPerImage > 0 ? offsetCss / cssPerImage : 0;

  if (set.floorImageY !== null) {
    context.save();
    context.strokeStyle = '#8fa2b8';
    context.lineWidth = 2;
    context.setLineDash([12, 9]);
    context.beginPath();
    context.moveTo(0, Math.round(set.floorImageY) + 0.5);
    context.lineTo(canvas.width, Math.round(set.floorImageY) + 0.5);
    context.stroke();
    context.restore();
  }
  if (image) context.drawImage(image, 0, -offsetImage);

  const air = hopAirPx(time);
  const offset = hopOffsetPx(time);
  const scale = set.modelCanvasSize > 0 ? displayHeight / set.modelCanvasSize : 0;
  readTime.textContent = `${time.toFixed(2)} 秒`;
  readAir.textContent = `${Math.round(air)}px（画面 ${Math.round(air * scale)}px）`;
  readOffset.textContent = liftNode.checked
    ? `${signed(offset)}（画面 ${signed(offset * scale)}）`
    : '0px（ずらしていません）';
  readMode.textContent = liftNode.checked
    ? 'いまの表示：アプリで持ち上げた見え方'
    : 'いまの表示：モデルの中の動きだけ';

  if (timeNode.value !== String(time)) timeNode.value = String(time);
  statusNode.textContent = frame
    ? `${set.label}：${time.toFixed(2)} 秒 / ${set.duration.toFixed(2)} 秒`
    : set.label;
}

function tick(stamp: number): void {
  if (!playing || !set) return;
  const delta = lastStamp === 0 ? 0 : (stamp - lastStamp) / 1000;
  lastStamp = stamp;
  time += delta;
  if (time > set.duration) time = 0;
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
  if (!set) return;
  if (time >= set.duration) time = 0;
  playing = true;
  lastStamp = 0;
  playNode.textContent = '停止';
  playNode.setAttribute('aria-pressed', 'true');
  requestAnimationFrame(tick);
}

async function loadImages(target: PreviewSet): Promise<HTMLImageElement[]> {
  return Promise.all(target.frames.map((frame) => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`フレーム画像を読めませんでした（${frame.name}）。`));
    image.src = frame.url;
  })));
}

async function selectSet(id: string): Promise<void> {
  const next = sets.find((candidate) => candidate.id === id) ?? null;
  if (!next) return;
  stop();
  statusNode.textContent = 'フレーム画像を読み込んでいます…';
  try {
    images = await loadImages(next);
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : 'フレーム画像を読めませんでした。';
    return;
  }
  set = next;
  time = 0;
  canvas.width = next.image.width;
  canvas.height = next.image.height;
  canvas.style.aspectRatio = `${next.image.width} / ${next.image.height}`;
  timeNode.min = '0';
  timeNode.max = String(next.duration);
  timeNode.step = '0.01';
  timeNode.value = '0';
  setNote.textContent = `${next.frames.length}コマの絵を順番に表示しています。点線が床で、足元とのすき間が浮いている高さです。`;
  draw();
}

function setControlsEnabled(enabled: boolean): void {
  selectNode.disabled = !enabled;
  timeNode.disabled = !enabled;
  playNode.disabled = !enabled;
  resetNode.disabled = !enabled;
  liftNode.disabled = !enabled;
}

async function loadSets(): Promise<void> {
  const response = await fetch('/api/hop-preview', { cache: 'no-store' });
  if (!response.ok) throw new Error(`確認用の画像が読めませんでした（${response.status}）。`);
  const data = (await response.json()) as { items?: PreviewSet[] };
  sets = data.items ?? [];
  selectNode.replaceChildren();
  for (const item of sets) selectNode.append(new Option(`${item.label}（${item.frames.length}コマ）`, item.id));
  const hasSet = sets.length > 0;
  setControlsEnabled(hasSet);
  // 絵が無いときに触れない設定だけを並べても意味がないので、案内だけを出す。
  panelNode.hidden = !hasSet;
  emptyNode.hidden = hasSet;
  stageWrap.hidden = !hasSet;
  if (!hasSet) {
    statusNode.textContent = '確認できる動きがありません。';
    return;
  }
  await selectSet(sets[0].id);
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
timeNode.addEventListener('input', () => {
  stop();
  time = Number(timeNode.value);
  draw();
});
selectNode.addEventListener('change', () => {
  void selectSet(selectNode.value);
});
window.addEventListener('resize', () => draw());

void loadSets().catch((error: unknown) => {
  // 一覧の読み込み自体が失敗したときは、案内の見出しを残したまま理由を差し替える。
  emptyLeadNode.textContent = error instanceof Error ? error.message : '確認用の画像を読み込めませんでした。';
  panelNode.hidden = true;
  emptyNode.hidden = false;
  stageWrap.hidden = true;
});
