export {};

type Adjustment = { dx: number; dy: number; scale: number; rotation: number };
type PartName = 'open' | 'smile' | 'angry' | 'chin';
type Part = {
  sourceFile: string; asset: string; sourceRect: number[]; contentRect: number[];
  icc?: { present: boolean };
  initialTransform: { x: number; y: number; scale: number; rotation: number };
  adjustment: Adjustment;
};
type Alignment = {
  id: string; revision: number; revisionDir: string; updatedAt: string;
  body: { sourceFile: string; canvas: number[]; faceRect: number[]; mouthRect: number[]; layers: unknown[]; icc?: { present: boolean } };
  bodyValidation?: { ok: boolean };
  duplicateAudit?: { layers: string[]; identicalRgbaAndRect: boolean }[];
  parts: Record<PartName, Part>; previewMouth: string; chinEnabled: boolean;
};
type Session = { id: string; revision: number; bodyFile: string };

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => element<HTMLInputElement>(id);
const select = (id: string) => element<HTMLSelectElement>(id);
const original = element<HTMLCanvasElement>('original');
const edited = element<HTMLCanvasElement>('edited');
let config: Alignment | undefined;
let images: Record<string, HTMLImageElement> = {};
let dirty = false;
let busy = false;
let loadToken = 0;
const parts: PartName[] = ['open', 'smile', 'angry', 'chin'];

function status(message: string, error = false) {
  element('status').textContent = message;
  element('status').dataset.error = String(error);
}

function setBusy(value: boolean) {
  busy = value;
  for (const control of document.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLSelectElement>('button, input, select')) {
    control.disabled = value;
  }
}

async function api<T>(url: string, payload?: unknown): Promise<T> {
  const response = await fetch(url, payload === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '処理に失敗しました。');
  return data;
}

const endpoint = (id: string) => `/api/alignments/${encodeURIComponent(id)}`;
const imageUrl = (state: Alignment, file: string) => `${endpoint(state.id)}/image/${file}?revision=${state.revision}`;

async function refreshSessions(selected?: string) {
  const sessions = await api<Session[]>('/api/alignments');
  select('sessions').replaceChildren(new Option('保存データを選択', ''),
    ...sessions.map((session) => new Option(`${session.id} / 保存 ${session.revision}`, session.id)));
  if (selected) select('sessions').value = selected;
  return sessions;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('画像の読み込みに失敗しました。'));
    image.src = url;
  });
}

async function install(state: Alignment) {
  const token = ++loadToken;
  const names = ['reference', 'under-mouth', 'over-mouth', 'normal-mouth', ...parts];
  const loaded = await Promise.all(names.map((name) => loadImage(imageUrl(state,
    parts.includes(name as PartName) ? state.parts[name as PartName].asset : `${name}.png`))));
  if (token !== loadToken) return;
  config = state;
  element('export-result').hidden = true;
  images = Object.fromEntries(names.map((name, index) => [name, loaded[index]]));
  dirty = false;
  select('sessions').value = state.id;
  select('mouth').value = state.previewMouth;
  input('chin').checked = state.chinEnabled;
  element('workspace').hidden = false;
  element('source').textContent = `全身の原本：${state.body.sourceFile} / ${state.body.canvas.join(' × ')} px`;
  element('validation').textContent = state.bodyValidation?.ok
    ? `全身${state.body.layers.length}レイヤー：無加工再出力の一致検証済み。原本と追加素材の元RGB値を保持し、色変換は行いません。`
    : 'この保存データは無加工再出力の検証記録が未登録です。次回保存時に検証し、不一致なら停止します。';
  const duplicates = state.duplicateAudit?.filter((pair) => pair.identicalRgbaAndRect) || [];
  const profileEntries = [state.body, ...Object.values(state.parts)];
  const profileNote = profileEntries.every((entry) => entry.icc && !entry.icc.present)
    ? '全身・口・あごの5素材にICC埋め込みはありません。'
    : 'ICC情報は素材ごとの保存設定に記録します。';
  element('source-notes').textContent = `${duplicates.length ? `左右で同一のレイヤー：${duplicates.map((pair) => pair.layers.join(' / ')).join('、')}。今回は保持します。半透明部分は重ね描きで濃さが変わり、左右独立の変形にも影響し得ます。` : '左右重複の内容は検証記録に保存します。'} ${profileNote} 追加の目・眉素材は今回の対象外です。`;
  element('location').textContent = `保存先：.still2rig-psd/alignments/${state.id}/${state.revisionDir}/`;
  const comparison = imageUrl(state, `${state.revisionDir}/contact-sheet.jpg`);
  element<HTMLImageElement>('comparison').src = comparison;
  element<HTMLAnchorElement>('comparison-link').href = comparison;
  updateInputs();
  draw();
  status(`保存 ${state.revision} を読み込みました。初期配置・調整結果は確認用の下書きです。`);
}

function updateInputs() {
  if (!config) return;
  const part = config.parts[select('part').value as PartName];
  for (const key of ['dx', 'dy', 'scale', 'rotation'] as const) {
    input(key).value = String(Number((part.adjustment[key] * (key === 'scale' ? 100 : 1)).toFixed(6)));
    input(key).setCustomValidity('');
  }
  element('material').textContent = `素材：${part.sourceFile}`;
}

function crop(): [number, number, number] {
  if (!config) return [0, 0, 1];
  if (input('full').checked) {
    const edge = Math.max(...config.body.canvas);
    return [(config.body.canvas[0] - edge) / 2, (config.body.canvas[1] - edge) / 2, edge];
  }
  const [left, top, right, bottom] = config.body.faceRect;
  const edge = Math.max(right - left, bottom - top) + 60;
  return [(left + right - edge) / 2, (top + bottom - edge) / 2, edge];
}

function drawPart(ctx: CanvasRenderingContext2D, role: PartName) {
  if (!config) return;
  const part = config.parts[role];
  const initial = part.initialTransform, adjustment = part.adjustment;
  const [left, top, right, bottom] = part.contentRect;
  ctx.save();
  ctx.translate(initial.x + adjustment.dx, initial.y + adjustment.dy);
  ctx.rotate((initial.rotation + adjustment.rotation) * Math.PI / 180);
  ctx.scale(initial.scale * adjustment.scale, initial.scale * adjustment.scale);
  ctx.translate(-(left + right) / 2, -(top + bottom) / 2);
  ctx.drawImage(images[role], part.sourceRect[0], part.sourceRect[1]);
  ctx.restore();
}

function draw() {
  if (!config) return;
  const [left, top, edge] = crop();
  for (const canvas of [original, edited]) {
    const ctx = canvas.getContext('2d')!;
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(canvas.width / edge, canvas.height / edge);
    ctx.translate(-left, -top);
    if (canvas === original) {
      ctx.drawImage(images.reference, 0, 0);
    } else {
      ctx.drawImage(images['under-mouth'], 0, 0);
      if (config.previewMouth === 'normal') ctx.drawImage(images['normal-mouth'], 0, 0);
      if (config.chinEnabled) drawPart(ctx, 'chin');
      if (config.previewMouth !== 'normal') drawPart(ctx, config.previewMouth as PartName);
      ctx.drawImage(images['over-mouth'], 0, 0);
    }
  }
}

function changed() {
  dirty = true;
  status('未保存の変更があります。');
  draw();
}

async function run(action: () => Promise<void>) {
  if (busy) return;
  setBusy(true);
  try { await action(); }
  catch (error) { status(error instanceof Error ? error.message : '処理に失敗しました。', true); }
  finally { setBusy(false); }
}

element('create').addEventListener('click', () => void run(async () => {
  if (dirty && !window.confirm('未保存の調整値があります。新しく読み込みますか？')) return;
  status('PSDフォルダの全身・口・あごを読み込み、原本を保管しています…');
  const state = await api<Alignment>('/api/alignments', {});
  await refreshSessions(state.id);
  await install(state);
}));

select('sessions').addEventListener('change', () => void run(async () => {
  const id = select('sessions').value;
  if (!id) { select('sessions').value = config?.id || ''; return; }
  if (dirty && !window.confirm('未保存の調整値があります。保存データを切り替えますか？')) {
    select('sessions').value = config?.id || ''; return;
  }
  await install(await api<Alignment>(endpoint(id)));
}));

select('part').addEventListener('change', () => {
  if (!config) return;
  const role = select('part').value as PartName;
  if (role !== 'chin') { config.previewMouth = role; select('mouth').value = role; }
  updateInputs();
  changed();
});
for (const key of ['dx', 'dy', 'scale', 'rotation'] as const) {
  input(key).addEventListener('input', () => {
    if (!config) return;
    input(key).setCustomValidity('');
    if (input(key).value === '') { input(key).setCustomValidity('値を入力してください。'); return; }
    const value = Number(input(key).value) / (key === 'scale' ? 100 : 1);
    const limit = key === 'dx' ? config.body.canvas[0] * 2 : key === 'dy' ? config.body.canvas[1] * 2 : 180;
    if (!Number.isFinite(value) || (key === 'scale' ? value < 0.05 || value > 20 : Math.abs(value) > limit)) {
      input(key).setCustomValidity('調整値が範囲外です。');
      status('調整値が範囲外です。', true); return;
    }
    config.parts[select('part').value as PartName].adjustment[key] = value;
    changed();
  });
}
select('mouth').addEventListener('change', () => { if (config) { config.previewMouth = select('mouth').value; changed(); } });
input('chin').addEventListener('change', () => { if (config) { config.chinEnabled = input('chin').checked; changed(); } });
input('full').addEventListener('change', draw);
element('reset').addEventListener('click', () => {
  if (!config) return;
  config.parts[select('part').value as PartName].adjustment = { dx: 0, dy: 0, scale: 1, rotation: 0 };
  updateInputs(); changed();
});
element('reload').addEventListener('click', () => void run(async () => {
  if (config) await install(await api<Alignment>(endpoint(config.id)));
}));
element('save').addEventListener('click', () => {
  for (const key of ['dx', 'dy', 'scale', 'rotation']) {
    if (!input(key).checkValidity()) { input(key).reportValidity(); status('入力値を確認してください。', true); return; }
  }
  void run(async () => {
    if (!config) return;
    status('調整値と比較画像を新しい履歴へ保存しています…');
    const saved = await api<Alignment>(endpoint(config.id), { expectedRevision: config.revision,
      adjustments: Object.fromEntries(parts.map((role) => [role, config!.parts[role].adjustment])),
      previewMouth: config.previewMouth, chinEnabled: config.chinEnabled });
    await refreshSessions(saved.id);
    await install(saved);
    const item = document.createElement('li');
    item.textContent = `${saved.id} / 保存 ${saved.revision} / ${new Date(saved.updatedAt).toLocaleString('ja-JP')}`;
    element('history').prepend(item);
    status(`保存 ${saved.revision}：調整値・変換画像・比較画像を保存しました。`);
  });
});

element('export-psd').addEventListener('click', () => void run(async () => {
  if (!config) return;
  if (dirty) { status('変更を保存して比較画像を確認するか、保存値を再読込してから出力してください。', true); return; }
  status('保存済みの調整値で新規PSDを出力し、元レイヤーと初期表示を照合しています…');
  const result = await api<{ exportId: string; revision: number; layerCount: number; sha256: string }>(`${endpoint(config.id)}/exports`, {
    expectedRevision: config.revision,
  });
  const base = `${endpoint(config.id)}/exports/${encodeURIComponent(result.exportId)}`;
  element<HTMLAnchorElement>('export-download').href = `${base}/psd`;
  element<HTMLAnchorElement>('export-comparison').href = `${base}/contact-sheet.jpg`;
  element('export-status').textContent = `保存 ${result.revision} から${result.layerCount}レイヤーで新規出力しました。元レイヤー・非表示設定・初期表示の一致を確認済みです。`;
  element('export-result').hidden = false;
  status('新規PSDの出力と再読込検証が完了しました。');
}));

let drag: { x: number; y: number; dx: number; dy: number; role: PartName } | undefined;
edited.addEventListener('pointerdown', (event) => {
  if (!config || busy || event.button !== 0) return;
  const role = select('part').value as PartName;
  const part = config.parts[role];
  drag = { x: event.clientX, y: event.clientY, dx: part.adjustment.dx, dy: part.adjustment.dy, role };
  edited.setPointerCapture(event.pointerId);
  edited.focus();
});
edited.addEventListener('pointermove', (event) => {
  if (!drag || !config) return;
  const factor = crop()[2] / edited.getBoundingClientRect().width;
  const adjustment = config.parts[drag.role].adjustment;
  adjustment.dx = Math.max(-config.body.canvas[0] * 2, Math.min(config.body.canvas[0] * 2, drag.dx + (event.clientX - drag.x) * factor));
  adjustment.dy = Math.max(-config.body.canvas[1] * 2, Math.min(config.body.canvas[1] * 2, drag.dy + (event.clientY - drag.y) * factor));
  updateInputs(); changed();
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) edited.addEventListener(event, () => { drag = undefined; });
edited.addEventListener('keydown', (event) => {
  if (!config || busy || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const adjustment = config.parts[select('part').value as PartName].adjustment;
  const step = event.shiftKey ? 0.1 : 1;
  if (event.key === 'ArrowLeft') adjustment.dx -= step;
  if (event.key === 'ArrowRight') adjustment.dx += step;
  if (event.key === 'ArrowUp') adjustment.dy -= step;
  if (event.key === 'ArrowDown') adjustment.dy += step;
  updateInputs(); changed();
});
window.addEventListener('beforeunload', (event) => { if (dirty) event.preventDefault(); });

void run(async () => {
  const sessions = await refreshSessions();
  if (sessions.length) await install(await api<Alignment>(endpoint(sessions[0].id)));
  else status('「PSDフォルダから新しく読み込む」で位置合わせを開始できます。');
});
