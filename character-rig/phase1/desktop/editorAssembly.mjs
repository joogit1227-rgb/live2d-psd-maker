import { acceptAssembly, planAssembly, refineAssembly } from '../../phase-r2/assembly.mjs';
import { placementKey } from '../../phase-r2/state.mjs';
import { acceptDeformation, planDeformation } from '../../phase-r3/deformation.mjs';
import { sourceAlphaBounds } from '../../phase-r3/evidence.mjs';
import { applyRigRepair, diagnoseRig, planRigRepair } from '../../phase-r4/rigRepair.mjs';
import { completionMask } from '../../phase-r4/completion.mjs';
import { jointKey, moveRestJoints, restGeometry, transformPartBetween } from '../../phase4/rig.mjs';
import { poseWorld } from '../../phase5/posePins.mjs';
import { detectOriginalPose } from './rigPoseDetection.mjs';
import { rigLines } from './editorRig.mjs';

const el = id => document.getElementById('assembly-' + id);
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
const labels = {
  assigned: '動かす準備ができました', candidate: 'あとで動きを設定する候補', fixed: '動かさない素材',
  unresolved: '確認が必要', preserved: '現在の設定を使用',
};

function canAdjustJoints(plan) {
  if (!plan) return false;
  const current = plan.base.present;
  return !current.bones?.length || (!current.trialPose?.length && !current.ikPins && !current.ikBends &&
    !current.poseLimits && !current.parts.some(part => part.meshId) && !Object.keys(plan.base.savedPoseRecords ?? {}).length);
}

function rasterize(asset, source, sampleMotion, measureBounds) {
  if (!source) return null;
  const factor = Math.min(1, 160 / Math.max(asset.width, asset.height));
  const width = Math.max(1, Math.round(asset.width * factor)), height = Math.max(1, Math.round(asset.height * factor));
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  if (sampleMotion) context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0, width, height);
  const raster = { width, height, imageWidth: asset.width, imageHeight: asset.height,
    data: context.getImageData(0, 0, width, height).data };
  if (measureBounds) {
    const native = new OffscreenCanvas(asset.width, Math.min(asset.height, 128)).getContext('2d', { willReadFrequently: true });
    raster.meshBounds = sourceAlphaBounds(asset.width, asset.height, (top, rows) => {
      native.clearRect(0, 0, asset.width, rows);
      native.drawImage(source, 0, top, asset.width, rows, 0, 0, asset.width, rows);
      return native.getImageData(0, 0, asset.width, rows).data;
    });
  }
  return raster;
}

export function createEditorAssembly(api) {
  let plan, abort, compare = false, jointsMode = false, drag, jointDraft, partDraft, selected;
  let motion = false, motionRest, motionPose = 0;
  let quality, originalResult = false;
  const active = () => Boolean(plan);

  function refreshPanel() {
    el('review').hidden = !plan && !abort;
    el('compare').hidden = !plan;
    el('compare').setAttribute('aria-pressed', String(compare));
    el('joints').hidden = motion || !plan?.result.present.bones?.length;
    el('motion-preview').hidden = true;
    el('front').hidden = el('back').hidden = motion;
    el('repair').hidden = !quality || !plan || Boolean(abort);
    el('repair-selected').hidden = !quality || !plan || !selected || Boolean(abort);
    el('repair-compare').hidden = !quality || !plan?.changes?.length;
    el('repair-compare').setAttribute('aria-pressed', String(originalResult));
    el('repair-compare').textContent = originalResult ? '修正後を表示する' : '修正前と比較する';
    el('completion').hidden = !quality || Boolean(abort) || !plan?.rows.find(row => row.id === selected)?.completion || !api.openCompletion;
    el('joints').textContent = canAdjustJoints(plan) ? '関節を調整する' : '骨格を確認する';
    el('joints').setAttribute('aria-pressed', String(jointsMode));
    el('joint-help').hidden = !jointsMode || !canAdjustJoints(plan);
    el('apply').hidden = !plan || plan.base === plan.result;
    el('close').textContent = abort ? '中止' : '閉じる';
    if (!plan) return;
    if (quality) { refreshQualityPanel(); return; }
    if (motion) { refreshMotionPanel(); return; }
    const target = plan.result.present.parts.find(part => part.id === selected);
    el('front').disabled = el('back').disabled = !target || target.locked;
    const count = plan.rows.filter(row => row.assignment === 'assigned').length;
    const placed = plan.rows.filter(row => row.placement === 'matched' || row.placement === 'source').length;
    const adjusted = plan.rows.filter(row => row.placement === 'manual').length;
    const open = plan.rows.filter(row => row.assignment === 'unresolved' || row.placement === 'unresolved' || row.layerWarning).length;
    el('summary').textContent = '動かす準備をした素材 ' + count + '枚。位置を自動で確認した素材 ' + placed +
      '枚。手で位置を直した素材 ' + adjusted + '枚。確認が必要な素材 ' + open + '枚。' +
      (plan.warning ? ' ' + plan.warning : '');
    el('list').replaceChildren(...plan.rows.map(row => {
      const li = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.textContent = row.name;
      button.setAttribute('aria-pressed', String(row.id === selected));
      button.onclick = () => { selected = row.id; jointsMode = false; refreshPanel(); api.draw(); };
      const reasons = [row.reason, row.placement === 'unresolved' ? '位置を確認してください。' : '',
        row.layerWarning ? '重なり順を確認してください。' : ''].filter(Boolean);
      li.append(button, document.createTextNode(' ' + labels[row.assignment] + '。' + reasons.join(' ')));
      return li;
    }));
  }

  function qualitySamples() {
    const row = plan?.rows.find(item => item.id === selected);
    return plan?.changes?.find(item => item.id === selected)?.diagnostics ?? row?.diagnostics ?? [];
  }

  function refreshQualityPanel() {
    const open = plan.rows.filter(row => row.issues.length).length;
    const count = plan.changes?.length ?? 0;
    el('summary').textContent = `確認が必要な素材 ${open}枚。修正候補 ${count}枚。` +
      (plan.joint?.reason ? ' ' + plan.joint.reason : '') +
      (plan.exhausted ? ' 一度に確認できる範囲に達しました。残りは部分ごとにやり直せます。' : '');
    el('list').replaceChildren(...plan.rows.map(row => {
      const item = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.textContent = row.name;
      button.setAttribute('aria-pressed', String(row.id === selected));
      button.onclick = () => { selected = row.id; motionPose = 0; refreshPanel(); api.draw(); };
      const changed = plan.changes?.some(change => change.id === row.id);
      const messages = [...new Set(row.issues.map(problem => problem.message))];
      item.append(button, document.createTextNode(' ' + (changed ? '修正候補があります。 ' : '') +
        (messages.join(' ') || '正常です。')));
      return item;
    }));
    const samples = qualitySamples();
    const picker = el('motion-pose');
    picker.replaceChildren(...samples.map((sample, i) => {
      const option = new Option(sample.label + (sample.limited ? `（約${Math.round(sample.actual)}°）` : ''), i);
      option.disabled = !sample.pose;
      return option;
    }));
    picker.value = motionPose;
    el('motion-preview').hidden = !samples.length;
  }

  function refreshMotionPanel() {
    const count = plan.rows.filter(row => row.mode === 'mesh').length;
    const held = plan.rows.filter(row => row.mode === 'held').length;
    el('summary').textContent = `曲がり方を確認できた素材 ${count}枚。確認が必要な素材 ${held}枚。`;
    el('list').replaceChildren(...plan.rows.map(row => {
      const item = document.createElement('li'), button = document.createElement('button');
      button.type = 'button';
      button.textContent = row.name;
      button.setAttribute('aria-pressed', String(row.id === selected));
      button.onclick = () => { selected = row.id; motionPose = 0; refreshPanel(); api.draw(); };
      item.append(button, document.createTextNode(' ' + (row.reason ??
        (row.mode === 'mesh' ? '曲げる設定を確認できます。' : '今の設定を使用します。'))));
      return item;
    }));
    const samples = plan.rows.find(row => row.id === selected && row.mode === 'mesh')?.diagnostics ?? [];
    const select = el('motion-pose');
    select.replaceChildren(...samples.map((sample, i) => {
      const reached = sample.limited ? `（約${Math.round(sample.actual)}°）` : '';
      const caution = sample.stretch && (sample.stretch[0] < 0.5 || sample.stretch[1] > 2) ? '　形を確認' : '';
      const option = new Option(sample.label + reached + caution, i);
      option.disabled = !sample.pose;
      return option;
    }));
    select.value = motionPose;
    el('motion-preview').hidden = !samples.length;
  }

  function dismiss() {
    plan = drag = partDraft = jointDraft = undefined;
    selected = undefined;
    compare = jointsMode = motion = false;
    quality = undefined;
    originalResult = false;
    motionRest = undefined;
    motionPose = 0;
    refreshPanel();
  }

  async function start(target, deform = false, diagnose = false) {
    if (abort || plan || !api.begin()) return;
    await api.operation(async () => {
      const controller = new AbortController();
      abort = controller;
      motion = deform || diagnose;
      if (diagnose) quality = {};
      const { signal } = controller, project = api.project();
      el('summary').textContent = motion ? '素材が曲がる場所と動きを確認しています。' : '原画と素材を照合しています。';
      el('list').replaceChildren();
      refreshPanel();
      try {
        const rasters = new Map(), ids = new Set(project.present.parts.filter(part => part.visible &&
          (!target || target === part.id)).map(part => part.assetId));
        if (project.present.original) ids.add(project.present.original.assetId);
        for (const id of ids) {
          signal.throwIfAborted();
          await nextFrame();
          const raster = rasterize(project.assets[id], api.source(id), motion, motion && id !== project.present.original?.assetId);
          if (raster) rasters.set(id, raster);
        }
        const prepare = motion ? planDeformation : planAssembly;
        if (diagnose) {
          quality.rasters = rasters;
          const report = await diagnoseRig(project, { rasters, signal, onPart: nextFrame });
          plan = { base: project, result: project, rows: report.rows };
          quality.report = report;
          selected = plan.rows.find(row => row.issues.length)?.id ?? plan.rows[0]?.id;
          motionRest = report.rig?.geometry;
          api.status('動きのチェックが終わりました。必要な箇所を確認してください。');
          return;
        }
        plan = await prepare(project, { rasters, detect: detectOriginalPose, signal,
          targetIds: target ? [target] : undefined, onPart: nextFrame });
        selected = plan.rows.find(row => motion ? row.mode === 'mesh' : row.assignment === 'unresolved')?.id ?? plan.rows[0]?.id;
        if (motion && plan.result.present.bones?.length) motionRest = restGeometry(plan.result.present);
        api.status(motion ? '素材の曲がり方を確認してください。' : '組み立て結果を確認してください。');
      } finally {
        abort = undefined;
        refreshPanel();
      }
    });
  }

  async function repair(onlySelected) {
    if (!quality || !plan || abort || (onlySelected && !selected)) return;
    await api.operation(async () => {
      const controller = new AbortController();
      abort = controller;
      refreshPanel();
      try {
        const project = api.project(), { signal } = controller;
        const report = onlySelected ? await diagnoseRig(project, { rasters: quality.rasters, targetIds: [selected], signal, onPart: nextFrame })
          : quality.report;
        plan = await planRigRepair(project, report, { signal, onPart: nextFrame, detect: detectOriginalPose });
        originalResult = false;
        motionPose = 0;
        if (!onlySelected && plan.changes.length) selected = plan.changes[0].id;
        api.status(plan.changes.length ? '修正候補を確かめてから確定してください。' : '安全に適用できる修正は見つかりませんでした。');
      } finally {
        abort = undefined;
        refreshPanel();
      }
    });
  }

  function frame() {
    if (!plan) return null;
    if (motion) {
      const current = originalResult ? plan.base : plan.result;
      const base = current.present;
      const samples = quality ? qualitySamples() : plan.rows.find(row => row.id === selected && row.mode === 'mesh')?.diagnostics;
      const pose = samples?.[motionPose]?.pose;
      const world = motionRest && pose && poseWorld({ ...base, trialPose: pose }, motionRest.graph);
      const parts = world ? base.parts.map(part => part.boneId == null ? part :
        transformPartBetween(part, motionRest.world.get(part.boneId), world.get(part.boneId))) : base.parts;
      const state = { ...base, parts, ...(base.original && { original: { ...base.original, visible: compare, layer: 'front', opacity: 0.55 } }) };
      if (quality && plan.joint?.point && !pose) {
        const geometry = restGeometry(base), lines = rigLines(base.bones, geometry.world);
        return { state, project: current, selected, tool: { mode: 'rig', operation: 'bones', lines, joints: [],
          fitPoints: [originalResult ? plan.joint.old : plan.joint.point] } };
      }
      const row = quality && plan.rows.find(item => item.id === selected && item.issues.length);
      const bone = row?.deformation?.chain?.b;
      const joint = bone && (world ?? motionRest?.world)?.get(bone.id);
      const bounds = row?.bounds;
      const reviewPoint = joint ? [joint.x, joint.y] : bounds && [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2];
      return { state, project: current, selected, tool: { mode: 'pose-preview', reviewPoint }, meshDisplay: { hideTriangleOverlay: true },
        meshPose: world && { parts: base.parts, rest: motionRest.world, world } };
    }
    const base = jointDraft ?? plan.result.present;
    const state = { ...base, parts: partDraft ? base.parts.map(part => part.id === partDraft.id ? partDraft : part) : base.parts };
    if (state.original) state.original = { ...state.original, visible: compare, layer: 'front', opacity: 0.55 };
    if (!jointsMode || !state.bones?.length) return { state, project: plan.result, selected, tool: { mode: 'place' } };
    const geometry = restGeometry(state), lines = rigLines(state.bones, geometry.world);
    const joints = lines.flatMap(line => ['start', 'end'].map(end => {
      const key = jointKey(line.bone.id, end);
      return { key, line, end, point: line[end], estimated: state.assembly?.joints?.[key] === 'estimated' };
    }));
    return { state, project: plan.result, selected: null,
      tool: { mode: 'rig', operation: 'bones', lines, joints, otherMidpoints: [], snapped: {},
        highlighted: new Set(selected ? [selected] : []), activeJoint: drag?.key, alpha: 0.85 } };
  }

  el('start').onclick = () => start();
  el('retry').onclick = () => start(api.selected());
  el('motion').onclick = () => start(undefined, true);
  el('motion-retry').onclick = () => start(api.selected(), true);
  el('diagnose').onclick = () => start(undefined, false, true);
  el('repair').onclick = () => repair(false);
  el('repair-selected').onclick = () => repair(true);
  el('repair-compare').onclick = () => { originalResult = !originalResult; refreshPanel(); api.draw(); };
  el('completion').onclick = async () => {
    const row = plan?.rows.find(item => item.id === selected);
    if (!row?.completion || !api.openCompletion) return;
    const draft = completionMask(row, row.completion);
    if (!draft.area) return;
    if (await api.openCompletion(plan.base, row, draft)) { dismiss(); api.refresh(); }
  };
  el('motion-pose').onchange = () => { motionPose = Number(el('motion-pose').value); api.draw(); };
  el('compare').onclick = () => { compare = !compare; refreshPanel(); api.draw(); };
  el('joints').onclick = () => { jointsMode = !jointsMode; refreshPanel(); api.draw(); };
  for (const [button, direction] of [['front', 1], ['back', -1]]) {
    el(button).onclick = () => {
      const before = plan;
      plan = refineAssembly(plan, state => api.shiftPartOrder(state, selected, direction));
      if (plan !== before) plan.rows = plan.rows.map(row => row.id === selected ? { ...row, layerWarning: false } : row);
      refreshPanel();
      api.draw();
    };
  }
  el('close').onclick = () => {
    if (abort) { abort.abort(); return; }
    api.cancelPointer();
    dismiss();
    api.refresh();
  };
  el('apply').onclick = async () => {
    if (!plan || abort) return;
    try {
      const chosenPart = selected;
      api.cancelPointer();
      const next = quality ? await applyRigRepair(api.project(), plan) : (motion ? acceptDeformation : acceptAssembly)(api.project(), plan);
      const message = quality ? '修正結果を確定しました。' : motion ? '動かす設定を確定しました。' : '組み立て結果を確定しました。';
      dismiss();
      api.adopt(next);
      if (chosenPart) api.select(chosenPart);
      api.status(message);
    } catch (error) { api.status(error.message); }
  };

  return {
    active, frame,
    select(id) { selected = id; motionPose = 0; refreshPanel(); api.draw(); },
    previewPart(part) { if (!motion) { partDraft = part; api.draw(); } },
    finishPart(commit) {
      const next = partDraft;
      partDraft = undefined;
      if (commit && next) {
        const before = plan;
        plan = refineAssembly(plan, state => {
          const index = state.parts.findIndex(part => part.id === next.id);
          if (index < 0 || state.parts[index].locked || state.parts[index].meshId ||
              placementKey(state.parts[index]) === placementKey(next)) return;
          state.parts[index] = next;
          state.assembly ??= { parts: {} };
          const record = state.assembly.parts[next.id] ??= {};
          Object.assign(record, { placement: placementKey(next), manualPlacement: true, matchImage: false });
        });
        if (plan !== before) plan.rows = plan.rows.map(row => row.id === next.id ? { ...row, placement: 'manual' } : row);
        refreshPanel();
      }
      api.draw();
    },
    startJoint(point, zoom) {
      if (!jointsMode || !canAdjustJoints(plan)) return false;
      const nearest = frame().tool.joints.find(joint => Math.hypot(joint.point[0] - point[0], joint.point[1] - point[1]) < 10 / zoom);
      if (!nearest) return false;
      drag = nearest;
      return true;
    },
    moveJoint(point) {
      if (!drag) return;
      const state = structuredClone(plan.result.present);
      try {
        moveRestJoints(state, [[drag.key, point]]);
        jointDraft = state;
        api.draw();
      } catch { api.status('この位置には関節を移動できません。'); }
    },
    finishJoint(commit) {
      const draft = jointDraft;
      drag = jointDraft = undefined;
      if (commit && draft) {
        plan = refineAssembly(plan, state => {
          state.bones = draft.bones;
          state.jointLinks = draft.jointLinks;
        });
        refreshPanel();
      }
      api.draw();
    },
  };
}
