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
  requiredIssues?: RequiredIssue[];
  layers: LayerInfo[];
}

interface RequiredIssue {
  target: string;
  issue: 'missing' | 'empty' | 'unexpected-missing';
  source: string | null;
}

interface RebuildResult {
  layerOrder: string[];
  productionReady: boolean;
  sha256: string;
}

type PoseQuality = 'accepted' | 'low-confidence' | 'ambiguous' | 'unavailable';
type ArmChoice = 'coarse' | 'subdivided';
// Arm / Leg 共通の肢。WebUI は resolveLimbEffective の結果を使って
// ArmL/ArmR/LegL/LegR を同じ切替 UI で扱う。
type LimbKey = 'ArmL' | 'ArmR' | 'LegL' | 'LegR';

interface PoseCandidate {
  target: string;
  part: string;
  parent: string | null;
  quality: PoseQuality;
  characterSide: string;
  imageSide: string;
  pixels: number;
}

interface ArmEffective {
  state: 'coarse' | 'subdivided';
  source: string | null;
}

type ArmEffectiveMap = Partial<Record<LimbKey, ArmEffective>>;

interface PoseData {
  rig: { candidates?: PoseCandidate[] } | null;
  landmarks: unknown;
  overrides: Partial<Record<LimbKey, ArmChoice>>;
  effective: ArmEffectiveMap;
}

interface PoseChoiceResponse {
  overrides: PoseData['overrides'];
  refused: string[];
}

const POSE_QUALITY_LABEL: Record<PoseQuality, string> = {
  accepted: '採用',
  'low-confidence': '低信頼',
  ambiguous: '判定不能',
  unavailable: '利用不可',
};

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
  const warningsNode = document.querySelector<HTMLElement>('#layer-warnings')!;
  const rebuildButton = document.querySelector<HTMLButtonElement>('#layer-rebuild')!;
  const compareToggle = document.querySelector<HTMLButtonElement>('#layer-compare-toggle')!;
  const soloReset = document.querySelector<HTMLButtonElement>('#layer-solo-reset')!;
  const canvas = document.querySelector<HTMLCanvasElement>('#rig-canvas')!;
  const sourceCompare = document.querySelector<HTMLImageElement>('#source-compare')!;

  let currentJob: string | null = null;
  let layers: LayerInfo[] = [];
  let required: string[] = [];
  let requiredIssues: RequiredIssue[] = [];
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
      requiredIssues = data.requiredIssues ?? [];
      renderRequired();
      renderWarnings();
      renderList();
      void loadPose(jobId);
    } catch (error) {
      requiredNode.textContent = error instanceof Error ? error.message : 'レイヤー情報を読み込めませんでした';
      warningsNode.replaceChildren();
    }
  }

  // ---- pose split panel ----
  const poseBody = document.querySelector<HTMLElement>('#pose-body')!;
  let poseOverrides: PoseData['overrides'] = {};

  function candidateByPart(side: 'L' | 'R', rig: PoseData['rig']) {
    const map = new Map<string, PoseCandidate>();
    for (const c of rig?.candidates ?? []) map.set(c.target, c);
    return (part: string) => map.get(`${part}_${side}`);
  }

  function layerImageUrl(fileName: string): string {
    if (!currentJob) return '';
    return `/api/jobs/${encodeURIComponent(currentJob)}/layer-image/${encodeURIComponent(fileName)}`;
  }

  function openOverlay(src: string, label: string): void {
    const overlay = document.createElement('div');
    overlay.className = 'pose-overlay';
    const img = document.createElement('img');
    img.src = src;
    img.alt = label;
    const caption = document.createElement('p');
    caption.textContent = label;
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '閉じる';
    close.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) overlay.remove();
    });
    overlay.append(img, caption, close);
    document.body.append(overlay);
  }

  /** 閲覧専用サムネイル。active はサーバーが返す effective に基づく。 */
  function makeThumb(fileName: string, label: string, active: boolean): HTMLElement {
    const figure = document.createElement('figure');
    figure.className = `pose-thumb${active ? ' active' : ''}`;
    const img = document.createElement('img');
    img.src = layerImageUrl(fileName);
    img.alt = label;
    img.loading = 'lazy';
    img.addEventListener('click', () => openOverlay(layerImageUrl(fileName), label));
    const caption = document.createElement('figcaption');
    caption.textContent = label;
    figure.append(img, caption);
    return figure;
  }

  function makeNoImage(label: string): HTMLElement {
    const figure = document.createElement('figure');
    figure.className = 'pose-thumb pose-thumb-empty';
    const caption = document.createElement('figcaption');
    caption.textContent = `${label}: 候補なし`;
    figure.append(caption);
    return figure;
  }

  async function loadPose(jobId: string): Promise<void> {
    poseBody.replaceChildren();
    poseBody.textContent = 'ポーズ情報を読み込んでいます…';
    try {
      const data = await fetchJson<PoseData>(`/api/jobs/${encodeURIComponent(jobId)}/pose`);
      poseOverrides = data.overrides ?? {};
      renderPose(data);
    } catch {
      poseBody.textContent = 'この PSD にはポーズ分割情報がありません。';
    }
  }

  function renderPose(data: PoseData): void {
    poseBody.replaceChildren();
    const rig = data.rig;
    if (!rig?.candidates?.length) {
      const p = document.createElement('p');
      p.textContent = 'この PSD にはポーズ分割情報がありません（finalize でポーズ分割が実行されませんでした）。';
      poseBody.append(p);
      return;
    }
    const hint = document.createElement('p');
    hint.textContent = '腕と脚は、細分化レイヤーと元の1枚レイヤーを切り替えられます。';
    poseBody.append(hint);

    for (const side of ['L', 'R'] as const) {
      const arm = `Arm${side}` as const;
      const byPart = candidateByPart(side, rig);
      const parts: Array<[string, PoseCandidate | undefined]> = [
        ['上腕', byPart('UpperArm')],
        ['前腕', byPart('Forearm')],
        ['手', byPart('Hand')],
      ];
      if (!parts.some(([, c]) => c)) continue;
      const subdividedAvailable = parts.every(([, c]) => c?.quality === 'accepted');
      const override = poseOverrides[arm];

      const row = document.createElement('div');
      row.className = 'pose-arm-row';
      const head = document.createElement('div');
      head.className = 'pose-arm-head';
      const name = document.createElement('span');
      name.className = 'pose-arm-name';
      name.textContent = `Arm${side}（キャラクター本人の${side === 'L' ? '左' : '右'}腕）`;
      head.append(name);
      const autoBadge = document.createElement('span');
      autoBadge.className = 'pose-badge auto';
      const effectiveSubdivided = subdividedAvailable && override !== 'coarse';
      autoBadge.textContent = override === 'coarse'
        ? '手動: 粗い Arm'
        : override === 'subdivided'
          ? '手動: 細分化'
          : effectiveSubdivided ? '自動: 細分化' : '自動: 粗い Arm';
      head.append(autoBadge);
      row.append(head);

      for (const [label, c] of parts) {
        const badge = document.createElement('span');
        badge.className = `pose-badge ${c?.quality ?? 'unavailable'}`;
        badge.textContent = `${label}: ${c ? POSE_QUALITY_LABEL[c.quality] : '候補なし'}`;
        row.append(badge);
      }

      // candidate プレビュー（閲覧専用）。active はサーバーが返す effective。
      const thumbs = document.createElement('div');
      thumbs.className = 'pose-thumbs';
      const eff = data.effective?.[arm];
      const isCoarse = eff?.state === 'coarse';
      if (eff?.source) {
        const wholeArm = eff.source === 'handwear.png';
        thumbs.append(makeThumb(eff.source, wholeArm ? '元 Arm 全体' : `${arm} 元画像`, isCoarse));
      }
      for (const [partLabel, c] of parts) {
        if (c && c.quality === 'accepted') {
          thumbs.append(makeThumb(`${c.target}.png`, partLabel, eff?.state === 'subdivided'));
        } else {
          thumbs.append(makeNoImage(partLabel));
        }
      }
      row.append(thumbs);

      const choice = document.createElement('div');
      choice.className = 'pose-choice';
      const mkRadio = (value: ArmChoice, text: string) => {
        const lab = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = `pose-arm-${side}`;
        input.value = value;
        if (value === 'subdivided' && !subdividedAvailable) input.disabled = true;
        input.checked = override === value;
        input.addEventListener('change', () => {
          if (input.checked) void setArmChoice(arm, value);
        });
        const span = document.createElement('span');
        span.textContent = text;
        lab.append(input, span);
        choice.append(lab);
      };
      mkRadio('subdivided', '細分化を使う');
      mkRadio('coarse', '元の Arm を使う');
      const autoButton = document.createElement('button');
      autoButton.type = 'button';
      autoButton.textContent = '自動に戻す';
      autoButton.disabled = override === undefined;
      autoButton.addEventListener('click', () => void setArmChoice(arm, null));
      choice.append(autoButton);
      row.append(choice);

      if (!subdividedAvailable) {
        const note = document.createElement('div');
        note.className = 'pose-arm-note';
        note.textContent = '細分化候補が揃っていないため「細分化を使う」は選べません。粗い Arm を維持します。';
        row.append(note);
      }
      poseBody.append(row);
    }

    // 脚も Arm と同じ思想の切替 UI。Arm は上腕/前腕/手の3つ accepted が必要だが、
    // 脚は「太もも+すね」が accepted なら細分化を利用できる（足は靴が無い場合も
    // あるため任意）。細分化できない側は粗い脚（legwear 由来の LegL/LegR）を使う。
    for (const side of ['L', 'R'] as const) {
      const leg = `Leg${side}` as const;
      const byPart = candidateByPart(side, rig);
      const partDefs: Array<{ part: string; label: string; c: PoseCandidate | undefined }> = [
        { part: 'Thigh', label: '太もも', c: byPart('Thigh') },
        { part: 'LowerLeg', label: 'すね', c: byPart('LowerLeg') },
        { part: 'Foot', label: '足', c: byPart('Foot') },
      ];
      if (!partDefs.some((d) => d.c)) continue;
      const subdividedAvailable =
        byPart('Thigh')?.quality === 'accepted' && byPart('LowerLeg')?.quality === 'accepted';
      const override = poseOverrides[leg];

      const row = document.createElement('div');
      row.className = 'pose-arm-row';
      const head = document.createElement('div');
      head.className = 'pose-arm-head';
      const name = document.createElement('span');
      name.className = 'pose-arm-name';
      name.textContent = `Leg${side}（キャラクター本人の${side === 'L' ? '左' : '右'}脚）`;
      head.append(name);
      const autoBadge = document.createElement('span');
      autoBadge.className = 'pose-badge auto';
      const effectiveSubdivided = subdividedAvailable && override !== 'coarse';
      autoBadge.textContent = override === 'coarse'
        ? '手動: 粗い脚'
        : override === 'subdivided'
          ? '手動: 細分化'
          : effectiveSubdivided ? '自動: 細分化' : '自動: 粗い脚';
      head.append(autoBadge);
      row.append(head);

      for (const { label, c } of partDefs) {
        const badge = document.createElement('span');
        badge.className = `pose-badge ${c?.quality ?? 'unavailable'}`;
        badge.textContent = `${label}: ${c ? POSE_QUALITY_LABEL[c.quality] : '候補なし'}`;
        row.append(badge);
      }

      // candidate プレビュー（閲覧専用）。active はサーバーが返す effective。
      const thumbs = document.createElement('div');
      thumbs.className = 'pose-thumbs';
      const eff = data.effective?.[leg];
      const isCoarse = eff?.state === 'coarse';
      if (eff?.source) {
        const wholeLeg = eff.source === 'legwear.png';
        thumbs.append(makeThumb(eff.source, wholeLeg ? '元脚全体' : `${leg} 元画像`, isCoarse));
      }
      for (const { label, c } of partDefs) {
        if (c && c.quality === 'accepted') {
          thumbs.append(makeThumb(`${c.target}.png`, label, eff?.state === 'subdivided'));
        } else if (c?.quality === 'unavailable' && label === '足') {
          // footwear が空 → 靴なし（素足の可能性）。欠落ではなく意図的な状態。
          const note = document.createElement('figure');
          note.className = 'pose-thumb pose-thumb-empty';
          const fig = document.createElement('figcaption');
          fig.textContent = `${label}: 靴なし（素足の可能性）`;
          note.append(fig);
          thumbs.append(note);
        } else if (c?.quality === 'low-confidence') {
          const note = document.createElement('figure');
          note.className = 'pose-thumb pose-thumb-empty';
          const fig = document.createElement('figcaption');
          fig.textContent = `${label}: 低信頼`;
          note.append(fig);
          thumbs.append(note);
        } else {
          thumbs.append(makeNoImage(label));
        }
      }
      row.append(thumbs);

      const choice = document.createElement('div');
      choice.className = 'pose-choice';
      const mkRadio = (value: ArmChoice, text: string) => {
        const lab = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = `pose-leg-${side}`;
        input.value = value;
        if (value === 'subdivided' && !subdividedAvailable) input.disabled = true;
        input.checked = override === value;
        input.addEventListener('change', () => {
          if (input.checked) void setArmChoice(leg, value);
        });
        const span = document.createElement('span');
        span.textContent = text;
        lab.append(input, span);
        choice.append(lab);
      };
      mkRadio('subdivided', '細分化を使う');
      mkRadio('coarse', '粗い脚を使う');
      const autoButton = document.createElement('button');
      autoButton.type = 'button';
      autoButton.textContent = '自動に戻す';
      autoButton.disabled = override === undefined;
      autoButton.addEventListener('click', () => void setArmChoice(leg, null));
      choice.append(autoButton);
      row.append(choice);

      if (!subdividedAvailable) {
        const note = document.createElement('div');
        note.className = 'pose-arm-note';
        note.textContent = '太ももとすねの細分化候補が揃っていないため「細分化を使う」は選べません。粗い脚（元画像）を維持します。';
        row.append(note);
      }
      poseBody.append(row);
    }
  }

  async function setArmChoice(arm: LimbKey, value: ArmChoice | null): Promise<void> {
    if (!currentJob) return;
    const body: Record<string, ArmChoice | null> = { ...poseOverrides };
    if (value === null) delete body[arm];
    else body[arm] = value;
    try {
      const result = await fetchJson<PoseChoiceResponse>(
        `/api/jobs/${encodeURIComponent(currentJob)}/pose/choice`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      poseOverrides = result.overrides;
      if (result.refused.length > 0) {
        const p = document.createElement('p');
        p.textContent = `選択を反映できませんでした: ${result.refused.join(', ')}（細分化候補が揃っていないため元のレイヤーを維持します）`;
        poseBody.append(p);
      }
      await loadPose(currentJob);
    } catch (error) {
      const p = document.createElement('p');
      p.textContent = error instanceof Error ? error.message : '選択を保存できませんでした';
      poseBody.append(p);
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
      const describeMissing = (target: string) => {
        const issue = requiredIssues.find((entry) => entry.target === target);
        return issue?.issue === 'empty' ? `${target}（空レイヤー）` : target;
      };
      if (missing.length) parts.push(`不足: ${missing.map(describeMissing).join(', ')}`);
      if (hidden.length) parts.push(`非表示: ${hidden.join(', ')}`);
      requiredNode.textContent = parts.join(' ・ ');
      requiredNode.classList.remove('ok');
    }
  }

  function renderWarnings(): void {
    warningsNode.replaceChildren();
    for (const issue of requiredIssues) {
      const div = document.createElement('div');
      div.className = 'layer-warning';
      if (issue.target === 'Mouth' && issue.issue === 'empty') {
        const p1 = document.createElement('p');
        p1.textContent = '口レイヤーが生成されませんでした（mouth.png が空です）。';
        const p2 = document.createElement('p');
        p2.textContent = '元画像または別画像で口パーツを用意してください。';
        div.append(p1, p2);
        if (currentJob) {
          const p3 = document.createElement('p');
          p3.append('repair で口パーツを差し替える: ');
          const code = document.createElement('code');
          code.textContent = `npm run still2rig-psd -- repair ${currentJob} --expressions <口画像のあるディレクトリ>`;
          p3.append(code);
          div.append(p3);
        }
      } else if (issue.issue === 'empty') {
        const p = document.createElement('p');
        p.textContent = `レイヤー「${issue.target}」が空です（${issue.source ?? 'ソース'} に可視ピクセルがありません）。`;
        div.append(p);
      } else {
        const p = document.createElement('p');
        p.textContent = `必要なレイヤー「${issue.target}」がありません（元画像に写っていない可能性があります）。`;
        div.append(p);
      }
      warningsNode.append(div);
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
