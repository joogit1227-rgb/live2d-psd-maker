import { nextProductionStage, productionStages, stageEntry, stageLevel } from './productionStages.mjs';

const el = id => document.getElementById(id);
const levels = { required: '必須', recommended: '推奨', optional: '任意' };
const states = { done: '設定済み', review: '要確認', unset: '未設定' };
const stageNames = new Map(productionStages.map(stage => [stage.id, stage.name]));

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

export function createProductionGuide(startWork) {
  const dialog = el('production-guide'), open = el('open-production-guide'), list = el('production-stages');
  const goal = el('production-goal'), nextName = el('production-next-name');
  const nextDetail = el('production-next-detail'), nextAction = el('production-next-action');
  const refs = new Map();
  let progress, blocked = false, exampleRequest;

  function start(id) {
    if (blocked) return;
    dialog.close();
    startWork(id);
  }

  for (const stage of productionStages) {
    const card = add(list, 'li', null, 'production-stage');
    card.dataset.productionStage = stage.id;
    const heading = add(card, 'div', null, 'production-stage-heading');
    add(heading, 'h3', stage.name);
    const level = add(heading, 'span', null, 'production-label');
    const state = add(heading, 'span', stage.future ? '提供予定' : null, 'production-label');
    add(card, 'p', stage.purpose, 'production-purpose');
    if (stage.future) {
      refs.set(stage.id, { level });
      continue;
    }
    const detail = add(card, 'p', null, 'production-detail');
    const comparison = add(card, 'details', null, 'production-comparison');
    add(comparison, 'summary', '設定前後の違い');
    const descriptions = add(comparison, 'dl');
    for (const [term, text] of [['設定前', stage.before], ['設定後', stage.after]]) {
      add(descriptions, 'dt', term);
      add(descriptions, 'dd', text);
    }
    if (stage.id === 'parts') {
      const images = add(comparison, 'div', null, 'production-comparison-images');
      comparison.addEventListener('toggle', () => {
        if (!comparison.open || exampleRequest) return;
        exampleRequest = import('./practiceProject.mjs')
          .then(module => module.createPracticeProject())
          .then(project => {
            const { original, parts } = project.present;
            const arm = parts.find(part => part.name === '左腕');
            for (const [id, caption] of [[original.assetId, '下絵全体'], [arm.assetId, '分けて選べる左腕']]) {
              const asset = project.assets[id];
              const figure = add(images, 'figure');
              const image = add(figure, 'img');
              image.alt = caption;
              image.src = 'data:' + asset.mime + ';base64,' + asset.data;
              add(figure, 'figcaption', caption);
            }
          }).catch(() => {
            add(images, 'p', '比較画像を読み込めませんでした。');
          });
      });
    }
    const action = add(card, 'button');
    action.type = 'button';
    action.onclick = () => start(stage.id);
    let ai;
    if (stage.id === 'parts') {
      ai = add(card, 'button', 'AIでパーツ素材を作成する');
      ai.type = 'button';
      ai.onclick = () => {
        if (blocked) return;
        dialog.close();
        el('ai-part-materials-preview').click();
      };
    }
    refs.set(stage.id, { card, level, state, detail, action, ai });
  }

  function render() {
    if (!progress || !dialog.open) return;
    const recommended = nextProductionStage(progress, goal.value);
    for (const stage of productionStages) {
      const { card, level, state, detail, action, ai } = refs.get(stage.id);
      level.textContent = levels[stageLevel(stage, goal.value)];
      if (stage.future) continue;
      const result = progress[stage.id], entry = stageEntry(progress, stage.id);
      card.toggleAttribute('data-current-next', recommended === stage.id);
      state.dataset.productionState = result.kind;
      state.textContent = stage.id === 'export' ? result.summary : states[result.kind];
      detail.textContent = result.detail;
      action.textContent = entry !== stage.id ? stageNames.get(entry) + 'へ'
        : result.kind === 'done' ? '見直す' : 'この作業を始める';
      action.setAttribute('aria-label', stage.name + ' · ' + action.textContent);
      action.disabled = blocked;
      if (ai) ai.disabled = blocked;
    }
    nextName.textContent = recommended ? stageNames.get(recommended) : '書き出しを開始済み';
    nextDetail.textContent = recommended ? progress[recommended].detail : '選んだ目的で必要な準備がそろっています。';
    nextAction.hidden = !recommended;
    nextAction.disabled = blocked;
    nextAction.onclick = recommended ? () => start(recommended) : null;
    el('production-blocked').hidden = !blocked;
  }

  open.onclick = () => {
    dialog.showModal();
    render();
  };
  goal.onchange = render;

  return {
    update(results) { progress = results; open.disabled = false; render(); },
    setBlocked(value) {
      if (blocked === value) return;
      blocked = value;
      render();
    },
  };
}
