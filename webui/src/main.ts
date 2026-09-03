// WebUI のエントリポイント。生成済み PSD の一覧と選択を担い、
// レイヤー編集（initLayerEditor）を初期化する。Live2D 命名 PSD の確認は
// レイヤー編集パネル（必須レイヤー・順序・ポーズ分割）が担当する。

import { initLayerEditor } from './layerEditor';

interface GeneratedPsd {
  id: string;
  name: string;
  url: string;
  createdAt: string;
  state?: string;
  productionReady?: boolean | null;
  bytes?: number;
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

const statusNode = requireElement<HTMLElement>('#status');
const phaseNode = requireElement<HTMLElement>('#phase');
const detailNode = requireElement<HTMLElement>('#detail');
const progressNode = requireElement<HTMLElement>('#progress');
const modelNode = requireElement<HTMLElement>('#model-name');
const select = requireElement<HTMLSelectElement>('#generated-psd-select');
const refreshButton = requireElement<HTMLButtonElement>('#generated-psd-refresh');
const noteNode = requireElement<HTMLElement>('#generated-psd-note');

function setProgress(fraction: number): void {
  progressNode.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

function readinessLabel(item: GeneratedPsd): string {
  if (item.productionReady === true) return 'レイヤー構造確認済み';
  if (item.productionReady === false) return '要確認';
  return '';
}

function generatedPsdLabel(item: GeneratedPsd): string {
  const readiness = readinessLabel(item);
  return readiness ? `${item.name} · ${readiness}` : item.name;
}

function noteFor(items: GeneratedPsd[]): string {
  if (items.length === 0) return '生成済みPSDはありません。CLI の finalize で PSD を生成してください。';
  return `${items.length}件の生成済みPSDを確認できます（Live2D レイヤー構成を表示）。`;
}

async function refreshGeneratedPsdList(autoLoad = false): Promise<void> {
  refreshButton.disabled = true;
  noteNode.textContent = '生成済みPSDを検索しています…';
  try {
    const response = await fetch('/api/jobs', { cache: 'no-store' });
    if (!response.ok) throw new Error(`PSD一覧を取得できませんでした（${response.status}）。`);
    const data = (await response.json()) as { items: GeneratedPsd[] };
    const items = data.items ?? [];
    select.replaceChildren(new Option('生成済みPSDを選んでください', ''));
    for (const item of items) {
      select.append(new Option(generatedPsdLabel(item), item.id));
    }
    select.disabled = items.length === 0;
    noteNode.textContent = noteFor(items);
    if (autoLoad && items.length > 0) {
      select.value = items[0].id;
      applySelection(items[0]);
      select.dispatchEvent(new Event('change'));
    }
  } catch (error) {
    noteNode.textContent = error instanceof Error ? error.message : 'PSD一覧を取得できませんでした。';
    statusNode.textContent = '読込エラー';
    phaseNode.textContent = '生成済みPSDを取得できませんでした';
    detailNode.textContent = '開発サーバー（npm run preview）の起動を確認してください。';
    document.body.dataset.fileLoadState = 'error';
  } finally {
    refreshButton.disabled = false;
  }
}

function applySelection(item: GeneratedPsd): void {
  modelNode.textContent = item.name;
  statusNode.textContent = '読込中';
  phaseNode.textContent = 'PSDを読み込み中';
  detailNode.textContent = `${item.name} のレイヤー情報を取得しています。`;
  setProgress(0.4);
  document.body.dataset.fileLoadState = 'loading';
}

async function installEventListeners(): Promise<void> {
  select.addEventListener('change', () => {
    const selected = select.options[select.selectedIndex];
    if (!selected?.value) {
      modelNode.textContent = 'PSD未選択';
      statusNode.textContent = '待機中';
      phaseNode.textContent = 'PSDを選択してください';
      detailNode.textContent = '生成済みPSDを選ぶと、レイヤー構成とポーズ分割を確認できます。';
      document.body.dataset.fileLoadState = 'waiting';
      return;
    }
    const item = { id: selected.value, name: selected.textContent ?? selected.value } as GeneratedPsd;
    applySelection(item);
    // レイヤー一覧の読み込みは initLayerEditor 側の change リスナーが行う。
  });
  refreshButton.addEventListener('click', () => {
    void refreshGeneratedPsdList();
  });
}

async function run(): Promise<void> {
  installEventListeners().catch(() => {});
  initLayerEditor();
  await refreshGeneratedPsdList(true);
}

void run();
