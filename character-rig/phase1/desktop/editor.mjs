import { createEditorAssembly } from './editorAssembly.mjs';
import { detectOriginalPose } from './rigPoseDetection.mjs';
import { registerImportedParts } from '../../phase-r2/state.mjs';
import { adoptCompletedPart } from '../../phase-r4/completion.mjs';
import { createEditorCanvas } from './editorCanvas.mjs';
import { createPartMaterialDialog } from './editorPartGeneration.mjs';
import { preparePartCandidates } from '../../phase2b/partCandidates.mjs';
import { createEditorTools } from './editorTools.mjs';
import { createEditorRig } from './editorRig.mjs';
import { createEditorMesh } from './editorMesh.mjs';
import { createEditorGuide } from './editorGuide.mjs';
import { changedWork } from './guideState.mjs';
import { fitDetectedHuman } from '../../phase4/fitHumanTemplate.mjs';
import {
  base64ToBytes, changePivot, editProject, exportRuntime, makePart, newProject, parseProject, readImage,
  redo, runtimeCharacter, serializeProject, undo, validPlacement, verifyProjectStructure, writeProject,
} from '../../phase2a/project.mjs';

const el = id => document.getElementById(id);
const editorTitle = document.title;
const partFields = el('part-fields');
const groupFields = el('group-fields');
let project = newProject(), selection = null, preview = null;
let busy = false, fileHandle = null, canvas, tools, rig, mesh, guide;
let automaticAvailable = false, lastExport, exportCheck, assembly;
const versions = new WeakMap();
let saved = version(project);
function version(value) {
  if (!versions.has(value)) versions.set(value, Symbol());
  return versions.get(value);
}
const unsaved = () => version(project) !== saved;
const status = message => { el('status').textContent = message; };
const selectedPart = () => project.present.parts.find(part => part.id === selection);
const selectedGroup = () => project.present.groups.find(group => group.id === selection);
const canSplit = part => Boolean(project.present.original && part);
const busyButtons = ['new', 'open', 'save', 'export', 'import-original', 'import-parts', 'group',
  'ai-part-materials-preview', 'select-recent-parts', 'import-layered-materials', 'open-saved-parts-folder', 'ai-split-part',
  'assembly-start', 'assembly-retry', 'assembly-motion', 'assembly-motion-retry', 'assembly-diagnose'];

async function automaticallyPlaceBones(asset) {
  status('原画の関節を検出しています。');
  let fitted;
  try {
    const detection = await detectOriginalPose(asset);
    fitted = fitDetectedHuman(project.present.canvas, detection);
  } catch (error) {
    if (error.code === 'unavailable') automaticAvailable = false;
    status(error.code === 'unavailable' ? '原画を読み込みました。この環境では骨格の自動配置を利用できません。'
      : '原画を読み込みました。骨格の基準になる関節を検出できませんでした。');
    return;
  }
  tools.reset();
  const { partial, ...skeleton } = fitted;
  rig.showNewSkeleton(skeleton.bones[0].id);
  update(state => Object.assign(state, skeleton, { trialPose: [] }));
  if (!partial) {
    status('原画を読み込みました。骨格を自動配置しました。');
    return;
  }
  const roles = new Set(skeleton.bones.map(bone => bone.roleId));
  const missing = [];
  for (const [side, screen] of [['right', '画面左'], ['left', '画面右']]) {
    // Report the first gap in each chain, since all following segments share it.
    const arm = [['upperArm', '肘'], ['forearm', '手首'], ['hand', '手先']];
    const leg = [['thigh', '膝'], ['shin', '足首'], ['toe', '足先']];
    for (const chain of [arm, leg]) {
      const gap = chain.find(([role]) => !roles.has(role + '.' + side));
      if (gap) missing.push(screen + 'の' + gap[1]);
    }
  }
  status('原画を読み込みました。見えている範囲の骨格を自動配置しました。' +
    (missing.length ? missing.join('、') + 'は自動で配置できませんでした。' : ''));
}

function draw() {
  const review = assembly?.frame();
  if (review) {
    canvas.render(review.state, review.project.assets, review.selected, review.tool, review.project, review.meshPose, review.meshDisplay);
    return;
  }
  const state = preview ? { ...project.present, parts: project.present.parts
    .map(part => part.id === preview.id ? preview : part) } : project.present;
  const frame = rig.rigState(state);
  canvas.render(frame.state, project.assets, selection, frame.tool ?? tools.describe(), project, frame.meshPose, mesh.describe());
}

function layerButton(item, label, type) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = type;
  button.textContent = label;
  button.setAttribute('aria-pressed', String(selection === item.id));
  button.disabled = busy || tools.pending() || rig.pending();
  button.addEventListener('click', () => select(item.id));
  return button;
}

function refresh() {
  const { parts, groups, original } = project.present;
  const list = el('layers');
  const rows = [];
  const partRow = part => layerButton(part, part.name + (part.locked ? '（ロック）' :
    part.visible ? '' : '（非表示）'), part.groupId ? 'child' : '');
  const remaining = new Map(groups.map(group => [group.id, group]));
  for (const part of parts.toReversed()) {
    if (remaining.has(part.groupId)) {
      const group = remaining.get(part.groupId);
      rows.push(layerButton(group, group.name, 'group'));
      remaining.delete(part.groupId);
    }
    rows.push(partRow(part));
  }
  for (const group of remaining.values()) rows.push(layerButton(group, group.name, 'group'));
  list.replaceChildren(...rows);
  const part = selectedPart();
  const group = selectedGroup();
  partFields.hidden = !part;
  groupFields.hidden = !group;
  el('no-selection').hidden = Boolean(part || group);
  if (part) {
    const fields = partFields.elements;
    const groupSelect = fields.namedItem('groupId');
    groupSelect.replaceChildren(new Option('なし', ''), ...groups.map(item => new Option(item.name, item.id)));
    const values = { ...part, ...part.transform, opacity: part.opacity * 100, groupId: part.groupId ?? '' };
    for (const field of partFields.querySelectorAll('input,select')) {
      if (field.type === 'checkbox') field.checked = values[field.name];
      else field.value = values[field.name];
    }
    el('transform-fields').disabled = part.locked || busy;
  }
  if (group) groupFields.elements.namedItem('name').value = group.name;
  el('original-fields').disabled = !original || busy;
  if (original) {
    el('original-visible').checked = original.visible;
    el('original-layer').value = original.layer;
    el('original-opacity').value = original.opacity * 100;
  }
  lockActions();
  tools.refresh();
  if (rig.active()) for (const button of document.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed', 'false');
  rig.refresh();
  mesh.refresh();
  guide.refresh();
  el('dirty').textContent = unsaved() ? '未保存' : '';
  draw();
}

function lockActions() {
  const reviewing = Boolean(assembly?.active());
  const editing = tools.pending() || rig.pending() || rig.fittingTemplate() || reviewing;
  for (const id of busyButtons) el(id).disabled = busy || editing;
  el('assembly-start').disabled ||= !project.present.parts.some(part => part.visible);
  el('assembly-retry').disabled ||= !selectedPart()?.visible;
  el('assembly-motion').disabled ||= !project.present.bones?.length || !project.present.parts.some(part => part.visible);
  el('assembly-motion-retry').disabled ||= !project.present.bones?.length || !selectedPart()?.visible;
  el('assembly-diagnose').disabled ||= !project.present.parts.some(part => part.visible && part.opacity > 0);
  for (const button of document.querySelectorAll('[data-mode], [data-rig-mode]')) button.disabled = reviewing;
  el('ai-split-part').hidden = !canSplit(selectedPart());
  el('undo').disabled = busy || editing || project.past.length === 0;
  el('redo').disabled = busy || editing || project.future.length === 0;
  for (const id of ['delete', 'up', 'down']) el(id).disabled = busy || editing || !selection;
  for (const row of el('layers').querySelectorAll('button')) row.disabled = busy || editing;
  partFields.inert = editing || busy || rig.active();
  groupFields.inert = editing || busy || rig.active();
  if (editing || busy) el('original-fields').disabled = true;
  guide?.setBlocked();
}

function select(id) { selection = id; rig.showPart(id); refresh(); }
function adopt(next, replacing = false) {
  const notices = !replacing && project !== next ? changedWork(project, next) : [];
  project = next;
  if (!selectedPart() && !selectedGroup()) selection = null;
  preview = null;
  if (replacing) { lastExport = exportCheck = undefined; guide.reset(); }
  guide.showNotice(notices, false);
  refresh();
}
function update(change, images) { adopt(editProject(project, change, images)); }

async function operation(action) {
  if (busy || tools.pending() || rig.pending() || rig.fittingTemplate()) return;
  busy = true;
  refresh();
  try { await action(); }
  catch (error) {
    status(error.name === 'AbortError' ? '操作をキャンセルしました。' : '操作できませんでした。' + error.message);
  } finally { busy = false; refresh(); }
}

function download(file, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const pickerType = { description: 'キャラクター編集プロジェクト', accept: { 'application/json': ['.rigproject'] } };

async function save() {
  const file = serializeProject(project);
  if (!window.showSaveFilePicker) {
    download(file, project.id + '.rigproject');
    status('ダウンロードを開始しました。保存先とファイルを確認してください。');
    return false;
  }
  const handle = fileHandle ?? await window.showSaveFilePicker({
    suggestedName: project.id + '.rigproject', types: [pickerType],
  });
  await writeProject(handle, file);
  fileHandle = handle;
  saved = version(project);
  status('プロジェクトを保存しました。');
  return true;
}

async function canReplace() {
  if (!unsaved()) return true;
  const dialog = el('unsaved');
  dialog.returnValue = 'cancel';
  const choice = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
  dialog.showModal();
  switch (await choice) {
    case 'discard': return true;
    case 'save': return save();
    default: return false;
  }
}

async function open(file, handle) {
  await loadProject(await parseProject(file), handle);
  status('プロジェクトを開きました。');
}

async function loadProject(next, handle = null) {
  await canvas.prepare(Object.values(next.assets));
  saved = version(next);
  fileHandle = handle;
  selection = null;
  tools.reset();
  rig.reset();
  canvas.clearMasks();
  adopt(next, true);
  canvas.fit();
  document.title = editorTitle;
}

function outputSignature() {
  const metadata = project.present.parts.map(part => [project.assets[part.assetId].sha256, part.cutout?.maskId]);
  return JSON.stringify([runtimeCharacter(project, []), metadata]);
}

function chooseFile(id) {
  const input = el(id);
  input.value = '';
  input.click();
}

function editPart(part, diff) {
  let next = { ...part, transform: { ...part.transform } };
  for (const [key, value] of Object.entries(diff)) {
    if (Object.hasOwn(next.transform, key)) next.transform[key] = value;
    else if (key !== 'pivotX' && key !== 'pivotY') next[key] = value;
  }
  if ('pivotX' in diff || 'pivotY' in diff) {
    next = changePivot(next, diff.pivotX ?? next.pivotX, diff.pivotY ?? next.pivotY);
  }
  if (!next.name.trim() || !validPlacement(next, project.assets[next.assetId])) throw new Error('名前または配置の値が無効です。');
  return next;
}

function insertPart(parts, part) {
  const index = part.groupId ? parts.findLastIndex(item => item.groupId === part.groupId) : -1;
  parts.splice(index < 0 ? parts.length : index + 1, 0, part);
}

async function addParts(assets, parts, nextCanvas, split) {
  const groupId = selectedGroup()?.id ?? null;
  const addsGeneratedAssets = assets.some(asset => asset.source?.kind === 'gemini');
  const base = addsGeneratedAssets && project.version < 3 ? { ...project, version: 3 } : project;
  const next = editProject(base, state => {
    const priorParts = [...state.parts];
    const addedIds = new Set(parts.map(part => part.id));
    if (nextCanvas) state.canvas = nextCanvas;
    if (split) {
      const index = state.parts.findIndex(part => part.id === split.id);
      if (index < 0 || splitSource(split.id, false)?.signature !== split.signature) throw new Error('元パーツが変わりました。');
      const parent = state.parts[index];
      if (split.hide && parent.locked) throw new Error('ロック中の元パーツは非表示にできません。');
      if (split.hide) state.parts[index] = { ...parent, visible: false };
      state.parts.splice(index + 1, 0, ...parts.map(part => ({ ...part, groupId: parent.groupId })));
    } else {
      for (const part of parts) {
        const asset = assets.find(item => item.id === part.assetId);
        if (asset?.source?.part === 'hair-2' && !groupId) state.parts.unshift({ ...part, groupId });
        else insertPart(state.parts, { ...part, groupId });
      }
    }
    registerImportedParts(state, state.parts.filter(part => addedIds.has(part.id)), priorParts,
      assets.every(asset => !asset.source));
  }, assets);
  if (assets.some(asset => asset.source)) verifyProjectStructure(next);
  await canvas.prepare(assets);
  selection = parts.at(-1).id;
  adopt(next);
  if (nextCanvas) canvas.fit();
  status(parts.length + '枚のパーツを取り込みました。');
}

function splitSource(id, render = true) {
  const state = project.present;
  const part = state.parts.find(item => item.id === id);
  if (!canSplit(part)) return null;
  const signature = JSON.stringify([part.assetId, project.assets[part.assetId].sha256, part.transform, part.x, part.y,
    part.pivotX, part.pivotY, project.masks?.[part.cutout?.maskId], part.meshId, part.name, part.groupId, part.boneId, part.locked,
    state.canvas.width, state.canvas.height]);
  const png = render ? canvas.poseThumbnail({
    canvas: state.canvas, parts: [{ ...part, meshId: undefined, visible: true, opacity: 1, blend: 'normal' }],
  }, 2048) : undefined;
  return { id, name: part.name, partId: project.assets[part.assetId].source?.part, signature, rigged: Boolean(part.boneId || part.meshId), locked: part.locked, png };
}

function adoptedSources() {
  return project.present.parts.map(part => project.assets[part.assetId]?.source).filter(Boolean);
}

function previewGeneratedParts() {
  const state = project.present;
  const original = project.assets[state.original?.assetId]?.sha256;
  const collect = predicate => state.parts.filter(part => {
    const source = project.assets[part.assetId]?.source;
    return part.visible && source?.inputSha256 === original && predicate(source);
  }).map(part => ({ ...part, meshId: undefined }));
  const make = (parts, stage, part) => ({
    data: canvas.poseThumbnail({ canvas: state.canvas, parts }, 512), stage, task: { part },
    width: state.canvas.width, height: state.canvas.height, left: 0, top: 0, scale: 1,
  });
  return [
    [collect(source => source.stage === 'hair' && source.part === 'hair-2'), 'hair', 'hair-2'],
    [collect(source => source.stage === 'body'), 'body', undefined],
    [collect(source => source.stage === 'hair' && source.part !== 'hair-2'), 'hair', undefined],
  ].flatMap(([parts, stage, part]) => parts.length ? [make(parts, stage, part)] : []);
}

function commitPart(next) {
  update(state => {
    const index = state.parts.findIndex(part => part.id === next.id);
    if (state.parts[index].groupId === next.groupId) state.parts[index] = next;
    else {
      state.parts.splice(index, 1);
      insertPart(state.parts, next);
    }
  });
}

function shiftPartOrder(state, id, direction, groupId) {
  const part = state.parts.find(item => item.id === id);
  const blocks = [];
  for (const item of state.parts) {
    const last = blocks.at(-1);
    if (item.groupId && last?.[0].groupId === item.groupId) last.push(item);
    else blocks.push([item]);
  }
  const index = blocks.findIndex(block => groupId ? block[0].groupId === groupId : block.some(item => item.id === id));
  if (index < 0) return;
  if (part?.groupId) {
    const block = blocks[index], at = block.findIndex(item => item.id === id);
    if (block[at + direction]) [block[at], block[at + direction]] = [block[at + direction], block[at]];
  } else if (blocks[index + direction]) {
    [blocks[index], blocks[index + direction]] = [blocks[index + direction], blocks[index]];
  }
  state.parts = blocks.flat();
}

function shiftLayer(direction) {
  update(state => shiftPartOrder(state, selectedPart()?.id, direction, selectedGroup()?.id));
}

async function init() {
  rig = createEditorRig({
    project: () => project, selectedPart, update, refresh, draw, status, busy: () => busy,
    download, thumbnail: frame => canvas.poseThumbnail(frame),
    onEditError(error) {
      if (error.meshPartId) guide.showNotice([{ task: 'mesh', partId: error.meshPartId, text: error.message }]);
    },
    updateLibrary(change) {
      const records = { ...project.savedPoseRecords };
      adopt(editProject(project, state => Object.assign(records, change(state)), [], {}, records));
    },
    enter() {
      if (tools.pending()) { status('編集中の操作を適用するか取り消してください。'); return false; }
      tools.reset();
      return true;
    },
  });
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.addEventListener('click', event => {
      if (!rig.active()) return;
      if (!rig.exit()) { event.stopImmediatePropagation(); return; }
      refresh();
    }, true);
  }
  tools = createEditorTools({
    project: () => project, selected: selectedPart, busy: () => busy, draw, refresh, status, lockActions,
    sourceImage: id => canvas.sourceImage(id), cancelPointer: () => canvas.cancelTool(),
    replaceMask(change) {
      adopt(editProject(project, state => {
        const index = state.parts.findIndex(part => part.id === change.part.id);
        state.parts[index] = change.part;
      }, [], change));
    },
    addMasks(changes, replaceId) {
      const additions = { masks: Object.assign({}, ...changes.map(change => change.masks)),
        tiles: Object.assign({}, ...changes.map(change => change.tiles)) };
      selection = changes[0].part.id;
      adopt(editProject(project, state => {
        const parts = changes.map(change => change.part);
        if (replaceId) state.parts.splice(state.parts.findIndex(item => item.id === replaceId), 1, ...parts);
        else for (const part of parts) insertPart(state.parts, part);
      }, [], additions));
    },
  });
  mesh = createEditorMesh({
    part: selectedPart, project: () => project, status, draw,
    canEdit: () => !busy && !rig.active() && !tools.pending() && !tools.describe(),
    commit(part, record) {
      const records = { ...project.meshRecords };
      if (record) records[record.id] = record;
      adopt(editProject(project, state => {
        const target = state.parts.find(item => item.id === part.id);
        if (record) {
          target.meshId = record.id;
          delete target.guideRigid;
          delete target.guideStatic;
        }
        else delete target.meshId;
      }, [], {}, project.savedPoseRecords, records));
    },
  });
  guide = createEditorGuide({
    project: () => project, part: selectedPart, select,
    blocked: () => busy || Boolean(assembly?.active()) || tools.pending() || rig.pending() || rig.fittingTemplate(),
    busy: () => busy,
    automaticAvailable: () => automaticAvailable,
    exportMatches() {
      if (!lastExport) return false;
      if (exportCheck?.project !== project) exportCheck = { project, matches: lastExport === outputSignature() };
      return exportCheck.matches;
    },
    partOption(key, enabled) {
      const part = selectedPart();
      if (part) update(state => {
        const target = state.parts.find(item => item.id === part.id);
        if (enabled) target[key] = true;
        else delete target[key];
      });
    },
    openSample() {
      const url = new URL(location.href);
      url.searchParams.set('sample', '1');
      window.open(url.href, '_blank', 'noopener');
    },
  });
  for (const tab of document.querySelectorAll('[data-mode], [data-rig-mode]')) {
    tab.addEventListener('click', () => {
      if (tab.getAttribute('aria-pressed') === 'true') guide.modeChanged(tab.dataset.mode ?? tab.dataset.rigMode);
    });
  }
  canvas = await createEditorCanvas(el('viewport'), {
    busy: () => busy,
    zoom: value => { el('zoom').value = Math.round(value * 100) + '％'; },
    select: id => assembly?.active() ? assembly.select(id) : select(id),
    selectVertex: mesh.selectVertex,
    meshWarnings: mesh.warnings,
    toolStart: (...args) => assembly?.active() ? assembly.startJoint(...args) : rig.active() ? rig.start(...args) : tools.start(...args),
    toolMove: (...args) => assembly?.active() ? assembly.moveJoint(...args) : rig.active() ? rig.move(...args) : tools.move(...args),
    toolHover: tools.toolHover,
    rigHover: (...args) => assembly?.active() ? '' : rig.hover(...args),
    toolEnd: commit => assembly?.active() ? assembly.finishJoint(commit) : rig.active() ? rig.end(commit) : tools.end(commit),
    preview(part, diff) {
      try {
        const next = editPart(part, diff);
        if (assembly?.active()) assembly.previewPart(next);
        else { preview = next; draw(); }
      }
      catch { preview = null; draw(); }
    },
    finish(commit) {
      if (assembly?.active()) { assembly.finishPart(commit); return; }
      const next = preview;
      preview = null;
      if (commit && next) commitPart(next);
      else refresh();
    },
  });
  assembly = createEditorAssembly({
    project: () => project, selected: () => selectedPart()?.id, status, draw, refresh, adopt, operation,
    select, shiftPartOrder,
    source: id => canvas.sourceImage(id), cancelPointer: () => canvas.cancelTool(),
    async openCompletion(base, row, draft) {
      try {
        if (project !== base || !project.present.original || row.part.locked || row.part.cutout || !row.ownedMesh) {
          throw new Error('この素材は現在の状態では自動補完できません。');
        }
        return await materialDialog.openRepair({ base, id: row.id, name: row.name,
          partId: row.asset.source?.part ?? row.tag.part, asset: row.asset }, draft);
      } catch (error) { status(error.message); return false; }
    },
    begin() {
      if (busy || tools.pending() || rig.pending() || rig.fittingTemplate()) return false;
      document.querySelector('[data-mode="place"]').click();
      return !rig.active();
    },
  });
  refresh();
  canvas.fit();
  fetch('/api/character-rig/pose').then(async response => {
    automaticAvailable = response.ok && (await response.json()).available === true;
    guide.refresh();
  }).catch(() => {});
  status('原画やパーツを取り込めます。ホイールで拡大・縮小、Space＋ドラッグで表示位置を移動します。');

  el('new').onclick = () => operation(async () => {
    if (!await canReplace()) return;
    const next = newProject();
    saved = version(next);
    fileHandle = null;
    selection = null;
    tools.reset();
    rig.reset();
    adopt(next, true);
    canvas.fit();
    document.title = editorTitle;
    status('新規プロジェクトを作成しました。');
  });
  el('open').onclick = () => {
    if (!window.showOpenFilePicker) { chooseFile('project-file'); return; }
    operation(async () => {
      const [handle] = await window.showOpenFilePicker({ types: [pickerType] });
      if (await canReplace()) await open(await handle.getFile(), handle);
    });
  };
  el('project-file').onchange = event => {
    const [file] = event.target.files;
    if (file) operation(async () => { if (await canReplace()) await open(file, null); });
  };
  el('save').onclick = () => operation(save);
  el('export').onclick = () => operation(async () => {
    download(await exportRuntime(project), project.id + '.rigpreview');
    lastExport = outputSignature();
    exportCheck = { project, matches: true };
    status('Flutter用ファイルのダウンロードを開始しました。');
  });
  el('import-original').onclick = () => chooseFile('original-file');
  el('auto-fit-human').onclick = () => operation(async () => {
    const { bones, original } = project.present;
    if (!original || bones?.length) return;
    await automaticallyPlaceBones(project.assets[original.assetId]);
  });
  el('import-rig-reference').onclick = () => chooseFile('rig-reference-file');
  el('rig-reference-file').onchange = event => {
    const [file] = event.target.files;
    if (!file) return;
    operation(async () => {
      const asset = await readImage(file);
      if (asset.mime !== 'image/png') throw new Error('骨格参照画像にはPNGを選んでください。');
      await canvas.prepare([asset]);
      update(state => {
        const { width, height } = state.canvas;
        const scale = Math.min(width / asset.width, height / asset.height);
        state.rigReference = { assetId: asset.id, scale, x: (width - asset.width * scale) / 2,
          y: (height - asset.height * scale) / 2, opacity: 0.65, visible: true, locked: false, blend: 'normal' };
      }, [asset]);
      status('骨格参照画像を読み込みました。');
    });
  };
  el('import-parts').onclick = () => chooseFile('parts-file');
  const materialDialog = createPartMaterialDialog({
    current: () => ({ id: project.id, original: project.assets[project.present.original?.assetId],
      canvas: { ...project.present.canvas }, hasParts: project.present.parts.length > 0, hasBones: Boolean(project.present.bones?.length) }),
    importOriginal,
    splitSource,
    adoptedSources,
    isRepairCurrent(scope) { return project === scope.base && Boolean(project.present.original); },
    async adoptRepair(scope, candidate) {
      let changed = false;
      await operation(async () => {
        if (project !== scope.base) throw new Error('素材が変わりました。');
        const file = new File([base64ToBytes(candidate.data)], scope.name + ' 補完.png', { type: 'image/png' });
        const asset = await readImage(file);
        const next = adoptCompletedPart(project, scope, asset, candidate.source);
        await canvas.prepare([asset]);
        if (project !== scope.base) throw new Error('素材が変わりました。');
        adopt(next);
        changed = true;
        status('補完した素材を採用しました。補完前の絵も残っています。');
      });
      return changed;
    },
    previewParts: previewGeneratedParts,
    openPlacement() {
      document.querySelector('[data-mode="place"]').click();
      status('パーツの重なりや位置を確認します。動かす準備をするときは、上の「骨格設定」に進んでください。');
    },
    openRig() {
      document.querySelector('[data-rig-mode="bones"]').click();
      if (project.present.bones?.length) status('パーツの割り当て先を確認してください。');
    },
    openCutout() {
      document.querySelector('[data-mode="polygon"]').click();
      const source = el('cut-source');
      source.value = 'original';
      source.dispatchEvent(new Event('input', { bubbles: true }));
    },
    async adopt(candidates, nextCanvas, split) {
      let added = false;
      await operation(async () => {
        const { assets, parts } = await preparePartCandidates(candidates, nextCanvas ?? project.present.canvas, undefined,
          project.assets[project.present.original?.assetId]);
        await addParts(assets, parts, nextCanvas, split);
        added = true;
      });
      return added;
    },
  });
  el('ai-part-materials-preview').onclick = () => materialDialog.open('ai');
  el('select-recent-parts').onclick = () => materialDialog.openRecentParts();
  el('open-saved-parts-folder').onclick = () => operation(() => materialDialog.openFolderPicker());
  el('ai-split-part').onclick = () => {
    try {
      const source = splitSource(selectedPart()?.id);
      if (source) void materialDialog.open('ai', source);
    } catch (error) { status(error.message); }
  };
  el('import-layered-materials').onclick = () => materialDialog.open('local');
  async function importOriginal(file) {
    if (!file) return false;
    let loaded = false;
    await operation(async () => {
      const asset = await readImage(file);
      await canvas.prepare([asset]);
      const fit = !project.present.original && project.present.parts.length === 0;
      update(state => {
        if (fit) state.canvas = { width: asset.width, height: asset.height };
        state.original = { assetId: asset.id, visible: true, opacity: 0.5, layer: 'back' };
      }, [asset]);
      loaded = true;
      if (fit) canvas.fit();
      if (el('auto-rig-original').checked && !project.present.bones?.length) await automaticallyPlaceBones(asset);
      else status('原画を読み込みました。');
    });
    return loaded;
  }
  el('original-file').onchange = event => importOriginal(event.target.files[0]);
  el('parts-file').onchange = event => {
    const files = Array.from(event.target.files);
    if (!files.length) return;
    operation(async () => {
      const assets = [];
      for (const file of files) assets.push(await readImage(file));
      const parts = assets.map(asset => makePart(asset, project.present.canvas));
      await addParts(assets, parts);
    });
  };
  el('group').onclick = () => {
    selection = 'group-' + crypto.randomUUID();
    update(state => state.groups.push({ id: selection, name: 'グループ ' + (state.groups.length + 1) }));
  };
  el('delete').onclick = () => update(state => {
    const group = selectedGroup();
    if (group) {
      state.groups = state.groups.filter(item => item.id !== selection);
      state.parts = state.parts.map(part => part.groupId === selection ? { ...part, groupId: null } : part);
    } else state.parts = state.parts.filter(part => part.id !== selection);
  });
  el('up').onclick = () => shiftLayer(1);
  el('down').onclick = () => shiftLayer(-1);
  el('undo').onclick = () => adopt(undo(project));
  el('redo').onclick = () => adopt(redo(project));
  el('fit').onclick = canvas.fit;
  el('actual').onclick = canvas.actual;
  for (const form of [partFields, groupFields]) form.onsubmit = event => event.preventDefault();
  partFields.onchange = event => {
    if (busy || tools.pending()) return;
    const field = event.target;
    const value = field.type === 'checkbox' ? field.checked : field.type === 'number' ? field.valueAsNumber : field.value;
    try {
      commitPart(editPart(selectedPart(), { [field.name]: field.name === 'opacity' ? value / 100 :
        field.name === 'groupId' ? value || null : value }));
    } catch (error) { status(error.message); refresh(); }
  };
  groupFields.onchange = event => {
    if (busy || tools.pending()) return;
    const name = event.target.value.trim();
    if (name) update(state => { state.groups.find(group => group.id === selection).name = name; });
    else refresh();
  };
  el('original-fields').onchange = () => {
    if (busy || tools.pending()) return;
    const value = el('original-opacity').valueAsNumber / 100;
    if (!(value >= 0 && value <= 1)) { refresh(); return; }
    update(state => Object.assign(state.original, { opacity: value,
      visible: el('original-visible').checked, layer: el('original-layer').value }));
  };
  window.addEventListener('beforeunload', event => {
    if (unsaved() || tools.pending() || rig.pending() || rig.fittingTemplate()) { event.preventDefault(); event.returnValue = ''; }
  });
  window.addEventListener('blur', () => {
    if (!busy && tools.pending()) tools.cancel();
    if (!busy && rig.pending()) { canvas.cancelTool(); rig.end(false); }
  });
  window.addEventListener('keydown', event => {
    if (assembly.active()) {
      if (event.key === 'Escape') el('assembly-close').click();
      return;
    }
    if (busy || event.target.closest?.('dialog')) return;
    if (rig.fittingTemplate()) {
      if (event.key === 'Escape' && rig.cancelTemplateFit()) event.preventDefault();
      return;
    }
    if (event.key === 'Alt' && rig.pending() && !event.repeat) {
      event.preventDefault();
      rig.snapModifier(true);
      return;
    }
    if (event.key === 'Escape' && rig.pending()) {
      canvas.cancelTool(); rig.end(false); event.preventDefault(); return;
    }
    if (rig.pending()) return;
    if (event.key === 'Escape' && rig.cancelPointPick()) { event.preventDefault(); return; }
    if (event.key === 'Escape' && rig.cancelPosePreview()) { event.preventDefault(); return; }
    if (tools.key(event)) { event.preventDefault(); return; }
    if (event.target.closest?.('input,select,textarea,[contenteditable]')) return;
    if (rig.key(event)) { event.preventDefault(); return; }
    if ((event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
      event.preventDefault();
      const forward = event.shiftKey || event.key.toLowerCase() === 'y';
      if (!tools.history(forward) && !tools.pending()) adopt(forward ? redo(project) : undo(project));
    }
  });
  window.addEventListener('keyup', event => {
    if (event.key === 'Alt' && rig.pending()) rig.snapModifier(event.altKey);
  });
  if (new URLSearchParams(location.search).get('sample') === '1') {
    await operation(async () => {
      const { createPracticeProject } = await import('./practiceProject.mjs');
      await loadProject(await createPracticeProject());
      guide.resumePractice();
      document.title = '設定済みサンプル - ' + editorTitle;
      status('設定済みサンプルを開きました。IK・ポーズ設定で手足の動きを試せます。');
    });
  }
}

init().catch(error => { status('編集画面を開けませんでした。' + error.message); console.error(error); });
