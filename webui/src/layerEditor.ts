// 生成済み PSD のレイヤー編集（表示/非表示・順序変更・単独表示・必須チェック・
// 元画像比較・再生成）を担当する。書き込みはローカル開発サーバーの API
// （/api/jobs/...）を通して layer-edits.json と PSD 再生成へ反映される。

interface LayerInfo {
  target: string;
  source: string;
  visible: boolean;
}

interface LayerList {
  schemaVersion: number;
  contractName: string;
  required: string[];
  layers: LayerInfo[];
}

interface RebuildResult {
  layerOrder: string[];
  productionReady: boolean;
  sha256: string;
}

function jobIdFromPsdValue(value: string): string | null {
  // select の value は jobsRoot からの相対パスを base64url 化した PSD id。
  // 例: "qa-generated-preview/output/qa-generated-preview.psd" -> "qa-generated-preview"
  try {
    const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    const first = decoded.split(/[\\/]/)[0] ?? '';
    return /^[a-z0-9][a-z0-9._-]{0,79}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  return response.json() as Promise<T>;
}

export function initLayerEditor(): void {
  const select = document.querySelector<HTMLSelectElement>('#generated-psd-select')!;
  const list = document.querySelector<HTMLUListElement>('#layer-list')!;
  const requiredNode = document.querySelector<HTMLElement>('#layer-required')!;
  const rebuildButton = document.querySelector<HTMLButtonElement>('#layer-rebuild')!;
  const compareToggle = document.querySelector<HTMLButtonElement>('#layer-compare-toggle')!;
  const soloReset = document.querySelector<HTMLButtonElement>('#layer-solo-reset')!;
  const canvas = document.querySelector<HTMLCanvasElement>('#rig-canvas')!;
  const sourceCompare = document.querySelector<HTMLImageElement>('#source-compare')!;

  let currentJob: string | null = null;
  let layers: LayerInfo[] = [];
  let required: string[] = [];
  let soloTarget: string | null = null;

  async function loadLayers(jobId: string): Promise<void> {
    currentJob = jobId;
    soloTarget = null;
    soloReset.setAttribute('aria-pressed', 'false');
    requiredNode.textContent = 'レイヤー情報を読み込んでいます…';
    requiredNode.classList.remove('ok');
    list.replaceChildren();
    setCompare(false);
    try {
      const data = await fetchJson<LayerList>(`/api/jobs/${encodeURIComponent(jobId)}/layers`);
      layers = data.layers;
      required = data.required;
      renderRequired();
      renderList();
    } catch (error) {
      requiredNode.textContent = error instanceof Error ? error.message : 'レイヤー情報を読み込めませんでした';
    }
  }

  function renderRequired(): void {
    const present = required.filter((target) => layers.some((layer) => layer.target === target));
    const missing = required.filter((target) => !present.includes(target));
    const hidden = required.filter((target) => layers.some((layer) => layer.target === target && !layer.visible));
    if (missing.length === 0 && hidden.length === 0) {
      requiredNode.textContent = `必須レイヤーはすべて揃っています（${present.length}層）`;
      requiredNode.classList.add('ok');
    } else {
      const parts: string[] = [];
      if (missing.length) parts.push(`不足: ${missing.join(', ')}`);
      if (hidden.length) parts.push(`非表示: ${hidden.join(', ')}`);
      requiredNode.textContent = parts.join(' ・ ');
      requiredNode.classList.remove('ok');
    }
  }

  function renderList(): void {
    list.replaceChildren();
    for (let index = 0; index < layers.length; index += 1) {
      const layer = layers[index];
      const item = document.createElement('li');
      item.className = 'layer-item';
      item.dataset.visible = String(layer.visible);
      item.dataset.solo = String(soloTarget === layer.target);

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = layer.visible;
      checkbox.setAttribute('aria-label', `${layer.target} の表示`);
      checkbox.addEventListener('change', () => {
        void setVisibility(layer.target, checkbox.checked);
      });
      item.append(checkbox);

      const name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = layer.target;
      const source = document.createElement('span');
      source.className = 'layer-target';
      source.textContent = layer.source;
      name.append(source);
      item.append(name);

      const up = document.createElement('button');
      up.type = 'button';
      up.className = 'layer-move';
      up.textContent = '▲';
      up.disabled = index === 0;
      up.setAttribute('aria-label', `${layer.target} を上へ`);
      up.addEventListener('click', () => void moveLayer(index, -1));
      item.append(up);

      const down = document.createElement('button');
      down.type = 'button';
      down.className = 'layer-move';
      down.textContent = '▼';
      down.disabled = index === layers.length - 1;
      down.setAttribute('aria-label', `${layer.target} を下へ`);
      down.addEventListener('click', () => void moveLayer(index, 1));
      item.append(down);

      item.addEventListener('dblclick', () => {
        soloTarget = soloTarget === layer.target ? null : layer.target;
        renderList();
      });
      list.append(item);
    }
  }

  async function setVisibility(target: string, visible: boolean): Promise<void> {
    if (!currentJob) return;
    try {
      const data = await fetchJson<LayerList>(`/api/jobs/${encodeURIComponent(currentJob)}/layers/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target, visible }),
      });
      layers = data.layers;
      required = data.required;
      renderRequired();
      renderList();
    } catch {
      renderList();
    }
  }

  async function moveLayer(index: number, delta: number): Promise<void> {
    if (!currentJob) return;
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= layers.length) return;
    const next = layers.map((layer) => layer.target);
    [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
    try {
      const data = await fetchJson<LayerList>(`/api/jobs/${encodeURIComponent(currentJob)}/layers/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: next }),
      });
      layers = data.layers;
      required = data.required;
      renderRequired();
      renderList();
    } catch {
      renderList();
    }
  }

  function setCompare(enabled: boolean): void {
    compareToggle.setAttribute('aria-pressed', String(enabled));
    canvas.hidden = enabled;
    sourceCompare.hidden = !enabled;
  }

  rebuildButton.addEventListener('click', async () => {
    if (!currentJob) return;
    rebuildButton.disabled = true;
    requiredNode.classList.remove('ok');
    requiredNode.textContent = 'PSDを再生成しています…';
    try {
      const result = await fetchJson<RebuildResult>(`/api/jobs/${encodeURIComponent(currentJob)}/rebuild`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      requiredNode.textContent = `PSDを再生成しました（${result.layerOrder.length}層・${result.productionReady ? '構造OK' : '要確認'}）`;
      requiredNode.classList.toggle('ok', result.productionReady);
    } catch (error) {
      requiredNode.textContent = error instanceof Error ? error.message : '再生成に失敗しました';
    } finally {
      rebuildButton.disabled = false;
    }
  });

  compareToggle.addEventListener('click', () => {
    if (!currentJob) return;
    const enabled = compareToggle.getAttribute('aria-pressed') !== 'true';
    setCompare(enabled);
    if (enabled && sourceCompare) {
      sourceCompare.src = `/api/jobs/${encodeURIComponent(currentJob)}/source`;
    }
  });

  soloReset.addEventListener('click', () => {
    soloTarget = null;
    renderList();
  });

  select.addEventListener('change', () => {
    const jobId = jobIdFromPsdValue(select.value);
    if (jobId) void loadLayers(jobId);
  });
}
