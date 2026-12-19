import { base64ToBytes, bytesToBase64, sha256 } from '../../phase2a/project.mjs';
import { aspectRatios, bodyParts, countConflict, maximumSplit, partOptions, splitTargets, templateFor } from '../../phase2c/partPrompts.mjs';
import { createHairControls } from './editorHairParts.mjs';

const el = id => document.getElementById('part-materials' + (id ? '-' + id : ''));
const route = '/api/character-rig/part-materials';
const activeStates = new Set(['queued', 'running']);
const usd = value => Number(value).toFixed(4) + ' USD';
const resumeKey = 'last-rig-part-generation';
const stages = { body: '身体', hair: '髪', split: '追加分割', legacy: '個別の部位' };
const folderDate = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Tokyo' });
const promptSettingsKey = 'rig-part-prompt-defaults-v1';
const targetSelected = row => !row.field.hidden && row.field.enabled?.checked !== false;
const canAdopt = candidate => !candidate.adopted && !candidate.background && !candidate.duplicate;
const candidatesRemoved = task => task.state === 'ready' && task.returned > 0 && task.images.length === 0;

function candidateGroup(candidate) {
  const slot = candidate.task?.slot ?? candidate.source?.slot;
  if (!candidate.jobId || slot == null || candidate.task?.method === 'decompose') return null;
  return candidate.jobId + '/' + slot;
}

function countTargetParts(targets) {
  return new Set(targets.map(target => target.slot.split(':')[0])).size;
}

function node(tag, text) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  return item;
}

function label(text, control) {
  const item = node('label', text + ' ');
  if (control.tagName === 'SELECT') control.setAttribute('aria-label', text);
  item.append(control);
  return item;
}

function appendOption(select, value, name) {
  select.add(new Option(name, value));
}

function picture(source) {
  const image = new Image();
  image.src = source;
  return image.decode().then(() => image);
}

function placementFor(image, canvas, track) {
  const scale = Math.min(track.width / image.width, track.height / image.height);
  return { scale, left: track.left + (track.width - image.width * scale) / 2,
    top: track.top + (track.height - image.height * scale) / 2,
    canvasWidth: canvas.width, canvasHeight: canvas.height };
}

async function prepareOriginal(asset, chosenRatio, resolution, repairFile) {
  const image = await createImageBitmap(new Blob([base64ToBytes(asset.data)], { type: asset.mime }));
  let unpaddedMask;
  try {
    const ratio = chosenRatio === 'auto' ? aspectRatios.reduce((best, item) => {
      const distance = value => {
        const [w, h] = value.split(':').map(Number);
        return Math.abs(Math.log(w / h / (image.width / image.height)));
      };
      return distance(item) < distance(best) ? item : best;
    }, '1:1') : chosenRatio;
    const [w, h] = ratio.split(':').map(Number);
    const target = resolution === '2K' ? 2048 : 1024;
    const limit = Math.floor(target / Math.sqrt(w * h));
    const preferred = Math.ceil(Math.max(image.width / w, image.height / h));
    const units = Math.min(limit, repairFile ? Math.max(preferred, Math.ceil(512 / Math.min(w, h))) : preferred);
    const width = w * units, height = h * units;
    const scale = Math.min(width / image.width, height / image.height);
    const offsetX = (width - image.width * scale) / 2, offsetY = (height - image.height * scale) / 2;
    const buffer = node('canvas');
    buffer.width = width;
    buffer.height = height;
    const context = buffer.getContext('2d');
    context.drawImage(image, offsetX, offsetY, image.width * scale, image.height * scale);
    const png = buffer.toDataURL('image/png').split(',')[1];
    let mask = undefined;
    if (repairFile) {
      if ((repairFile.type && repairFile.type !== 'image/png') || repairFile.size > 16 * 1024 * 1024) throw new Error('16 MiB以下のPNGマスクを選んでください。');
      unpaddedMask = await createImageBitmap(repairFile);
      if (unpaddedMask.width !== image.width || unpaddedMask.height !== image.height) throw new Error('原画と同じ寸法のマスクを選んでください。');
      context.globalCompositeOperation = 'copy';
      context.fillStyle = '#000';
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = 'source-over';
      context.imageSmoothingEnabled = false;
      context.drawImage(unpaddedMask, Math.round(offsetX), Math.round(offsetY), Math.round(image.width * scale), Math.round(image.height * scale));
      mask = buffer.toDataURL('image/png').split(',')[1];
    }
    return { image: png, mask, width, height, aspectRatio: ratio, placement: { left: -offsetX / scale, top: -offsetY / scale,
      width: width / scale, height: height / scale } };
  } finally {
    image.close();
    unpaddedMask?.close();
  }
}

async function sourceInFrame(source, prepared, projectCanvas) {
  const image = await picture(source);
  const { width, height, left, top } = prepared.placement;
  const buffer = node('canvas');
  buffer.width = prepared.width;
  buffer.height = prepared.height;
  const sx = buffer.width / width, sy = buffer.height / height;
  buffer.getContext('2d').drawImage(image, -left * sx, -top * sy, projectCanvas.width * sx, projectCanvas.height * sy);
  return buffer.toDataURL('image/png').split(',')[1];
}

export function createPartMaterialDialog(api) {
  const dialog = el(''), options = el('options'), list = el('list'), reviews = el('review');
  const note = text => { el('status').textContent = text; };
  const noteConnection = text => { el('connection-status').textContent = text; };
  let session, available = false, mode, quote, currentJob, operation = false, reviewing = false, timer;
  let stage = 'body', split, splitPicture, retryTargets, sent;
  let completionBatch, repairScope, quotedRepair;
  const scopedJobs = new Map();
  let promptEdits = new Map(), conflict;
  let review = [], previousCandidates = [], originalImage, reviewCanvas, context, failed = [];
  let previewAdopted = [];
  let scopedOriginalId;
  function sourcePart() {
    const original = api.current().original;
    if (original?.source?.kind !== 'gemini') return null;
    return partOptions.find(part => part.id === original.source.part) ?? null;
  }
  const rows = [], sentTargets = new Map();
  const partChoices = new Map();
  const displayedJobs = new Map();
  const defaultPrompts = new Map();
  try {
    const saved = JSON.parse(localStorage.getItem(promptSettingsKey) ?? 'null');
    for (const key of Object.keys(stages)) {
      if (typeof saved?.prompts?.[key] === 'string') defaultPrompts.set(key, saved.prompts[key].slice(0, 1200));
    }
  } catch { /* The built-in prompts remain available. */ }

  function showNext() {
    for (const id of ['original', 'key-open', 'quote', 'start', 'complete-select-all', 'select-all', 'adopt', 'placement', 'retry']) {
      el(id).removeAttribute('data-materials-next');
    }
    const running = activeStates.has(currentJob?.status);
    const completing = Boolean(completionBatch);
    const completionCount = completionBatch?.selected.size ?? 0;
    const canReview = review.length > 0 || failed.length > 0 || (currentJob && !running);
    const step = mode !== 'ai' ? null : running ? 'quote'
      : reviewing && canReview ? 'review' : !api.current().original && !completing ? 'original'
        : session && !available ? 'key' : quote ? 'quote' : 'options';
    for (const name of ['original', 'options', 'quote']) el(name + '-step').hidden = step !== name;
    el('key-step').hidden = !(step === 'key' || (step === 'original' && session && !available));
    const scoped = !completing && stage !== 'split' && Boolean(sourcePart());
    el('stages').hidden = scoped || Boolean(repairScope) || completing || (step !== 'options' && step !== 'review');
    el('complete-parts').hidden = !api.current().original || Boolean(repairScope) || !['options', 'review'].includes(step) || completing;
    el('complete-parts').disabled = operation;
    el('complete-parts').setAttribute('aria-pressed', String(completing));
    el('complete-help').hidden = el('complete-list').hidden = !completing;
    el('complete-select-all').hidden = !completing;
    el('complete-select-all').disabled = !completing || completionCount === completionBatch.images.length;
    el('leave-completion').hidden = !completing;
    el('source-part-help').hidden = !scoped;
    el('hair').hidden = step === 'review' && !el('continue-hair').hidden;
    for (const [button, selected] of [['body', stage === 'body'], ['hair', stage === 'hair'], ['individual', stage === 'legacy']]) {
      el(button).setAttribute('aria-pressed', String(selected));
      el(button).disabled = operation;
    }
    el('targets').hidden = Boolean(repairScope) || completing || ['hair', 'split'].includes(stage) || Boolean(retryTargets);
    el('part-choices').hidden = Boolean(repairScope) || completing || scoped || stage !== 'legacy' || Boolean(retryTargets);
    el('body-settings').hidden = stage !== 'body' || Boolean(retryTargets);
    el('hair-settings').hidden = stage !== 'hair' || Boolean(retryTargets);
    el('split-settings').hidden = stage !== 'split' || Boolean(retryTargets);
    const selectedRows = rows.filter(targetSelected);
    const selectedParts = new Set(selectedRows.map(row => row.partId));
    for (const [id, choice] of partChoices) choice.checked = selectedParts.has(id);
    for (const row of selectedRows) {
      if (row.remove) row.remove.hidden = !selectedRows.some(item => item !== row && item.partId === row.partId);
    }
    el('quote').disabled = operation || !available || (completing ? completionCount === 0 :
      !api.current().original || (!repairScope && stage === 'legacy' && !retryTargets && selectedRows.length === 0));
    if (step === 'options') {
      const count = retryTargets ? countTargetParts(retryTargets)
        : stage === 'hair' ? hair.read().filter(item => item.count > 0).length
          : stage === 'split' ? 1 : selectedRows.length;
      const summary = completing ? '選択中：' + completionCount + '／' + completionBatch.images.length + '枚'
        : '選択中の部位：' + (repairScope ? 1 : count) + '部位';
      if (el('selected-count').textContent !== summary) el('selected-count').textContent = summary;
    }
    el('reference').disabled = Boolean(repairScope) || stage === 'split' || completing;
    el('manual').hidden = step !== 'key';
    for (const item of el('ai').querySelectorAll('[data-materials-step]')) {
      const active = item.dataset.materialsStep === (step === 'key' ? 'options' : step);
      if (active) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    }
    el('connection-tools').hidden = !session || (!available && !sessionStorage.getItem(resumeKey));
    el('key-replace').hidden = el('key-remove').hidden = !available;
    el('return-review').hidden = !canReview;
    el('back').hidden = running;
    el('source').hidden = completing || !api.current().original;
    el('quote-title').textContent = running ? 'AIが素材を作っています' : '料金と送信内容を確認してください';
    reviews.hidden = !(step === 'review' || (mode === 'local' && reviewing && canReview));
    if (operation) return;
    let target = step === 'original' ? 'original' : step === 'key' ? 'key-open' : step === 'options' && !el('quote').disabled
      ? 'quote'
      : step === 'quote' && quote?.allowed && !running ? 'start' : null;
    if (step === 'options' && completing && completionCount === 0) target = 'complete-select-all';
    if (!reviews.hidden) {
      if (!el('adopt').disabled) target = 'adopt';
      else if (!el('placement').hidden) target = 'placement';
      else if (!el('select-all').hidden) target = 'select-all';
      else if (failed.length) target = 'retry';
    }
    if (target) el(target).setAttribute('data-materials-next', '');
  }

  async function request(path, { post, binary, image = false } = {}) {
    if (!session || !path) {
      const sessionResponse = await fetch(route + '/session', { cache: 'no-store' });
      if (!sessionResponse.ok) throw new Error('127.0.0.1のローカル編集画面から開き直してください。');
      const info = await sessionResponse.json();
      session = info.session;
      available = info.available;
      if (info.error) note(info.error);
    }
    if (!path) return;
    const headers = { 'X-Rig-Session': session };
    let body;
    if (post !== undefined || binary !== undefined) {
      headers['Content-Type'] = binary === undefined ? 'application/json' : 'application/octet-stream';
      body = binary ?? JSON.stringify(post);
    }
    const response = await fetch(route + path, { headers, body, method: body === undefined ? 'GET' : 'POST', cache: 'no-store' });
    if (!response.ok) {
      if (response.status === 403) session = null;
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || '素材の処理を完了できませんでした。');
    }
    return image ? response.blob() : response.json();
  }

  function clearQuote() {
    quote = null;
    el('start').hidden = true;
    el('quote-limit').hidden = true;
    el('price').textContent = '';
    showNext();
  }

  function maskField() {
    el('mask-field').hidden = stage !== 'legacy' || !rows.some(row => targetSelected(row) && row.method.value === 'repair');
  }

  function addTarget(previous) {
    if (rows.length >= 128) return;
    const field = node('div');
    field.className = 'part-materials-target';
    const controls = node('div');
    controls.className = 'part-materials-settings';
    const method = node('select'), name = node('input'), prompt = node('textarea');
    name.maxLength = 80;
    prompt.maxLength = 3000;
    for (const [id, text] of [['segment', '見えている部位を切り出す'], ['edit', '隠れている部分も補う'],
      ['repair', '白黒マスクの範囲だけ補う'], ['decompose', '背景と複数の画像に分ける']]) appendOption(method, id, text);
    const partId = previous.id;
    const part = partOptions.find(item => item.id === partId);
    const partName = part.name;
    method.value = previous.method ?? (stage === 'body' ? el('body-method').value : 'edit');
    name.value = previous.name ?? partName;
    prompt.value = previous.prompt ?? templateFor(partId, name.value, method.value).text;
    function assignTemplate() { prompt.value = templateFor(partId, name.value.trim(), method.value).text; }
    method.onchange = () => { assignTemplate(); maskField(); };
    name.onchange = () => { if (prompt.value === templateFor(partId, name.defaultValue, method.value).text) assignTemplate(); name.defaultValue = name.value; };
    name.defaultValue = name.value;
    const fixed = stage !== 'split' && sourcePart();
    if (stage === 'body' && !fixed) {
      const enabled = node('input');
      enabled.type = 'checkbox';
      enabled.checked = previous.enabled !== false;
      controls.append(label(name.value, enabled));
      field.enabled = enabled;
    } else {
      controls.append(node('strong', name.value));
      if (stage !== 'body') controls.append(label('画像の作り方', method));
    }
    const details = node('details');
    details.append(node('summary', '素材名・指示を編集'), label('素材名', name), label('指示', prompt));
    field.append(controls, details);
    const row = { field, partId, method, name, prompt };
    if (stage === 'legacy' && !fixed) {
      const duplicate = node('button', '同じ部位の設定を追加');
      duplicate.type = 'button';
      duplicate.onclick = () => { addTarget({ id: partId }); clearPrompts(); };
      const remove = node('button', 'この設定を生成対象から外す');
      remove.type = 'button';
      remove.hidden = true;
      remove.onclick = () => {
        rows.splice(rows.indexOf(row), 1);
        field.remove();
        clearPrompts();
        maskField();
      };
      row.remove = remove;
      const actions = node('div');
      actions.className = 'actions';
      actions.append(duplicate, remove);
      details.append(actions);
    }
    el('targets').append(field);
    rows.push(row);
    maskField();
  }

  function clearPrompts() {
    promptEdits = new Map();
    conflict = null;
    el('conflict').hidden = true;
    el('prompts').replaceChildren();
    clearQuote();
  }

  function targetsFor(workStage, checkConflict = true) {
    const fixed = workStage !== 'split' && sourcePart();
    const extra = el('extra').value.trim();
    const counts = workStage === 'hair' ? hair.read().map(item => [item.name, item.count])
      : workStage === 'split' ? [[split.name, el('split-count').valueAsNumber]] : [];
    conflict = !retryTargets && checkConflict ? countConflict(extra, counts) ??
      [...promptEdits.values()].map(text => countConflict(text, counts)).find(Boolean) : null;
    el('conflict').hidden = !conflict;
    if (conflict) throw new Error(conflict.name + 'の希望は' + conflict.number + '枚、文章は' + conflict.stated + '枚です。使う枚数を確認してください。');
    let targets;
    if (retryTargets) targets = retryTargets.map(target => ({ ...target, prompt: [target.prompt, extra].filter(Boolean).join(' ') }));
    else if (workStage === 'hair') targets = hair.targets(extra);
    else if (workStage === 'split') {
      const count = el('split-count').valueAsNumber;
      if (!Number.isInteger(count) || count < 2 || count > maximumSplit) throw new Error('分割後の希望枚数を確認してください。');
      targets = splitTargets({ id: split.partId ?? 'custom-1', name: split.name.slice(0, 60), count, extra, row: 1, fromPart: true });
    } else {
      targets = rows.flatMap((row, index) => !targetSelected(row) ? [] : [{
        id: row.partId, name: row.name.value.trim(), method: row.method.value, slot: String(index + 1),
        prompt: [row.prompt.value, extra].filter(Boolean).join(' '),
      }]);
    }
    if (fixed && (targets.length !== 1 || targets[0].id !== fixed.id)) {
      throw new Error('生成対象は「' + fixed.name + '」に固定されています。');
    }
    return targets.map(target => ({ ...target, prompt: promptEdits.get(target.slot) ?? target.prompt }));
  }

  function selectStage(next) {
    repairScope = undefined;
    el('scoped-repair').hidden = true;
    const fixed = next !== 'split' && sourcePart();
    if (fixed) next = bodyParts.includes(fixed) || ['body-7', 'body-8'].includes(fixed.id) ? 'body' : 'legacy';
    stage = next;
    completionBatch = undefined;
    retryTargets = undefined;
    el('extra').value = defaultPrompts.get(next) ?? '';
    reviewing = false;
    for (const row of rows.splice(0)) row.field.remove();
    if (fixed) {
      const name = api.current().original.name.replace(/\.png$/i, '');
      addTarget({ ...fixed, name });
    } else if (next === 'body') {
      for (const part of bodyParts) addTarget(part);
      for (const part of partOptions.filter(item => ['body-7', 'body-8'].includes(item.id))) addTarget({ ...part, enabled: false });
    }
    el('choose-title').textContent = fixed ? '生成対象：' + api.current().original.name.replace(/\.png$/i, '')
      : stages[next] + (next === 'split' ? 'する枚数を決める' : 'のパーツを選ぶ');
    maskField();
    clearPrompts();
  }

  function showCompletionTargets() {
    el('choose-title').textContent = '前回のパーツに描き足す';
    el('complete-list').replaceChildren(...completionBatch.images.map(image => {
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = completionBatch.selected.has(image.file);
      checkbox.onchange = () => {
        if (checkbox.checked) completionBatch.selected.add(image.file);
        else completionBatch.selected.delete(image.file);
        clearQuote();
      };
      const item = node('li');
      item.append(label(image.name + '（' + image.file + '）', checkbox));
      return item;
    }));
  }

  function selectCompletion(batch) {
    previousCandidates = [];
    selectStage('legacy');
    stage = 'legacy';
    el('extra').value = '';
    completionBatch = { ...batch, selected: new Set(batch.images.map(image => image.file)) };
    showCompletionTargets();
    note('');
    clearQuote();
  }

  function setBusy(value) {
    operation = value;
    options.disabled = value;
    for (const id of ['connection', 'resume', 'original', 'psd', 'start', 'back', 'return-review']) el(id).disabled = value;
    el('start').disabled ||= !quote?.allowed;
    for (const id of ['key-open', 'key-replace', 'key-remove', 'history', 'rig', 'placement', 'continue-hair']) el(id).disabled = value;
    el('change-source').disabled = value;
    el('connection').disabled ||= !available;
    el('select-all').disabled = value || !review.some(canAdopt);
    el('adopt').disabled = value || !review.some(candidate => candidate.selected);
    el('retry').disabled = value;
    el('discard').disabled = value;
    el('open-result-folder').disabled = value;
    showNext();
  }

  async function attempt(work, report = note) {
    if (operation) return;
    setBusy(true);
    try { await work(); }
    catch (error) { report(error.message); }
    finally { setBusy(false); }
  }

  function drawReview() {
    if (!dialog.open) return;
    let preview = el('preview');
    if (!preview) {
      preview = node('canvas');
      preview.id = 'part-materials-preview';
      preview.width = 424;
      preview.height = 320;
      preview.setAttribute('aria-label', '原画と選んだパーツのプレビュー');
      el('preview-host').append(preview);
    }
    const canvas = preview.getContext('2d');
    const view = el('view').value;
    canvas.fillStyle = view === 'dark' ? '#1a2028' : view === 'light' ? '#fff' : '#dfe6ec';
    canvas.fillRect(0, 0, preview.width, preview.height);
    if (!reviewCanvas) return;
    const scale = Math.min(preview.width / reviewCanvas.width, preview.height / reviewCanvas.height);
    const x = (preview.width - reviewCanvas.width * scale) / 2, y = (preview.height - reviewCanvas.height * scale) / 2;
    if ((view === 'overlay' || view === 'original') && originalImage) {
      canvas.globalAlpha = view === 'overlay' ? 0.38 : 1;
      canvas.drawImage(originalImage, x, y, originalImage.width * scale, originalImage.height * scale);
    }
    if ((view === 'split-source' || (view === 'overlay' && stage === 'split')) && splitPicture) {
      canvas.globalAlpha = view === 'split-source' ? 1 : 0.35;
      canvas.drawImage(splitPicture, x, y, reviewCanvas.width * scale, reviewCanvas.height * scale);
    }
    const whole = ['body', 'hair', 'combined'].includes(view);
    const candidates = whole ? [...previewAdopted, ...review].sort((first, second) => {
      const depth = item => item.task?.part === 'hair-2' ? 0 : item.stage === 'hair' ? 2 : 1;
      return depth(first) - depth(second);
    }) : review;
    for (const candidate of candidates) {
      if (view === 'original' || view === 'split-source' || !candidate.picture || candidate.background ||
          (whole ? !['body', 'hair'].includes(candidate.stage) || (view !== 'combined' && candidate.stage !== view)
            : !candidate.selected)) continue;
      canvas.globalAlpha = candidate.opacity ?? 1;
      canvas.drawImage(candidate.picture, x + candidate.left * scale, y + candidate.top * scale,
        candidate.width * scale * candidate.scale, candidate.height * scale * candidate.scale);
    }
    canvas.globalAlpha = 1;
  }

  function renderList() {
    list.replaceChildren();
    const added = currentJob ? (api.adoptedSources?.() ?? []).filter(source => source.jobId === currentJob.id).length : 0;
    const removed = currentJob?.tasks.some(candidatesRemoved);
    const selectable = review.some(canAdopt);
    const selectedCount = review.filter(candidate => candidate.selected && canAdopt(candidate)).length;
    const body = currentJob?.stage === 'body';
    const canContinueHair = body && !sourcePart();
    const partLabel = body ? '身体パーツ' : '素材';
    el('review-title').textContent = added ? partLabel + 'を' + added + '枚追加しました'
      : selectable ? '追加する' + partLabel + 'を選んでください'
        : removed ? 'この生成の候補画像は削除されています' : '追加できる素材がありません';
    let help = '';
    if (selectable) {
      help = selectedCount ? selectedCount + '枚を選択中です。プレビューを見て「選んだ素材を追加」を押します。'
        : added ? '残りの候補も使う場合は、画像にチェックを入れます。'
          : '追加したい画像にチェックを入れます。「全部選択」で候補をまとめて選べます。';
    } else if (!added && removed) {
      help = '取り込み済みの素材は「閉じる」を押してレイヤー一覧で確認できます。';
    }
    el('review-help').textContent = help;
    el('review-help').hidden = !help;
    el('select-all').hidden = !selectable;
    el('select-all').disabled = operation;
    for (const candidate of review) {
      const check = node('input');
      check.type = 'checkbox';
      check.checked = candidate.selected;
      check.disabled = !canAdopt(candidate);
      check.onchange = () => {
        const group = candidateGroup(candidate);
        if (check.checked && group !== null) {
          for (const item of review) {
            if (item !== candidate && candidateGroup(item) === group) item.selected = false;
          }
        }
        candidate.selected = check.checked;
        renderList();
        candidate.checkbox?.focus();
      };
      candidate.checkbox = check;
      const rename = node('input');
      rename.value = candidate.name;
      rename.maxLength = 120;
      rename.onchange = () => { candidate.name = rename.value.trim(); };
      const details = node('details');
      details.append(node('summary', '名前と位置を調整'), label('素材名', rename));
      for (const [key, caption, step] of [['left', '左からの位置（px）', 1], ['top', '上からの位置（px）', 1],
        ['scale', '大きさの倍率', 0.01]]) {
        const input = node('input');
        input.type = 'number';
        input.step = step;
        input.value = Number(candidate[key].toFixed(4));
        input.onchange = () => {
          const value = input.valueAsNumber;
          if (Number.isFinite(value) && (key !== 'scale' || value > 0)) candidate[key] = value;
          input.value = Number(candidate[key].toFixed(4));
          drawReview();
        };
        details.append(label(caption, input));
      }
      if (candidate.task && !candidate.background) {
        const retry = node('button', 'この部位の生成条件を見直す');
        retry.type = 'button';
        retry.onclick = () => selectRetry([candidate.task], candidate.jobId);
        details.append(retry);
      }
      if (candidate.task?.prompt) details.append(node('p', candidate.task.prompt));
      const display = candidate.name + (candidate.background ? '（補完背景）' : candidate.duplicate ? '（同じ画像が返りました）' : '');
      list.append(label(display, check), node('small', candidate.width + ' × ' + candidate.height + ' px'), details);
    }
    for (const item of failed) list.append(node('p', item.name + ' · ' + item.error));
    el('adopt').hidden = !review.length;
    el('adopt').disabled = operation || !selectedCount;
    el('after-add').hidden = !added;
    el('after-add-help').textContent = canContinueHair
      ? '元の絵に合わせて、身体パーツの位置や重なりを確認します。髪も分けたい場合は、このまま髪パーツの部位選びへ進めます。'
      : '編集画面で、追加したパーツの位置や重なりを確認します。';
    el('placement').textContent = body ? '身体パーツの配置を確認する' : 'パーツの配置を確認する';
    el('placement').hidden = !added;
    el('continue-hair').hidden = !added || !canContinueHair;
    el('retry').hidden = !failed.length;
    el('discard').hidden = !currentJob || activeStates.has(currentJob.status) || !currentJob.tasks.some(task => task.images.length);
    el('open-result-folder').hidden = !currentJob;
    el('hide-source-label').hidden = currentJob?.stage !== 'split';
    el('rig').hidden = !api.current().hasParts;
    showNext();
    if (!reviews.hidden) drawReview();
  }

  async function fillLocal(result, captured) {
    const fit = !captured.original && !captured.hasParts && !captured.hasBones;
    reviewCanvas = fit ? { width: result.width, height: result.height } : captured.canvas;
    context = { ...captured, fit, nextCanvas: reviewCanvas };
    const track = { left: 0, top: 0, width: reviewCanvas.width, height: reviewCanvas.height };
    const frame = placementFor(result, reviewCanvas, track);
    const entries = await Promise.all(result.candidates.map(async candidate => {
      const shown = await picture('data:image/png;base64,' + candidate.data);
      return { ...candidate, selected: candidate.visible, picture: shown, scale: frame.scale,
        left: frame.left + candidate.left * frame.scale, top: frame.top + candidate.top * frame.scale };
    }));
    review = entries;
    previewAdopted = [];
    failed = [];
    currentJob = null;
    reviewing = true;
    renderList();
    note(entries.length + '枚の候補を読み込みました。' + result.warnings.join(' '));
  }

  async function showJob(result) {
    const project = api.current();
    if (result.projectId !== project.id || result.inputSha256 !== project.original?.sha256) {
      throw new Error('現在の原画に対応する生成結果を選んでください。');
    }
    currentJob = result;
    displayedJobs.set(result.id, result);
    if (displayedJobs.size > 24) displayedJobs.delete(displayedJobs.keys().next().value);
    const running = activeStates.has(result.status);
    el('cancel').hidden = !running;
    el('start').hidden = true;
    el('quote-limit').hidden = true;
    reviewing = false;
    setBusy(running);
    const done = result.tasks.filter(task => !['queued', 'sending'].includes(task.state)).length;
    const sending = result.tasks.find(task => task.state === 'sending');
    note(running ? done + '/' + result.tasks.length + '部位。' + (sending ? sending.name + 'の結果を待っています。' : '送信を準備しています。')
      : result.status === 'cancelled' ? '待機を中止しました。送信済みの料金はGoogle側で確認してください。'
        : result.status === 'interrupted' ? '前回の処理が中断されました。送信済みの利用額を確認してください。'
          : result.status === 'failed' ? '素材を作れませんでした。表示された理由を確認できます。' : '');
    const cost = (result.completionSource ? '前回のパーツを補完' : stages[result.stage]) + ' · ' + result.model + ' · ' + result.resolution +
      ' · 利用額（概算） ' + usd(result.spent) + (result.unknown ? '　利用額が未確認の処理を含みます' : '');
    el('price').textContent = running ? '結果を待っています。時間がかかる場合があります。' : '';
    el('review-cost').textContent = cost;
    el('review-cost').hidden = running;
    if (running) {
      clearTimeout(timer);
      if (dialog.open) timer = setTimeout(() => {
        request('/jobs/' + result.id).then(showJob).catch(error => { setBusy(false); note(error.message); });
      }, 650);
      return;
    }
    completionBatch = undefined;
    if (!context) context = api.current();
    reviewCanvas = context.canvas;
    stage = result.stage;
    if (result.split) {
      const source = api.splitSource?.(result.split.id);
      if (source) {
        split = source;
        splitPicture = await picture(source.png);
        el('hide-source').disabled = source.locked;
      }
    }
    const seen = new Set();
    const valid = new Set();
    const adopted = api.adoptedSources?.() ?? [];
    const entries = await Promise.all(result.tasks.flatMap(task => task.images.map(async (image, index) => {
      const duplicate = stage !== 'legacy' && seen.has(image.source.sha256);
      if (!image.background) seen.add(image.source.sha256);
      if (!image.background && !duplicate) valid.add(task.slot ?? task.name);
      const source = { ...image.source, stage: result.stage, jobId: result.id, part: task.part,
        slot: task.slot ?? String(result.tasks.indexOf(task) + 1), parentPartId: result.repairSource?.id ?? result.split?.id, referenceImageSha256: result.referenceSha256 };
      const added = adopted.some(item => item.jobId === source.jobId && item.slot === source.slot && item.sha256 === source.sha256);
      if (added) return null;
      const blob = await request('/jobs/' + result.id + '/images/' + image.file, { image: true });
      const data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      const frame = placementFor(image, reviewCanvas, result.placement);
      const shown = await picture('data:image/png;base64,' + data);
      const name = task.method === 'decompose' ? image.background ? '背景' : task.name + ' ' + image.index
        : task.images.length > 1 ? task.name + ' 候補' + (index + 1) : task.name;
      return { ...image, ...frame, placementHint: frame, source, data, name, picture: shown, selected: false, duplicate,
        stage: result.stage, jobId: result.id, projectId: result.projectId, task, repairSource: result.repairSource };
    })));
    const removed = result.tasks.filter(candidatesRemoved).length;
    failed = result.tasks.filter(task => !candidatesRemoved(task) && !valid.has(task.slot ?? task.name))
      .map(task => ({ ...task, error: task.error ?? (task.images.some(image => !image.background)
        ? '別の候補と同じ画像が返りました。' : '有効な画像が不足しています。') }));
    const received = result.tasks.reduce((total, task) => total + (task.returned ?? task.images.length), 0);
    const accepted = stage === 'legacy' ? entries.filter(item => item && !item.background).length : valid.size;
    el('review-cost').textContent = cost + '　希望 ' + result.tasks.length + '／返却 ' + received +
      '／有効 ' + accepted + '／不足 ' + failed.length + (removed ? '／削除済み ' + removed + '部位' : '');
    const replaced = new Set(result.tasks.map(task => task.slot));
    review = [...previousCandidates.filter(candidate => candidate.jobId !== result.id &&
      (!retryTargets || candidate.stage !== stage || !replaced.has(candidate.task?.slot))), ...entries.filter(Boolean)];
    previewAdopted = await Promise.all((api.previewParts?.() ?? []).map(async candidate => ({
      ...candidate, picture: await picture(candidate.data),
    })));
    reviewing = true;
    el('view').value = 'overlay';
    await loadHistory();
    renderList();
  }

  async function loadHistory() {
    const current = api.current();
    const history = el('history');
    history.replaceChildren(new Option('工程別の結果を選ぶ', ''));
    const jobs = await request('/history', { post: { projectId: current.id, inputSha256: current.original?.sha256 } });
    for (const job of jobs) {
      appendOption(history, job.id, (job.completionSource ? '前回のパーツを補完' : stages[job.stage]) + ' · ' + new Date(job.created).toLocaleString('ja-JP') +
        ' · ' + usd(job.spent) + (job.unknown ? '（一部未確認）' : ''));
    }
  }

  async function refreshOriginal() {
    const current = api.current();
    const nextScopedId = sourcePart() ? current.original.id : undefined;
    if (stage !== 'split' && nextScopedId !== scopedOriginalId) {
      scopedOriginalId = nextScopedId;
      selectStage('body');
    }
    el('source').textContent = current.original ? '使用する原画　' + current.original.name : '';
    originalImage = current.original
      ? await picture('data:' + current.original.mime + ';base64,' + current.original.data).catch(() => null) : null;
  }

  async function open(modeName, sourcePart) {
    repairScope = undefined;
    el('scoped-repair').hidden = true;
    mode = modeName;
    if (sourcePart) {
      split = sourcePart;
      reviewing = false;
      previousCandidates = [];
      currentJob = null;
      el('split-count').value = '3';
      el('hide-source').checked = false;
      el('hide-source').disabled = split.locked;
      selectStage('split');
      el('split-detail').textContent = split.name + 'を分けます。元の素材は保存されます。' +
        (split.rigged ? ' 新しいパーツにはボーン・メッシュ・ウェイトを再設定してください。' : '');
    } else if (mode === 'ai' && stage === 'split' && !activeStates.has(currentJob?.status)) {
      selectStage('body');
    }
    el('ai').hidden = mode !== 'ai';
    el('local').hidden = mode === 'ai';
    el('title').textContent = mode === 'ai' ? 'AIでパーツ素材を作成する' : 'PSDからパーツ素材を用意する';
    dialog.showModal();
    if (mode === 'ai' && activeStates.has(currentJob?.status)) operation = false;
    showNext();
    await attempt(async () => {
      await request();
      await refreshOriginal();
      if (mode === 'ai') {
        const current = api.current();
        if (context && (context.id !== current.id || context.original?.sha256 !== current.original?.sha256)) {
          review = [];
          failed = [];
          previousCandidates = [];
          previewAdopted = [];
          currentJob = null;
          context = null;
          reviewing = false;
          if (!sourcePart) selectStage('body');
        }
        await loadHistory();
        if (sourcePart) splitPicture = await picture(sourcePart.png);
        note('');
        if (currentJob && activeStates.has(currentJob.status)) await showJob(await request('/jobs/' + currentJob.id));
        else if (review.length && reviewCanvas) drawReview();
      } else {
        note('画像レイヤーを含むPSDを選んでください。');
        review = [];
        failed = [];
        reviewing = false;
        el('review-cost').hidden = true;
      }
    });
    if (mode === 'ai' && currentJob && activeStates.has(currentJob.status)) setBusy(true);
  }

  function selectRetry(tasks, id) {
    previousCandidates = review.filter(candidate => !candidate.adopted);
    const job = displayedJobs.get(id);
    if (job?.completionSource) {
      selectCompletion({ id: job.completionSource, images: tasks.map(task => ({ file: task.sourceFile, name: task.name })) });
      return;
    }
    const sent = sentTargets.get(id) ?? [];
    const retryStage = job?.stage ?? stage;
    if (retryStage === 'split') {
      const source = api.splitSource?.(job.split?.id);
      if (!source || source.signature !== job.split.signature) {
        note('元パーツが変わりました。レイヤー一覧から追加分割をやり直してください。');
        return;
      }
      split = source;
    }
    selectStage(retryStage);
    el('extra').value = '';
    retryTargets = tasks.filter(task => task.part).map((task, index) => {
      const inSession = sent.find(item => item.slot === task.slot);
      if (inSession) return inSession;
      const allocation = task.allocation;
      const rebuilt = allocation && splitTargets({
        ...allocation, id: task.part, row: task.slot.split(':')[0], fromPart: retryStage === 'split', method: task.method,
      })[allocation.index].prompt;
      return { id: task.part, name: task.name, method: task.method, slot: task.slot ?? String(index + 1),
        allocation, prompt: task.prompt ?? rebuilt ?? templateFor(task.part, task.name, task.method).text };
    });
    if (stage === 'legacy' && retryTargets?.length) {
      for (const row of rows.splice(0)) row.field.remove();
      for (const target of retryTargets) addTarget(target);
      retryTargets = undefined;
    }
    reviewing = false;
    clearQuote();
    el('options').scrollIntoView({ block: 'nearest' });
    note(tasks.map(task => task.name).join('、') + 'を作り直します。生成条件と料金を確認してください。');
  }

  el('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    clearTimeout(timer);
    el('preview')?.remove();
  };
  async function updateKey(action) {
    if (action === 'register') note('Windowsの入力画面にGemini APIキーを入力してください。');
    const result = await request('/credentials', { post: { action } });
    available = result.available;
    if (result.updated) noteConnection('');
    clearQuote();
    note(!result.updated ? 'APIキーの設定を中止しました。' : available
      ? 'APIキーをWindowsに保存しました。' : 'WindowsからAPIキーを削除しました。');
  }
  el('key-open').onclick = el('key-replace').onclick = () => attempt(() => updateKey('register'));
  el('key-remove').onclick = () => {
    if (window.confirm('このパソコンからGemini APIキーを削除しますか？')) void attempt(() => updateKey('remove'));
  };
  el('original').onclick = () => el('original-file').click();
  async function setOriginal(file) {
    if (!await api.importOriginal(file)) throw new Error('原画を読み込めませんでした。PNGまたはWebPを確認してください。');
    review = [];
    previousCandidates = [];
    failed = [];
    currentJob = null;
    reviewing = false;
    await refreshOriginal();
    await loadHistory();
    note('');
    clearQuote();
  }

  function recentBatch() {
    const current = api.current();
    return request('/recent-images', { post: { projectId: current.id, inputSha256: current.original?.sha256 } });
  }

  function requestSavedFolder(id) {
    return request('/jobs/' + id + '/open-folder', { post: {} });
  }

  function openSavedFolder(id, report = note) {
    if (!id) return;
    return attempt(async () => {
      await requestSavedFolder(id);
      report('エクスプローラーで保存フォルダを開きました。');
    }, report);
  }

  const folderList = el('folder-list');
  const folderConfirm = el('folder-confirm');
  const folderStatus = el('folder-status');
  const folderSelectAll = el('folder-select-all');
  const folderCopy = el('folder-copy');
  const folderSave = el('folder-save');
  const folderCopyText = el('folder-copy-text');
  function updateFolderActions() {
    const selected = folderList.selectedOptions.length;
    folderConfirm.disabled = folderList.disabled || selected !== 1;
    folderSelectAll.disabled = folderList.disabled || selected === folderList.options.length;
    folderCopy.disabled = folderList.disabled || selected === 0;
    folderSave.disabled = folderList.disabled || folderList.options.length === 0;
  }

  async function openFolderPicker() {
    folderList.replaceChildren();
    folderList.disabled = true;
    folderCopyText.hidden = true;
    updateFolderActions();
    folderStatus.textContent = '生成フォルダを読み込んでいます。';
    el('folder-dialog').showModal();
    try {
      const folders = await request('/saved-folders');
      const groups = new Map([
        ['body', Object.assign(node('optgroup'), { label: '身体パーツ' })],
        ['hair', Object.assign(node('optgroup'), { label: '髪パーツ' })],
        ['other', Object.assign(node('optgroup'), { label: 'その他の生成' })],
      ]);
      for (const folder of folders) {
        const group = groups.get(folder.stage) ?? groups.get('other');
        const title = folderDate.format(new Date(folder.created));
        const stage = group === groups.get('other') ? ' ・ ' + (stages[folder.stage] ?? 'パーツ') : '';
        const option = new Option(title + stage + ' ・ PNG ' + folder.images + '枚', folder.id);
        option.dataset.folder = folder.folder;
        group.append(option);
      }
      folderList.replaceChildren(...[...groups.values()].filter(group => group.childElementCount));
      folderList.disabled = folders.length === 0;
      folderStatus.textContent = folders.length ? '' : '保存フォルダはまだありません。';
      if (folders.length) { folderList.selectedIndex = 0; folderList.focus(); }
    } catch (error) { folderStatus.textContent = error.message; }
    finally { updateFolderActions(); }
  }

  folderList.onchange = () => {
    folderCopyText.hidden = true;
    updateFolderActions();
  };
  folderSelectAll.onclick = () => {
    for (const option of folderList.options) option.selected = true;
    folderList.onchange();
    folderStatus.textContent = folderList.options.length + '件を選択しました。';
    folderCopy.focus();
  };
  folderCopy.onclick = async () => {
    const paths = [...folderList.selectedOptions].map(option => option.dataset.folder);
    if (!paths.length) return;
    const text = paths.join('\r\n');
    folderCopyText.hidden = true;
    try {
      await navigator.clipboard.writeText(text);
      folderStatus.textContent = paths.length + '件のフォルダのパスをコピーしました。';
    } catch {
      folderCopyText.value = text;
      folderCopyText.hidden = false;
      folderCopyText.focus();
      folderCopyText.select();
      folderStatus.textContent = '選択したパスを表示しました。Ctrl+Cでコピーできます。';
    }
  };
  folderSave.onclick = async () => {
    folderList.disabled = true;
    updateFolderActions();
    try {
      const saved = await request('/saved-folders/save-paths', { post: {} });
      folderStatus.textContent = saved.count + '件のパスを保存しました。' + saved.file;
    } catch (error) { folderStatus.textContent = error.message; }
    finally {
      folderList.disabled = false;
      updateFolderActions();
    }
  };
  folderConfirm.onclick = async () => {
    folderList.disabled = true;
    updateFolderActions();
    folderStatus.textContent = '';
    try {
      await requestSavedFolder(folderList.value);
      folderStatus.textContent = 'エクスプローラーで保存フォルダを開きました。';
    } catch (error) { folderStatus.textContent = error.message; }
    finally {
      folderList.disabled = false;
      updateFolderActions();
    }
  };

  el('open-result-folder').onclick = () => openSavedFolder(currentJob?.id);
  el('change-source').onclick = () => el('original-file').click();
  el('original-file').onchange = event => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) void attempt(() => setOriginal(file));
  };
  el('manual').onclick = () => {
    dialog.close();
    api.openCutout();
  };
  el('back').onclick = () => {
    note('');
    clearQuote();
  };
  el('return-review').onclick = () => {
    reviewing = true;
    clearQuote();
    drawReview();
  };
  el('options').oninput = event => {
    if (event.target.closest('#part-materials-part-choices')) return;
    if (event.target.closest('#part-materials-prompts')) clearQuote();
    else clearPrompts();
  };
  el('body-method').oninput = event => {
    for (const row of rows) {
      const name = row.name.value.trim();
      const previous = templateFor(row.partId, name, row.method.value).text;
      row.method.value = event.target.value;
      if (row.prompt.value.startsWith(previous)) {
        row.prompt.value = templateFor(row.partId, name, row.method.value).text + row.prompt.value.slice(previous.length);
      }
    }
  };
  for (const [group, title] of [['face', '顔・表情'], ['hair', '髪'], ['head', '頭部'], ['body', '身体・衣服'], ['limb', '腕・脚'], ['custom', 'その他']]) {
    const field = node('fieldset');
    const choices = node('div');
    choices.className = 'part-materials-choice-list';
    for (const part of partOptions.filter(item => item.group === group)) {
      const check = node('input');
      check.type = 'checkbox';
      check.onchange = () => {
        const matching = rows.filter(row => row.partId === part.id);
        if (check.checked && !matching.length) addTarget(part);
        else for (const row of matching) row.field.hidden = !check.checked;
        maskField();
        clearPrompts();
      };
      partChoices.set(part.id, check);
      choices.append(label(part.name, check));
    }
    field.append(node('legend', title), choices);
    el('part-choices').append(field);
  }
  for (const ratio of aspectRatios) appendOption(el('ratio'), ratio, ratio);
  const hair = createHairControls(el, clearPrompts);
  selectStage('body');
  for (const [button, next] of [['body', 'body'], ['hair', 'hair'], ['individual', 'legacy']]) {
    el(button).onclick = () => {
      previousCandidates = review.filter(item => item.stage !== 'split' && !item.adopted);
      selectStage(next);
      note('');
    };
  }
  function selectRecentParts() {
    if (activeStates.has(currentJob?.status)) return;
    return attempt(async () => {
      const batch = await recentBatch();
      if (!batch?.images.length) throw new Error('前回保存したパーツ画像が見つかりません。');
      selectCompletion(batch);
    });
  }
  el('complete-parts').onclick = selectRecentParts;
  el('leave-completion').onclick = () => selectStage('body');
  el('complete-select-all').onclick = () => {
    completionBatch.selected = new Set(completionBatch.images.map(image => image.file));
    for (const checkbox of el('complete-list').querySelectorAll('input[type="checkbox"]')) checkbox.checked = true;
    clearQuote();
    el('quote').focus();
  };
  el('preview-prompts').onclick = () => {
    try {
      const targets = targetsFor(stage);
      el('prompts').replaceChildren(...targets.map(target => {
        const field = node('textarea');
        field.value = target.prompt;
        field.maxLength = 3000;
        field.oninput = () => { promptEdits.set(target.slot, field.value); };
        return label(target.name, field);
      }));
    } catch (error) { note(error.message); }
  };
  function saveDefaultPrompt(text) {
    if (text) defaultPrompts.set(stage, text);
    else defaultPrompts.delete(stage);
    try {
      localStorage.setItem(promptSettingsKey, JSON.stringify({ version: 1, prompts: Object.fromEntries(defaultPrompts) }));
      note(text ? 'この工程の既定の指示を保存しました。' : '既定の指示を元に戻しました。');
    } catch { note('このブラウザに指示を保存できませんでした。'); }
  }
  el('save-default').onclick = () => saveDefaultPrompt(el('extra').value.trim());
  el('reset-default').onclick = () => { el('extra').value = ''; clearPrompts(); saveDefaultPrompt(''); };
  el('use-count').onclick = () => {
    if (!conflict) return;
    const { name } = conflict;
    el('extra').value = el('extra').value.split(/(?<=[。\n])|(?=[。\n])/).filter(line =>
      !countConflict(line, [[name, conflict.number]])).join('').replace(/^[。\s]+/, '');
    clearPrompts();
    note('数字の指定を使います。追加の指示を確認してください。');
  };
  el('use-text').onclick = () => {
    if (!conflict) return;
    const { name, stated } = conflict;
    const input = stage === 'split' ? el('split-count') : [...el('hair-rows').querySelectorAll('input[type="number"]')]
      .find(box => box.getAttribute('aria-label') === name + 'の希望枚数');
    if (!input || stated < Number(input.min) || stated > Number(input.max)) {
      note('文章の枚数が入力できる範囲を超えています。指示を調整してください。');
      return;
    }
    input.value = String(stated);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    note('希望枚数を変更しました。料金を確認してください。');
  };
  el('connection').onclick = () => attempt(async () => {
    noteConnection('Geminiへの接続を確認しています。');
    const result = await request('/connection', { post: {} });
    noteConnection(result.modelAvailable ? 'Geminiに接続できました。' : '画像生成に使うモデルが見つかりませんでした。');
  }, noteConnection);
  async function prepareQuote(current, workStage, targets, resolution) {
    if (!current.original) throw new Error('先に原画を開いてください。');
    const mask = targets.some(task => task.method === 'repair') ? el('mask').files[0] : undefined;
    if (!mask && targets.some(task => task.method === 'repair')) throw new Error('補完用の白黒マスクを選んでください。');
    const referenceFile = workStage === 'split' ? undefined : el('reference').files[0];
    if (referenceFile && ((referenceFile.type && referenceFile.type !== 'image/png') || referenceFile.size > 16 * 1024 * 1024)) {
      throw new Error('16 MiB以下のPNG参照画像を選んでください。');
    }
    const prepared = await prepareOriginal(current.original, el('ratio').value, resolution, mask);
    const reference = workStage === 'split' ? await sourceInFrame(split.png, prepared, current.canvas)
      : referenceFile ? bytesToBase64(new Uint8Array(await referenceFile.arrayBuffer())) : undefined;
    return { ...prepared, inputSha256: current.original.sha256,
      projectId: current.id, targets, resolution, reference, stage: workStage,
      split: workStage === 'split' ? { id: split.id, signature: split.signature } : undefined,
      rememberPrompt: el('remember-prompt').checked };
  }

  async function quoteStage(workStage) {
    clearQuote();
    const current = api.current(), resolution = el('resolution').value;
    const batch = completionBatch;
    const scope = repairScope;
    if (scope && !api.isRepairCurrent(scope)) throw new Error('素材が変わりました。動きをチェックし直してください。');
    const targets = scope ? [{ id: scope.partId, name: scope.name, method: 'repair', slot: '1',
      prompt: '透過画像の指定範囲にある継ぎ目だけを補ってください。元の形と色を保ち、白いマスクの範囲外は変更しないでください。' }]
      : batch ? batch.images.filter(image => batch.selected.has(image.file)) : targetsFor(workStage);
    if (batch && !targets.length) throw new Error('補うパーツを選んでください。');
    const post = scope ? { image: scope.asset.data, mask: scope.maskData, inputSha256: current.original.sha256,
      projectId: current.id, resolution, aspectRatio: scope.ratio, stage: 'legacy', targets,
      placement: { left: 0, top: 0, width: scope.asset.width, height: scope.asset.height }, repairSource: scope.source }
      : batch ? { projectId: current.id, inputSha256: current.original?.sha256, resolution, completionSource: batch.id, sourceFiles: targets.map(image => image.file) }
      : await prepareQuote(current, workStage, targets, resolution);
    sent = batch ? [] : targets;
    quote = await request('/quote', { post });
    quotedRepair = scope;
    context = current;
    const partsSummary = batch ? '補うパーツ（' + targets.length + '枚）　' + targets.map(target => target.name).join('、')
      : '作る部位（' + countTargetParts(targets) + '部位）　' + targets.map(target => target.name).join('、');
    const sentItems = scope ? '選んだパーツ画像、表示した補完範囲の白黒画像、補完の指示' : batch ? '選んだパーツ画像と補完の指示'
      : ['原画', post.reference && '参照画像', post.mask && '補完範囲の白黒画像', '生成の指示'].filter(Boolean).join('・');
    const dailyUsage = [];
    if (quote.budget !== null) dailyUsage.push(usd(quote.used) + '／' + usd(quote.budget));
    if (quote.maxCalls !== null) dailyUsage.push(quote.usedCalls + '／' + quote.maxCalls + '回');
    el('price').textContent = partsSummary +
      '\n' + quote.model + ' · ' + (resolution + ' · 希望 ' + targets.length + '枚') +
      ' · ' + quote.calls + '回送信予定' +
      '\n出力予定 ' + quote.outputMin + (quote.outputMin === quote.outputMax ? '' : '〜' + quote.outputMax) + '枚' +
      '\n画像出力分の最低見積　' + usd(quote.outputFrom) +
      '\n入力と処理分を含めて確保する目安　' + usd(quote.reserve) +
      (dailyUsage.length ? '（本日 ' + dailyUsage.join('・') + '）' : '') +
      '\n最終的な請求額は Gemini の利用明細で確認できます。' +
      '\n生成を開始すると、' + sentItems + 'をGoogleに送り、料金が発生します。';
    const limits = [];
    const callsLeft = Math.max(0, quote.maxCalls - quote.usedCalls);
    if (quote.maxCalls !== null && quote.calls > callsLeft) {
      limits.push('送信は残り' + callsLeft + '回です。今回は' + quote.calls + '回必要です。');
    }
    const budgetLeft = Math.max(0, Math.round(quote.budget * 1e6) - Math.round(quote.used * 1e6));
    if (quote.budget !== null && Math.round(quote.reserve * 1e6) > budgetLeft) {
      limits.push('予算の残りは' + usd(budgetLeft / 1e6) + 'です。今回は' + usd(quote.reserve) + 'の予算枠が必要です。');
    }
    el('quote-limit').textContent = limits.join(' ') + ' 部位や枚数を減らして、料金を確認し直してください。';
    el('quote-limit').hidden = quote.allowed;
    el('start').hidden = false;
    note('');
  }
  el('quote').onclick = () => attempt(() => quoteStage(stage));
  el('start').onclick = async () => {
    if (!quote?.allowed || operation) return;
    const id = quote.id, approvedScope = quotedRepair;
    try {
      setBusy(true);
      const current = api.current();
      if (current.id !== context.id || current.original?.sha256 !== context.original?.sha256 ||
          current.canvas.width !== context.canvas.width || current.canvas.height !== context.canvas.height ||
          (stage === 'split' && api.splitSource?.(split.id, false)?.signature !== split.signature) ||
          (approvedScope && (repairScope !== approvedScope || !api.isRepairCurrent(approvedScope)))) {
        clearQuote();
        throw new Error('原画か制作範囲が変わりました。料金を確認し直してください。');
      }
      sessionStorage.setItem(resumeKey, id);
      sentTargets.set(id, sent);
      if (sentTargets.size > 16) sentTargets.delete(sentTargets.keys().next().value);
      previousCandidates = review.filter(candidate => !candidate.adopted && candidate.projectId === current.id);
      const job = await request('/start', { post: { id } });
      if (approvedScope && job.repairSource) {
        scopedJobs.set(job.id, approvedScope);
        if (scopedJobs.size > 16) scopedJobs.delete(scopedJobs.keys().next().value);
      }
      quote = null;
      await showJob(job);
    } catch (error) { setBusy(false); note(error.message); }
  };
  el('cancel').onclick = () => {
    if (!currentJob) return;
    request('/jobs/' + currentJob.id + '/cancel', { post: {} }).then(showJob).catch(error => note(error.message));
  };
  el('resume').onclick = async () => {
    if (operation) return;
    const id = sessionStorage.getItem(resumeKey);
    if (!id) { note('このタブで開始した生成はありません。'); return; }
    try {
      context = api.current();
      previousCandidates = review.filter(candidate => candidate.projectId === context.id);
      retryTargets = undefined;
      await showJob(await request('/jobs/' + id));
    }
    catch (error) { note(error.message); }
  };
  el('history').onchange = () => attempt(async () => {
    const id = el('history').value;
    if (!id) return;
    context = api.current();
    retryTargets = undefined;
    previousCandidates = review.filter(candidate => !candidate.adopted && candidate.projectId === context.id);
    setBusy(false);
    await showJob(await request('/jobs/' + id));
  });
  el('retry').onclick = () => selectRetry(failed, currentJob?.id);
  el('discard').onclick = () => attempt(async () => {
    if (!currentJob || !window.confirm('未保存の候補画像を端末から削除しますか？ 取り込んだパーツと利用履歴は残ります。')) return;
    const { id } = currentJob;
    previousCandidates = previousCandidates.filter(item => item.jobId !== id);
    await showJob(await request('/jobs/' + id + '/discard', { post: {} }));
    note('保存していた候補画像を削除しました。');
  });
  el('psd').onchange = () => attempt(async () => {
    const [file] = el('psd').files;
    if (!file) return;
    try { const captured = api.current(); await fillLocal(await request('/psd', { binary: file }), captured); }
    finally { el('psd').value = ''; }
  });
  el('view').onchange = drawReview;
  el('continue-hair').onclick = () => el('hair').click();
  el('placement').onclick = () => { dialog.close(); api.openPlacement(); };
  el('rig').onclick = () => { dialog.close(); api.openRig?.(); };
  el('select-all').onclick = () => {
    const candidates = review.filter(canAdopt);
    const selectedGroups = new Set(candidates.filter(candidate => candidate.selected).map(candidateGroup));
    for (const candidate of candidates) {
      const group = candidateGroup(candidate);
      if (group !== null && selectedGroups.has(group)) continue;
      candidate.selected = true;
      selectedGroups.add(group);
    }
    renderList();
  };
  el('adopt').onclick = () => attempt(async () => {
    const chosen = review.filter(candidate => candidate.selected && canAdopt(candidate));
    if (!chosen.length) return;
    const current = api.current();
    if (chosen.some(candidate => candidate.repairSource)) {
      const [candidate] = chosen, source = candidate.repairSource;
      const scope = scopedJobs.get(candidate.jobId);
      if (chosen.length !== 1 || !source || !scope || !api.isRepairCurrent(scope) ||
        candidate.projectId !== current.id || candidate.source.inputSha256 !== current.original?.sha256 ||
        source.id !== scope.source.id || source.sha256 !== scope.source.sha256 || source.maskSha256 !== scope.source.maskSha256) {
        throw new Error('元の素材または補完範囲を確認できません。動きをチェックし直してください。');
      }
      if (await api.adoptRepair(scope, candidate)) { scopedJobs.delete(candidate.jobId); dialog.close(); }
      return;
    }
    const mismatched = chosen.some(candidate => candidate.jobId && (current.id !== candidate.projectId ||
      current.original?.sha256 !== candidate.source.inputSha256));
    if (mismatched || !context || current.id !== context.id || current.original?.sha256 !== context.original?.sha256 ||
        current.canvas.width !== context.canvas.width || current.canvas.height !== context.canvas.height) {
      throw new Error('生成時と原画または制作範囲が異なります。元のプロジェクトを開いてください。');
    }
    const splitRun = currentJob?.stage === 'split' ? currentJob.split : null;
    if (splitRun && (chosen.some(candidate => candidate.jobId !== currentJob.id) ||
        api.splitSource?.(splitRun.id, false)?.signature !== splitRun.signature)) {
      throw new Error('元パーツが変わったか、別工程の素材が選ばれています。分割する素材を確認してください。');
    }
    const ordered = [...chosen].sort((first, second) => Number(second.task?.part === 'hair-2') - Number(first.task?.part === 'hair-2'));
    if (await api.adopt(ordered, context.fit ? context.nextCanvas : null, splitRun && { ...splitRun, hide: el('hide-source').checked })) {
      for (const item of chosen) { item.selected = false; item.adopted = true; }
      review = review.filter(item => !item.adopted);
      previewAdopted = await Promise.all((api.previewParts?.() ?? []).map(async candidate => ({
        ...candidate, picture: await picture(candidate.data),
      })));
      note('');
      renderList();
      if (mode === 'local' || stage === 'split' || (stage === 'legacy' && !currentJob?.completionSource)) dialog.close();
      else el('review-title').scrollIntoView({ block: 'start' });
    } else note('素材を追加できませんでした。画像サイズや編集画面下部のメッセージを確認してください。');
  });
  return {
    open,
    openFolderPicker,
    async openRepair(scope, mask) {
      const ratio = aspectRatios.find(value => {
        const [w, h] = value.split(':').map(Number);
        return Math.abs(scope.asset.width / scope.asset.height / (w / h) - 1) <= 0.012;
      });
      if (!ratio || scope.asset.mime !== 'image/png' || Math.min(scope.asset.width, scope.asset.height) < 512 ||
        scope.asset.width * scope.asset.height > 2048 * 2048 || !partOptions.some(part => part.id === scope.partId)) {
        throw new Error('この絵は原寸で補う条件に合いません。素材を手直ししてください。');
      }
      const canvas = new OffscreenCanvas(mask.width, mask.height), ctx = canvas.getContext('2d');
      const bitmap = ctx.createImageData(mask.width, mask.height);
      for (let i = 0; i < mask.values.length; i++) bitmap.data.set([mask.values[i], mask.values[i], mask.values[i], 255], i * 4);
      ctx.putImageData(bitmap, 0, 0);
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      if (!api.isRepairCurrent(scope)) throw new Error('素材が変わりました。');
      await open('ai');
      if (!dialog.open || activeStates.has(currentJob?.status)) return false;
      selectStage('legacy');
      repairScope = { ...scope, ratio, maskData: bytesToBase64(bytes),
        source: { id: scope.id, sha256: scope.asset.sha256, maskSha256: await sha256(bytes) } };
      el('choose-title').textContent = '不足部分を補う素材　' + scope.name;
      const preview = node('img');
      preview.src = 'data:image/png;base64,' + repairScope.maskData;
      preview.alt = '白い範囲だけ描き足す候補';
      preview.width = 160;
      const label = node('p', '白い範囲を補います。料金を確認してから生成を開始してください。');
      el('scoped-repair').replaceChildren(preview, label);
      el('scoped-repair').hidden = false;
      showNext();
      return true;
    },
    async openRecentParts() {
      await open('ai');
      if (!dialog.open) return;
      await attempt(async () => {
        const batch = await recentBatch();
        if (!batch) throw new Error('この原画で保存した候補が見つかりません。');
        context = api.current();
        await showJob(await request('/jobs/' + batch.id));
      });
    },
  };
}
