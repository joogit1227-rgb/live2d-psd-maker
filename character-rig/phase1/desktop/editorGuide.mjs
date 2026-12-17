import { affectedNames, incompatiblePoses, workingState } from './guideState.mjs';
import { createProductionGuide } from './productionGuide.mjs';
import { productionProgress, productionStages, stageEntry } from './productionStages.mjs';

const el = id => document.getElementById(id);
const tasks = [
  ['materials', '素材・パーツ編集'], ['bones', '骨格設定'], ['binding', 'パーツ割り当て'],
  ['mesh', 'メッシュ・ウェイト設定'], ['pose', 'IK・ポーズ設定'], ['physics', '物理演算'],
  ['expression', '表情設定'], ['motion', 'モーション作成'], ['export', '書き出し'],
];
const titles = new Map(tasks);
const upcoming = new Map([
  ['physics', '髪や衣装を選び、揺れ方を設定して動きを確認する作業です。'],
  ['expression', '目や口の絵を選び、まばたきや表情の切り替えを設定する作業です。'],
  ['motion', '姿勢を時間に沿って並べ、動きとして再生・調整する作業です。'],
]);
const modes = { materials: 'place', bones: 'bones', binding: 'bones', mesh: 'place', pose: 'pose' };
const action = (key, title, run, target) => ({ key, title, run, target });
const practiceHelp = {
  materials: 'サンプル 1/3　「素材・パーツ編集」を押します。',
  sample: 'サンプル 2/3　「設定済みサンプルを開く」を押すと別タブに開きます。',
  pose: 'サンプル 3/3　「IK・ポーズ設定」を押します。',
  ik: '「手足を動かす（IK）」を押して、手首や足首のひし形を動かします。',
};

export function createEditorGuide(api) {
  const nav = el('work-tasks'), panel = el('work-actions'), noticePanel = el('work-notices');
  const work = document.querySelector('main');
  const properties = document.querySelector('.properties');
  const details = el('work-details'), sample = el('work-sample');
  const buttons = new Map();
  const initialProject = api.project();
  let selected = 'materials', trail = [], simple = false, navigating = false;
  let practiceStep = 'materials', highlighted, highlightKind;
  let lastProject, data, progress, invalidPoses = null, lastActions, lastNotices, notices = [], actions = [];
  const overview = createProductionGuide(startProductionWork);

  function button(title) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = title;
    return node;
  }

  for (const [key, title] of tasks) {
    const node = button(title), summary = document.createElement('small');
    node.dataset.workTask = key;
    node.append(summary);
    node.onclick = () => {
      trail = [];
      if (key === 'materials' && selected === 'materials' && api.project() === initialProject) practiceStep = 'sample';
      else if (key === 'pose' && (practiceStep === 'pose' || practiceStep === 'ik')) practiceStep = 'ik';
      else practiceStep = null;
      choose(key);
    };
    nav.append(node);
    buttons.set(key, { node, summary });
  }
  sample.onclick = () => {
    api.openSample();
    practiceStep = null;
    refresh();
  };
  details.onclick = () => { simple = !simple; refresh(); };
  properties.addEventListener('change', event => {
    if (['mesh-base', 'mesh-bone-0', 'mesh-bone-1'].includes(event.target.id)) refresh();
  });

  const modeButton = mode => document.querySelector('[data-mode="' + mode + '"], [data-rig-mode="' + mode + '"]');

  function go(mode) {
    const target = modeButton(mode);
    navigating = true;
    target?.click();
    navigating = false;
    return target?.getAttribute('aria-pressed') === 'true';
  }

  function reveal(id, focus = false) {
    const node = el(id);
    for (let ancestor = node; ancestor && ancestor !== properties; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === 'DETAILS') ancestor.open = true;
    }
    node.scrollIntoView({ block: 'nearest' });
    if (focus) node.focus({ preventScroll: true });
  }

  function choose(key) {
    if (api.blocked()) return;
    selected = key;
    simple = true;
    properties.scrollTop = 0;
    if (modes[key]) go(modes[key]);
    if (key === 'mesh' && api.part() && data.bones.length) reveal('mesh-panel');
    refresh();
  }

  function visit(key) {
    if (key !== selected) trail.push(selected);
    choose(key);
  }

  function startProductionWork(id) {
    if (api.blocked()) return;
    const requested = productionStages.find(stage => stage.id === id);
    const entry = productionStages.find(stage => stage.id === stageEntry(progress, id));
    practiceStep = null;
    trail = requested.work === entry.work ? [] : [requested.work];
    choose(entry.work);
    if (entry.id === 'parts' && data.original) cutout.run();
  }

  const openTask = (key, title) => action(key, title, () => visit(key));
  const press = (id, title) => action(id, title, () => el(id).click(), el(id));
  const show = (id, title, focus = false) => action(id, title, () => reveal(id, focus));
  const setup = (id, title) => action(id, title, () => { if (go('bones')) el(id).click(); }, el(id));
  const switchMode = (key, title) => action(key, title, () => go(key), modeButton(key));
  const layers = () => action('layers', 'レイヤーから選ぶ', () => {
    document.querySelector('#layers button:not(.group)')?.focus();
  });
  const cutout = action('cutout', '原画から切り抜く', () => {
    if (go('polygon')) {
      el('cut-source').value = 'original';
      el('cut-source').dispatchEvent(new Event('input', { bubbles: true }));
      reveal('cut-tools');
    }
  });

  function describe(part, mode) {
    const { original, parts, bones, artwork, unassigned, chains, poses, canExport } = data;
    const { mesh, bound, weighted } = artwork.get(part?.id) ?? {};
    const fallback = press('import-parts', 'パーツを追加');
    if (upcoming.has(selected)) return [upcoming.get(selected), []];
    switch (selected) {
      case 'materials':
        if (mode === 'polygon') {
          if (!original && !parts.length) return ['切り抜く元の絵を開いてください。', [press('import-original', '原画を開く'), fallback]];
          if (api.blocked()) {
            const commit = !el('accept-outline').disabled ? press('accept-outline', el('accept-outline').textContent) :
              !el('close-outline').disabled ? press('close-outline', '輪郭を閉じる') : null;
            return ['点を3つ以上置き、輪郭を閉じたら左の一覧へ追加できます。Escで取り消せます。',
              commit ? [{ ...commit, duringCutout: true }] : []];
          }
          return ['キャンバスで切り出す部分を囲むと、別々に動かせるパーツを作れます。', [
            ...(part ? [switchMode('mask', '切り出したパーツの縁を直す'), switchMode('place', '配置へ戻る')] : []), fallback,
          ], false];
        }
        if (mode === 'mask' && part) return [part.name + 'の縁をなぞり、見せる範囲を直します。', [
          switchMode('overlap', '重なりを確認する'), switchMode('place', '配置へ戻る'),
        ]];
        if (mode === 'overlap' && part) return [part.name + 'を単独で表示したり、他の絵との重なりを見たりできます。', [
          switchMode('place', '配置へ戻る'), openTask('bones', '骨格を確認する'),
        ]];
        if (!parts.length && original) return ['下絵を読み込みました。動かしたい範囲を切り出すと、左の一覧にパーツが増えます。', [
          { ...cutout, target: el('cut-source').value === 'original' ? modeButton('polygon') : null },
          fallback, ...(bones.length ? [openTask('bones', '骨格を確認する')] : []),
        ]];
        if (!parts.length) return ['1枚の絵から始めるか、設定済みのサンプルを動かして試せます。', [
          press('import-original', '自分の絵から始める'), fallback,
        ]];
        return [part ? part.name + 'を編集中です。配置で位置を整え、必要なら縁を直します。'
          : '左の一覧で、位置や縁を直したいパーツを選びます。', [
          ...(part ? [switchMode('mask', 'マスクで縁を直す')] : [layers()]), fallback,
          ...(original ? [cutout] : []), openTask('bones', '骨格を確認する'),
        ]];
      case 'bones':
        if (bones.length) {
          const missing = chains.filter(chain => !chain.a).map(chain => chain.label);
          return [(missing.length ? missing.join('、') + 'の操作用ボーンが揃っていません。' : '肩・肘・手首や膝の点が、絵に合っているか確認します。'), [
            action('rest-tool', '関節を調整する', () => {
              const input = el('rest-tool');
              input.value = 'joint';
              input.dispatchEvent(new Event('change', { bubbles: true }));
              reveal('rest-tool', true);
            }), openTask('binding', 'パーツを割り当てる'),
          ]];
        }
        if (original) {
          const manual = setup('fit-human-template', '原画に骨格を合わせる');
          return api.automaticAvailable()
            ? ['原画から関節を検出して骨格を置きます。置いたあと、肩や肘が合うように確認します。', [
              setup('auto-fit-human', '骨格を自動配置'), manual, setup('human-template', '人型テンプレート'),
            ]]
            : ['原画の肩や足首をクリックして骨格を置きます。', [manual, setup('human-template', '人型テンプレート')]];
        }
        return ['標準的な人型を置くか、原画を読み込んで絵に合わせられます。', [
          setup('human-template', '人型テンプレート'), openTask('materials', '素材を用意する'),
        ]];
      case 'binding': {
        if (!parts.length) return ['動かしたい絵をパーツにすると、それぞれの絵を骨格に結び付けられます。', [
          openTask('materials', '素材・パーツ編集へ'),
        ]];
        if (!bones.length) return ['絵を割り当てる先の骨格を用意してください。', [openTask('bones', '骨格設定へ')]];
        if (!part) return ['左のレイヤー一覧で動かすパーツを選びます。', [layers()]];
        if (part.guideStatic && !bound && !mesh) return [part.name + 'は固定の絵です。', [
          action('include-binding', '割り当て対象に戻す', () => api.partOption('guideStatic', false)),
        ]];
        const currentBone = el('bone-tree').querySelector('[aria-pressed="true"]');
        const boneName = currentBone?.textContent;
        const assign = currentBone && !el('bind-parts').disabled
          ? press('bind-parts', '選んだボーンに割り当てる')
          : action('bone-tree', 'ボーンを選ぶ', () => el('bone-tree').querySelector('button')?.focus());
        return [bound ? part.name + 'は' + bound.name + 'に付いて動きます。左で別のボーンを選ぶと割り当て先を変えられます。'
          : mesh ? part.name + 'はメッシュの影響度に従って動きます。'
            : part.name + 'を選択中です。' + (boneName ? '割り当て先は「' + boneName + '」です。'
              : '左下の骨格一覧で、割り当て先を選びます。'), [
          ...(bound || mesh ? [openTask('pose', '追従を試す')] : []), assign,
          show('binding-fields', '割り当て欄を表示'),
          ...(!bound && !mesh ? [action('static-part', '固定の絵として使う', () => api.partOption('guideStatic', true))] : []),
        ]];
      }
      case 'mesh':
        if (!parts.length) return ['先に、曲げたい部分を1枚のパーツにすると設定できます。', [openTask('materials', '素材・パーツ編集へ')]];
        if (!bones.length) return ['曲がり方を指定するためのボーンを置いてください。', [openTask('bones', '骨格設定へ')]];
        if (!part) return ['左のレイヤー一覧で、肘や膝をまたぐ連続したパーツを選びます。', [layers()]];
        if (part.guideRigid && !mesh) return [part.name + (bound ? 'は形を変えず、' + bound.name + 'に付いて動きます。'
          : 'は形を変えずに使う設定です。動かす場合はボーンに割り当ててください。'), [
          ...(!bound ? [openTask('binding', '割り当てを確認')] : []),
          action('include-mesh', '曲げ設定の対象に戻す', () => api.partOption('guideRigid', false)),
        ]];
        if (part.locked) return [part.name + 'はロック中です。配置で「選択・移動をロック」を外すと編集できます。', [
          show('part-fields', 'パーツ設定を表示'),
        ]];
        if (!mesh) return [part.name + 'を格子に分け、基準のボーン「' +
          (el('mesh-base').selectedOptions[0]?.text ?? '未選択') + '」に付けます。', [
          ...(!bound ? [show('mesh-base', '基準のボーンを選ぶ', true)] : []),
          action('mesh-create', 'メッシュにする', () => {
            reveal('mesh-panel');
            el('mesh-create').click();
          }, el('mesh-create')),
          action('rigid-part', '形を変えずに使う', () => api.partOption('guideRigid', true)),
        ]];
        const first = el('mesh-bone-0').value, second = el('mesh-bone-1').value;
        const configure = show('mesh-weights', 'ボーンの影響度を設定');
        return [weighted ? part.name + 'は複数のボーンに付いて曲がります。試験姿勢で見た目を確認できます。'
          : '格子を作りました。ボーン1・2を選び、両方の動きが関節の周りで混ざるように設定します。', [
          ...(weighted ? [openTask('pose', '曲がり方を試す')] : []),
          ...(!weighted && first && second && first !== second ? [press('mesh-gradient', '選んだ2本で補間'), configure] : [configure]),
        ]];
      case 'pose': {
        if (!bones.length) return ['先に骨格を置くと、関節を動かして試せます。', [openTask('bones', '骨格設定へ')]];
        const canIk = !progress.ik.prerequisite;
        const method = value => {
          if (!go('pose')) return;
          const input = el('pose-method');
          input.value = value;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          if (!el('show-bones').checked) el('show-bones').click();
        };
        const message = canIk ? '手首・足首のひし形をドラッグすると関節が曲がります。'
          : '左の骨格一覧で動かすボーンを選び、キャンバスで回します。';
        return [message + (unassigned ? ' 絵が動かなければ割り当てを確認してください。' : ''), [
          canIk ? action('start-ik', '手足を動かす（IK）', () => method('ik'))
            : action('start-fk', 'ボーンを回す（FK）', () => method('fk')),
          ...(canIk ? [action('start-fk', 'ボーンを回す（FK）', () => method('fk'))] : []),
          ...(poses ? [action('saved-poses', '保存ポーズを開く', () => reveal('pose-saved-list', true))] : []),
          show('pose-name', '今の姿勢を保存する', true),
          ...(unassigned ? [openTask('binding', '割り当てを確認')] : []),
        ]];
      }
      case 'export':
        return [canExport ? '続きの編集には「プロジェクトを保存」、試験アプリで再生するにはFlutter用を選びます。'
          : '編集用ファイルは保存できます。Flutter用に書き出す絵は、素材・パーツ編集で用意します。', [
          press('save', 'プロジェクトを保存'), canExport ? press('export', 'Flutter用に書き出す') :
            openTask('materials', '素材・パーツ編集へ'),
        ]];
    }
  }

  const actionBlocked = item => api.busy() || (api.blocked() && !item?.duringCutout);

  function updateButtons(next) {
    actions = next;
    const signature = JSON.stringify(next.map(({ key, title }) => [key, title]));
    if (signature === lastActions) return;
    lastActions = signature;
    panel.replaceChildren(...next.map(({ key, title }, i) => {
      const node = button(title);
      node.dataset.workAction = key;
      if (i === 0) node.className = 'work-primary';
      node.onclick = () => {
        const item = actions.find(item => item.key === key);
        if (actionBlocked(item) || !item) return;
        const wasPracticing = Boolean(practiceStep);
        practiceStep = null;
        item.run();
        if (wasPracticing) refresh();
      };
      return node;
    }));
  }

  function highlightNext(highlightAction) {
    const practiceTarget = {
      materials: buttons.get('materials').node,
      sample,
      pose: buttons.get('pose').node,
      ik: panel.querySelector('[data-work-action="start-ik"]'),
    }[practiceStep];
    const primary = panel.querySelector('.work-primary');
    const target = actions[0]?.target;
    const firstButton = target && !target.disabled && target.getClientRects().length ? target : primary;
    const movingHandles = primary?.dataset.workAction === 'start-ik' &&
      el('pose-method').value === 'ik' && el('show-bones').checked;
    const next = practiceTarget ?? (highlightAction && !movingHandles && !actionBlocked(actions[0]) ? firstButton : null);
    const kind = practiceTarget ? 'practice' : 'action';
    if (next === highlighted && kind === highlightKind) return;
    highlighted?.removeAttribute('data-work-next');
    next?.setAttribute('data-work-next', kind);
    highlighted = next;
    highlightKind = kind;
    if (next && (nav.contains(next) || next === target)) next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function updateNotices() {
    const next = [...notices, ...(invalidPoses?.length ? [{ task: 'pose',
      text: '今の基準骨格に合わない保存ポーズがあります。' + affectedNames(invalidPoses) }] : [])];
    const signature = JSON.stringify(next);
    if (signature === lastNotices) return;
    lastNotices = signature;
    noticePanel.hidden = next.length === 0;
    noticePanel.replaceChildren(...next.map(({ task, partId, text }) => {
      const group = document.createElement('span'), jump = button(titles.get(task) + 'へ');
      jump.onclick = () => {
        if (api.blocked()) return;
        if (partId) api.select(partId);
        visit(task);
      };
      group.append(text + ' ', jump);
      return group;
    }));
  }

  function refresh() {
    const project = api.project();
    if (project !== initialProject && (practiceStep === 'materials' || practiceStep === 'sample')) practiceStep = null;
    if (project !== lastProject) {
      lastProject = project;
      data = workingState(project);
      invalidPoses = null;
      if (data.poses) incompatiblePoses(project).then(result => {
        if (lastProject !== project) return;
        invalidPoses = result;
        refresh();
      }).catch(() => {
        if (lastProject === project) showNotice([{ task: 'pose', text: '保存ポーズと骨格の組み合わせを確認できませんでした。' }]);
      });
    }
    const part = api.part(), meshState = data.artwork.get(part?.id);
    progress = productionProgress(data, { invalidPoses, exportMatches: api.exportMatches(), notices });
    overview.update(progress);
    const summaries = {
      materials: progress.materials.summary,
      bones: progress.bones.summary,
      binding: progress.binding.summary,
      mesh: !progress.mesh.prerequisite && part?.guideRigid && !meshState?.mesh ? '選択パーツは対象外' : progress.mesh.summary,
      pose: data.bones.length ? progress.ik.summary + '・' + progress.poses.summary : progress.poses.summary,
      export: progress.export.summary,
    };
    for (const [key, { node, summary }] of buttons) {
      node.setAttribute('aria-pressed', String(key === selected));
      summary.textContent = summaries[key] ?? '提供予定';
    }
    const mode = document.querySelector('header [aria-pressed="true"][data-mode], header [aria-pressed="true"][data-rig-mode]');
    const [taskHint, next, highlightAction = true] = describe(part, mode?.dataset.mode ?? mode?.dataset.rigMode);
    const hint = practiceHelp[practiceStep] ?? taskHint;
    let current = titles.get(selected) + ' · ' + (summaries[selected] ?? '提供予定');
    if (selected === 'pose' && data.poses) {
      if (invalidPoses?.length) current += '・要確認 ' + invalidPoses.length + '件';
      else if (invalidPoses === null) current += '・互換性を確認中';
    }
    if (selected === 'mesh' && part) {
      current += meshState?.weighted ? '・' + part.name + 'に配分済み' : meshState?.mesh ? '・' + part.name + 'は格子作成済み' : '';
    }
    if (el('work-state').textContent !== current) el('work-state').textContent = current;
    if (el('work-help').textContent !== hint) el('work-help').textContent = hint;
    if (trail.length) {
      const back = trail.at(-1);
      next.push(action('return', titles.get(back) + 'に戻る', () => choose(trail.pop())));
    }
    updateButtons(next);
    highlightNext(highlightAction);
    updateNotices();
    const hasDetails = Object.hasOwn(modes, selected);
    details.hidden = !hasDetails;
    details.textContent = simple ? '詳細設定を表示' : '詳細設定を隠す';
    details.setAttribute('aria-expanded', String(!simple));
    work.toggleAttribute('data-work-simple', hasDetails && simple);
    setBlocked();
  }

  function setBlocked() {
    const blocked = api.blocked();
    overview.setBlocked(blocked);
    for (const node of [...nav.querySelectorAll('button'), ...noticePanel.querySelectorAll('button'), details, sample]) {
      node.disabled = blocked;
    }
    for (const [i, node] of [...panel.children].entries()) node.disabled = actionBlocked(actions[i]);
  }

  function showNotice(next, redraw = true) {
    notices = next;
    if (redraw) refresh();
  }

  function modeChanged(mode) {
    if (navigating) return;
    const continuingPartWork = selected === 'materials' && ['place', 'polygon', 'mask', 'overlap'].includes(mode);
    if (!continuingPartWork) trail = [];
    simple = false;
    practiceStep = null;
    if (mode === 'bones') selected = 'bones';
    else if (mode === 'pose') selected = 'pose';
    else if (mode !== 'place' || selected !== 'mesh') selected = 'materials';
    refresh();
  }

  return {
    refresh, modeChanged, setBlocked, showNotice,
    resumePractice() { practiceStep = 'pose'; refresh(); },
    reset() {
      trail = [];
      notices = [];
      const { parts, original, bones } = api.project().present;
      const empty = !parts.length && !original && !bones?.length;
      practiceStep = empty ? 'materials' : null;
      if (empty) { selected = 'materials'; simple = false; }
    },
  };
}
