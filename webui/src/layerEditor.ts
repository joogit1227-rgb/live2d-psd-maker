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

// DWPose の関節（COCO 名 = character-side。l_* = キャラ左 = 画像右側）。
interface PoseJoint {
  x: number;
  y: number;
}
interface PoseLandmarks {
  joints: Record<string, PoseJoint & { confidence?: number }>;
}
type JointEdits = Partial<Record<string, PoseJoint>>;

// 関節編集グループ。COCO 名は character-side（l_* = キャラ左 = 画像右側）。
// ArmL/LegL（キャラ左）は COCO l_*、ArmR/LegR（キャラ右）は COCO r_* を使う。
interface JointGroup {
  key: 'armL' | 'armR' | 'legL' | 'legR';
  displayName: string;
  bgLayer: string;
  joints: Array<{ name: string; label: string }>;
}
const JOINT_GROUPS: JointGroup[] = [
  {
    key: 'armL', displayName: '左腕（ArmL・キャラの左腕。画像では右側）', bgLayer: 'handwear.png',
    joints: [
      { name: 'l_shoulder', label: '肩' },
      { name: 'l_elbow', label: '肘' },
      { name: 'l_wrist', label: '手首' },
    ],
  },
  {
    key: 'armR', displayName: '右腕（ArmR・キャラの右腕。画像では左側）', bgLayer: 'handwear.png',
    joints: [
      { name: 'r_shoulder', label: '肩' },
      { name: 'r_elbow', label: '肘' },
      { name: 'r_wrist', label: '手首' },
    ],
  },
  {
    key: 'legL', displayName: '左脚（LegL・キャラの左脚。画像では右側）', bgLayer: 'legwear.png',
    joints: [
      { name: 'l_hip', label: '腰' },
      { name: 'l_knee', label: '膝' },
      { name: 'l_ankle', label: '足首' },
    ],
  },
  {
    key: 'legR', displayName: '右脚（LegR・キャラの右脚。画像では左側）', bgLayer: 'legwear.png',
    joints: [
      { name: 'r_hip', label: '腰' },
      { name: 'r_knee', label: '膝' },
      { name: 'r_ankle', label: '足首' },
    ],
  },
];

interface PoseData {
  rig: { candidates?: PoseCandidate[] } | null;
  landmarks: PoseLandmarks | null;
  overrides: Partial<Record<LimbKey, ArmChoice>>;
  jointEdits: JointEdits;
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

    // 分割位置の修正用: 関節位置の調整エディタ（保存 → candidate 再生成へ）。
    renderJointEditor(data);
  }

  function renderJointEditor(data: PoseData): void {
    // 関節調整エディタ本体はモジュール関数 appendJointEditor に分離している。
    appendJointEditor(poseBody, {
      data,
      layerImageUrl,
      async saveJoints(joints: JointEdits): Promise<boolean> {
        if (!currentJob) return false;
        try {
          await fetchJson(`/api/jobs/${encodeURIComponent(currentJob)}/pose/joints`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ joints }),
          });
          return true;
        } catch {
          return false;
        }
      },
      async regenerate(): Promise<string | null> {
        if (!currentJob) return '先に PSD を選択してください';
        try {
          const result = await fetchJson<{ build: { productionReady: boolean } }>(
            `/api/jobs/${encodeURIComponent(currentJob)}/pose/regenerate`,
            { method: 'POST', headers: { 'Content-Type': 'application/json' } },
          );
          await loadPose(currentJob);
          await loadLayers(currentJob);
          return result.build.productionReady ? null : '再生成しました（構造の確認が必要です）';
        } catch (error) {
          return error instanceof Error ? error.message : '再生成に失敗しました';
        }
      },
    });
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
        p2.textContent = '口の絵は自動では補完しません（品質を保証できないため）。口パーツ（透過 PNG）を用意して差し替えてください。';
        div.append(p1, p2);
        if (currentJob) {
          const p3 = document.createElement('p');
          p3.append('repair で差し替える: ');
          const code = document.createElement('code');
          code.textContent = `npm run still2rig-psd -- repair ${currentJob} --expressions <口パーツを置いたフォルダー>`;
          p3.append(code);
          div.append(p3);
          const p4 = document.createElement('p');
          p4.textContent = 'フォルダーに mouth.png（口の基本・必須）を置きます。表情を使う場合は mouth_open.png / mouth_close.png / eye_close.png も置けます。';
          div.append(p4);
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

// ===================== 関節位置の調整エディタ（モジュール） =====================

interface JointEditorApi {
  data: PoseData;
  layerImageUrl(fileName: string): string;
  saveJoints(joints: JointEdits): Promise<boolean>;
  regenerate(): Promise<string | null>;
}

const JOINT_CANVAS = 640; // 1280px 画像の半分のサイズで表示（座標は 1280 系のまま扱う）
const JOINT_MODE_LABELS: Record<JointGroup['key'], string> = {
  armL: '左腕', armR: '右腕', legL: '左脚', legR: '右脚',
};

/** 関節編集エディタを root に組み立て、画像ロード後にキャンバスへ関節を描画する。 */
function appendJointEditor(root: HTMLElement, api: JointEditorApi): void {
  const base = api.data.landmarks?.joints ?? {};
  if (Object.keys(base).length === 0) return;

  // 編集バッファ。保存済み jointEdits を初期値にし、ドラッグ/数値入力で更新する。
  const edits: JointEdits = { ...(api.data.jointEdits ?? {}) };
  const pointOf = (name: string): PoseJoint => {
    const e = edits[name];
    return e ? { x: e.x, y: e.y } : { x: base[name]?.x ?? 0, y: base[name]?.y ?? 0 };
  };
  const isDirty = (name: string): boolean => {
    const e = edits[name];
    const b = base[name];
    return Boolean(e && b && (e.x !== b.x || e.y !== b.y));
  };
  const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    return node;
  };

  const section = mk('div', 'pose-joints');
  const title = mk('div', 'pose-joints-title');
  title.textContent = '関節の位置を調整（分割位置の修正）';
  const desc = mk('p');
  desc.textContent = '分割の境界は関節（肩・肘・手首・腰・膝・足首）の位置で決まります。画像上の点をドラッグ（または座標を入力）して直し、「調整を保存」してから「保存して再生成」で分割結果へ反映します。';
  section.append(title, desc);

  // 編集対象（左腕/右腕/左脚/右脚）の切り替え
  let activeGroup: JointGroup = JOINT_GROUPS[0];
  const modeWrap = mk('div', 'pose-joints-modes');
  for (const group of JOINT_GROUPS) {
    const lab = mk('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'pose-joint-group';
    radio.value = group.key;
    radio.checked = group.key === activeGroup.key;
    const text = mk('span');
    text.textContent = JOINT_MODE_LABELS[group.key];
    lab.append(radio, text);
    radio.addEventListener('change', () => {
      activeGroup = group;
      loadLayer(group.bgLayer);
      renderList();
      draw();
    });
    modeWrap.append(lab);
  }

  const canvas = mk('canvas', 'pose-joints-canvas');
  canvas.width = JOINT_CANVAS;
  canvas.height = JOINT_CANVAS;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // 背景: 元画像 src_img.png + 編集対象レイヤー（handwear/legwear）を半透明で重ねる。
  const images: { src: HTMLImageElement | null; layer: HTMLImageElement | null } = { src: null, layer: null };
  function loadLayer(fileName: string): void {
    const img = new Image();
    img.onload = () => { images.layer = img; draw(); };
    img.onerror = () => { images.layer = null; draw(); };
    img.src = api.layerImageUrl(fileName);
  }
  const srcImg = new Image();
  srcImg.onload = () => { images.src = srcImg; draw(); };
  srcImg.onerror = () => draw();
  srcImg.src = api.layerImageUrl('src_img.png');
  loadLayer(activeGroup.bgLayer);

  const scaleToCanvas = (v: number) => (v / 1280) * JOINT_CANVAS;
  const draw = (): void => {
    ctx.clearRect(0, 0, JOINT_CANVAS, JOINT_CANVAS);
    if (images.src) ctx.drawImage(images.src, 0, 0, JOINT_CANVAS, JOINT_CANVAS);
    else { ctx.fillStyle = '#0d1117'; ctx.fillRect(0, 0, JOINT_CANVAS, JOINT_CANVAS); }
    if (images.layer) {
      ctx.save();
      ctx.globalAlpha = 0.5;
      ctx.drawImage(images.layer, 0, 0, JOINT_CANVAS, JOINT_CANVAS);
      ctx.restore();
    }
    const pts = activeGroup.joints.map((j) => ({
      name: j.name,
      x: pointOf(j.name).x,
      y: pointOf(j.name).y,
      edited: isDirty(j.name),
    }));
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const x = scaleToCanvas(p.x);
      const y = scaleToCanvas(p.y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    for (const p of pts) {
      const x = scaleToCanvas(p.x);
      const y = scaleToCanvas(p.y);
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fillStyle = p.edited ? '#ff9f43' : '#4cc9f0';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  };
  // ---- 座標リスト（数値でも微調整できる） ----
  const listWrap = mk('div', 'pose-joints-list');
  function renderList(): void {
    listWrap.replaceChildren();
    for (const j of activeGroup.joints) {
      const p = pointOf(j.name);
      const row = mk('div', 'pose-joints-row');
      const name = mk('span');
      name.className = 'pose-joints-jname';
      name.textContent = `${JOINT_MODE_LABELS[activeGroup.key]}${j.label}（${j.name}）${isDirty(j.name) ? ' 調整済み' : ''}`;
      row.append(name);
      for (const axis of ['x', 'y'] as const) {
        const lab = mk('label');
        lab.className = 'pose-joints-xy';
        const span = mk('span');
        span.textContent = axis.toUpperCase();
        const input = document.createElement('input');
        input.type = 'number';
        input.step = '1';
        input.min = '0';
        input.max = '1279';
        input.value = String(Math.round(p[axis]));
        input.addEventListener('change', () => {
          const value = Number(input.value);
          if (!Number.isFinite(value)) return;
          const q = { x: pointOf(j.name).x, y: pointOf(j.name).y };
          q[axis] = Math.max(0, Math.min(1279, value));
          edits[j.name] = q;
          draw();
          updateButtons();
        });
        lab.append(span, input);
        row.append(lab);
      }
      listWrap.append(row);
    }
  }

  // ---- キャンバス上のドラッグで関節を動かす ----
  let dragging: string | null = null;
  const toImagePoint = (event: PointerEvent): PoseJoint => {
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width > 0 ? JOINT_CANVAS / rect.width : 1;
    const x = (event.clientX - rect.left) * scale;
    const y = (event.clientY - rect.top) * scale;
    return { x: Math.max(0, Math.min(1279, (x / JOINT_CANVAS) * 1280)), y: Math.max(0, Math.min(1279, (y / JOINT_CANVAS) * 1280)) };
  };
  canvas.addEventListener('pointerdown', (event) => {
    const p = toImagePoint(event);
    const hit = activeGroup.joints.find((j) => {
      const q = pointOf(j.name);
      const dx = scaleToCanvas(q.x) - scaleToCanvas(p.x);
      const dy = scaleToCanvas(q.y) - scaleToCanvas(p.y);
      return Math.hypot(dx, dy) <= 14;
    });
    if (!hit) return;
    dragging = hit.name;
    canvas.setPointerCapture?.(event.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const p = toImagePoint(event);
    edits[dragging] = { x: Math.round(p.x), y: Math.round(p.y) };
    draw();
    renderList();
    updateButtons();
  });
  const endDrag = (): void => {
    if (!dragging) return;
    dragging = null;
    canvas.style.cursor = 'grab';
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.style.cursor = 'grab';

  // ---- 保存 / 再生成 ----
  const status = mk('div', 'pose-joints-status');
  const actions = mk('div', 'pose-joints-actions');
  const saveButton = mk('button') as HTMLButtonElement;
  saveButton.type = 'button';
  saveButton.textContent = '調整を保存';
  const regenButton = mk('button') as HTMLButtonElement;
  regenButton.type = 'button';
  regenButton.className = 'primary';
  regenButton.textContent = '保存して再生成';
  const resetButton = mk('button') as HTMLButtonElement;
  resetButton.type = 'button';
  resetButton.textContent = 'この編集を破棄';
  actions.append(saveButton, regenButton, resetButton);

  const dirtyCount = (): number => JOINT_GROUPS.flatMap((g) => g.joints.map((j) => j.name))
    .filter((name, index, all) => all.indexOf(name) === index && isDirty(name)).length;
  const updateButtons = (): void => {
    const dirty = dirtyCount();
    saveButton.disabled = dirty === 0;
    regenButton.disabled = dirty === 0;
    status.textContent = dirty === 0
      ? '変更はありません。'
      : `変更中の関節: ${dirty} 箇所。`;
  };

  const save = async (): Promise<boolean> => {
    const dirty: JointEdits = {};
    for (const group of JOINT_GROUPS) {
      for (const j of group.joints) if (isDirty(j.name)) dirty[j.name] = { x: pointOf(j.name).x, y: pointOf(j.name).y };
    }
    if (Object.keys(dirty).length === 0) return true;
    status.textContent = '保存しています…';
    const ok = await api.saveJoints(dirty);
    if (!ok) {
      status.textContent = '保存に失敗しました。';
      return false;
    }
    // 保存後も joint-edits は pose-landmarks と異なり続けるため「調整済み」表示は残る
    // （再生成 or 再読込で消える）。保存結果を updateButtons に上書きされないよう明示する。
    status.textContent = `保存しました。（変更中の関節: ${dirtyCount()} 箇所）`;
    return true;
  };

  resetButton.addEventListener('click', () => {
    for (const group of JOINT_GROUPS) {
      for (const j of group.joints) delete edits[j.name];
    }
    draw();
    renderList();
    updateButtons();
    status.textContent = '編集を破棄しました。';
  });

  saveButton.addEventListener('click', () => void save());

  regenButton.addEventListener('click', async () => {
    regenButton.disabled = true;
    saveButton.disabled = true;
    status.textContent = '保存して候補を再生成しています（少し時間がかかります）…';
    const saved = await save();
    if (!saved) {
      regenButton.disabled = false;
      updateButtons();
      return;
    }
    const message = await api.regenerate();
    if (message) {
      regenButton.disabled = false;
      status.textContent = message;
    }
  });

  section.append(modeWrap, canvas, listWrap, actions, status);
  root.append(section);
  renderList();
  updateButtons();
}
