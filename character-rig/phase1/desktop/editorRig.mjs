import { alignRestJointHeights, degrees, evaluateBones, humanTemplate, identity, jointKey, makeBone, mapPoint,
  moveRestJoints, oppositeJoint, orderBones, poseEntries, removeBone, reparentBone, restGeometry,
  transformPartBetween, transformRestSkeleton, validateRigState } from '../../phase4/rig.mjs';
import { validateRigReference } from '../../phase2a/project.mjs';
import { automaticMidpointSource, automaticMidpointSources, jointMidpoint, snapJointPoint } from '../../phase4/jointGuides.mjs';
import { fitHumanTemplate, fitLandmarks, humanTemplateLinks } from '../../phase4/fitHumanTemplate.mjs';
import { bendDirection, chainPoints, ikChains, poseWithIk } from '../../phase5/ik.mjs';
import { limitedRotation, validLimit, withinLimit } from '../../phase5/poseConstraints.mjs';
import { changeTrialPose, distalBone, pelvisControl, reconcilePoseConstraints, resolvePose } from '../../phase5/posePins.mjs';
import { applyExactPose, resetPoseRegion } from '../../phase5/savedPoses.mjs';
import { createPoseLibrary } from './editorPoseLibrary.mjs';

export function rigLines(bones, world) {
  return bones.filter(bone => bone.visible).map(bone => {
    const pose = world.get(bone.id);
    const parent = world.get(bone.parentId);
    return { bone, start: [pose.x, pose.y], end: mapPoint(pose, bone.length, 0),
      parent: bone.parentId == null ? null : [parent.x, parent.y] };
  });
}

export function createEditorRig(api) {
  const el = id => document.getElementById(id);
  const boneFields = el('bone-fields'), poseFields = el('pose-fields');
  const referenceFields = el('rig-reference-fields');
  const formField = (form, name) => form.elements.namedItem(name);
  const buttons = [...document.querySelectorAll('[data-rig-mode]')];
  const checked = new Set();
  let mode = null, selected = null, draft = null;
  let fitting = null;
  const fittingTemplate = () => fitting !== null;
  let selectedEnd = 'start', hovered = null;
  let drawnJoints = [];
  let pickedPoints = [], pendingPoints = null;
  const hiddenMidpoints = new Set();
  const midpointSource = () => el('joint-midpoint').value;
  const effectiveMidpointSource = geometry => midpointSource() === 'auto'
    ? automaticMidpointSource(geometry, selected && jointKey(selected, selectedEnd)) : midpointSource();
  const midpoint = (geometry, includeHidden = false) => {
    const source = effectiveMidpointSource(geometry);
    return source && (includeHidden || !hiddenMidpoints.has(source)) ? jointMidpoint(geometry, source, pickedPoints) : null;
  };
  const formatted = value => Number.isFinite(value) ? value.toFixed(2) : value;
  let cachedBones, cachedGraph, cachedRest;
  let ikGeometry, ikLinks, chains, ikSelection = 'leftArm', ikHover = null, drawnIk = [];
  const measure = new URLSearchParams(location.search).has('measure');
  const empty = [];
  const present = () => api.project().present;
  const selectedBone = () => present().bones?.find(bone => bone.id === selected);
  const pending = () => draft !== null;
  const active = () => mode !== null;
  const usingIk = () => mode === 'pose' && el('pose-method').value === 'ik';
  const library = createPoseLibrary({ ...api, edit, selected: () => selected,
    canEdit: () => mode === 'pose' && !api.busy() && !draft && !fitting });

  function graphFor(bones) {
    if (bones !== cachedBones) {
      cachedBones = bones;
      cachedGraph = orderBones(bones, true);
      cachedRest = evaluateBones(cachedGraph);
    }
    return cachedGraph;
  }

  function ikFor(state) {
    const graph = graphFor(state.bones ?? empty);
    if (ikGeometry?.graph !== graph || ikLinks !== state.jointLinks) {
      ikGeometry = restGeometry(state, graph, cachedRest);
      ikLinks = state.jointLinks;
      chains = ikChains(ikGeometry);
    }
    return chains;
  }

  function ikHandle(chain, world) {
    if (!chain.a || !chain.b.visible) return null;
    const { end } = chainPoints(chain, world);
    return { ...chain, point: end };
  }

  const posedWorld = (geometry, state) => evaluateBones(geometry.graph, poseEntries(geometry.graph, state.trialPose ?? empty));
  const selectedChain = () => ikFor(present()).find(item => item.key === ikSelection);

  function syncIkCoordinates(point) {
    for (const [axis, id] of ['ik-x', 'ik-y'].entries()) el(id).value = point ? formatted(point[axis]) : '';
  }

  function refreshIk(state) {
    const enabled = usingIk();
    el('pose-method-field').hidden = mode !== 'pose';
    el('ik-fields').hidden = !enabled;
    if (!enabled) return;
    const available = ikFor(state);
    const field = el('ik-chain');
    field.replaceChildren(...available.map(chain => new Option(chain.label, chain.key)));
    field.value = ikSelection;
    const chain = available.find(item => item.key === ikSelection);
    const pin = state.ikPins?.[chain.key];
    const distal = distalBone(chain, ikGeometry);
    const world = posedWorld(ikGeometry, state);
    const angle = distal && degrees(world.get(distal.id).angle);
    const waist = pelvisControl(ikGeometry.graph, world);
    const waistStatus = waist ? waist.reason : '腰のハンドルを使うには、腰の役割を持つボーンを1本設定してください。';
    el('ik-waist-status').hidden = !waistStatus;
    el('ik-waist-status').textContent = waistStatus;
    el('ik-status').textContent = chain.reason || (state.showBones === false
      ? 'キャンバスで動かすには「骨格を表示」をオンにしてください。'
      : !chain.b.visible ? 'キャンバスで動かすには、このボーンを表示してください。'
        : pin?.point ? chain.label + 'の位置を固定しています。腰のハンドルで体を動かせます。'
          : '手足はひし形、腰は四角いハンドルをドラッグします。');
    el('ik-reset').textContent = chain.key.endsWith('Arm') ? 'この腕を初期姿勢に戻す' : 'この脚を初期姿勢に戻す';
    for (const id of ['ik-flip', 'ik-reset', 'ik-x', 'ik-y']) el(id).disabled = Boolean(chain.reason);
    for (const id of ['ik-reset', 'ik-x', 'ik-y']) el(id).disabled ||= Boolean(pin?.point);
    el('ik-pin-position').textContent = pin?.point ? '位置の固定を解除' : '位置を固定';
    el('ik-pin-position').setAttribute('aria-pressed', String(Boolean(pin?.point)));
    el('ik-pin-position').disabled = !pin?.point && Boolean(chain.reason);
    el('ik-pin-angle').textContent = pin?.angle ? '角度の固定を解除' : '今の向きを固定';
    el('ik-pin-angle').setAttribute('aria-pressed', String(Boolean(pin?.angle)));
    el('ik-pin-angle').disabled = !pin?.angle && (!distal || distal.locked);
    el('ik-apply-angle').disabled = !distal || distal.locked;
    el('ik-angle-value').disabled = !distal || distal.locked;
    el('ik-angle-value').value = distal ? formatted(pin?.angle?.worldDeg ?? angle) : '';
    el('ik-angle-status').textContent = !distal ? '手や足先のボーンがつながっていないため、位置だけ固定できます。' :
      distal.locked ? '手や足先のボーンがロックされています。' : pin?.angle ? '角度を固定しています。' : '現在 ' + formatted(angle) + '°';
    el('ik-contact').hidden = !chain.key.endsWith('Leg');
    el('ik-contact').disabled = Boolean(chain.reason || !distal || distal.locked);
    el('ik-ground').checked = state.groundGuide?.visible ?? false;
    const canContact = limb => !limb.reason && Boolean(distalBone(limb, ikGeometry) && !distalBone(limb, ikGeometry).locked);
    const [left, right] = available.filter(limb => limb.key.endsWith('Leg'));
    el('ik-contact-left').disabled = !canContact(left);
    el('ik-contact-right').disabled = !canContact(right);
    el('ik-contact-both').disabled = !canContact(left) || !canContact(right);
    el('ik-pin-hands').disabled = available.some(limb => limb.key.endsWith('Arm') && limb.reason);
    el('ik-unpin-all').disabled = !state.ikPins;
    const pins = Object.values(state.ikPins ?? {});
    el('ik-unpin-positions').disabled = !pins.some(item => item.point);
    el('ik-unpin-angles').disabled = !pins.some(item => item.angle);
    syncIkCoordinates(chain.a && chainPoints(chain, world).end);
  }

  el('pose-method').onchange = () => {
    library.cancelPreview(false);
    ikHover = null;
    api.refresh();
  };
  el('ik-chain').onchange = event => {
    ikSelection = event.target.value;
    api.refresh();
    el('ik-chain').focus();
  };
  el('ik-guides').onchange = () => api.draw();

  function ensure(state) {
    state.bones ??= [];
    state.trialPose ??= [];
    return state;
  }

  function edit(fn) {
    if (api.busy() || draft || fitting) return;
    try {
      api.update(state => {
        ensure(state);
        fn(state);
        if (mode === 'bones') {
          const released = reconcilePoseConstraints(present(), state);
          if (released.length) api.status('骨格が変わったため、固定を解除しました。' + released.join('、'));
        }
        validateRigState(state);
      });
    } catch (error) {
      api.status(error.message);
      api.refresh();
      api.onEditError?.(error);
    }
  }

  function select(id, end = 'start') {
    if (api.busy() || draft) return;
    selected = id;
    selectedEnd = end;
    api.refresh();
  }
  function exit() {
    if (draft || fitting || api.busy()) return false;
    mode = null;
    library.cancelPreview(false);
    hovered = null;
    pendingPoints = null;
    return true;
  }
  for (const button of buttons) button.onclick = () => {
    if (api.busy() || draft || fitting || !api.enter()) return;
    mode = button.dataset.rigMode;
    if (mode !== 'pose') library.cancelPreview(false);
    pendingPoints = null;
    const state = present();
    selected = selectedBone()?.id ?? api.selectedPart()?.boneId ?? state.bones?.[0]?.id ?? null;
    api.refresh();
  };

  function refresh() {
    const state = present(), bones = state.bones ?? empty;
    const graph = graphFor(bones), world = cachedRest;
    if (!graph.byId.has(selected)) selected = null;
    const bone = selectedBone(), disabled = api.busy() || pending() || fittingTemplate();
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(mode === button.dataset.rigMode));
      button.disabled = disabled;
    }
    el('bone-tools-left').hidden = el('rig-tools').hidden = !active();
    library.refresh(mode === 'pose');
    if (!active()) return;
    el('rig-mode-title').textContent = mode === 'bones' ? 'ボーン編集・初期姿勢' : 'ポーズ編集・試験姿勢';
    el('rig-tools').inert = disabled;
    el('bone-tree').inert = disabled;
    el('human-template').disabled = disabled || mode !== 'bones' || bones.length > 0;
    el('fit-human-template').disabled = disabled || mode !== 'bones' || bones.length > 0 || !state.original;
    el('auto-fit-human').disabled = disabled || mode !== 'bones' || bones.length > 0 || !state.original;
    el('fit-human-controls').hidden = !fitting;
    if (fitting) {
      const next = fitLandmarks[fitting.points.length];
      const prompt = next ? (next.required ? '' : '任意。') + next.label + 'をクリックしてください。' : '骨格を確認して確定してください。';
      el('fit-human-instruction').textContent = fitting.error ? fitting.error + '「1つ戻る」で指定し直せます。' : prompt;
      el('fit-human-back').disabled = fitting.points.length === 0;
      el('fit-human-skip').disabled = !next || next.required;
      el('fit-human-apply').disabled = !fitting.preview;
    }
    el('add-bone').disabled = disabled || mode !== 'bones';
    el('remove-bone').disabled = disabled || mode !== 'bones' || !bone || bone.locked;
    el('show-bones').checked = state.showBones ?? true;
    el('bone-opacity').value = String((state.boneOpacity ?? 0.85) * 100);
    el('rest-controls').hidden = mode !== 'bones';
    el('rig-reference-tools').hidden = mode !== 'bones';
    referenceFields.hidden = !state.rigReference;
    syncReference(state.rigReference);
    const referenceOption = el('rest-tool').querySelector('[value="reference"]');
    referenceOption.disabled = !state.rigReference?.visible || state.rigReference.locked;
    if (referenceOption.disabled && el('rest-tool').value === 'reference') el('rest-tool').value = 'joint';
    el('symmetry-axis').value = formatted(fitting?.preview?.symmetryAxis ?? state.symmetryAxis ?? state.canvas.width / 2);
    el('symmetry-axis').disabled = el('joint-link').value !== 'xy';
    const geometry = mode === 'bones' ? restGeometry(state, graph, world) : null;
    const source = geometry && effectiveMidpointSource(geometry);
    const midpointButton = el('toggle-midpoint');
    midpointButton.hidden = !geometry || !midpoint(geometry, true);
    midpointButton.textContent = hiddenMidpoints.has(source) ? 'この中間点を再表示' : 'この中間点を隠す';
    el('pick-midpoint').setAttribute('aria-pressed', String(pendingPoints !== null));
    el('use-midpoint-axis').disabled = !geometry || !['shoulders', 'hips', 'custom'].includes(midpointSource()) ||
      !midpoint(geometry);
    const hasPair = geometry && selected && oppositeJoint(geometry, jointKey(selected, selectedEnd));
    el('copy-joint-height').disabled = el('average-joint-height').disabled = !hasPair;
    el('average-all-heights').disabled = !geometry ||
      ![...geometry.points.keys()].some(key => oppositeJoint(geometry, key));
    el('rest-tool-help').textContent = {
      joint: '関節をドラッグします。重なっている場合は一覧でボーンを選べます。',
      move: 'キャンバスをドラッグすると骨格全体が移動します。',
      scale: '上へドラッグすると拡大、下へドラッグすると縮小します。',
      reference: '参照画像をドラッグして位置を合わせます。倍率は参照画像の欄で変更できます。',
    }[el('rest-tool').value];
    const rows = [];
    function appendBranch(item, level) {
      const button = document.createElement('button');
      button.textContent = item.name + (item.locked ? '（ロック）' : item.visible ? '' : '（非表示）');
      button.style.marginInlineStart = Math.min(level - 1, 8) * 9 + 'px';
      button.setAttribute('aria-pressed', String(item.id === selected));
      button.onclick = () => select(item.id);
      rows.push(button);
      for (const child of graph.children.get(item.id) ?? []) appendBranch(child, level + 1);
    }
    for (const item of bones) if (item.parentId === null) appendBranch(item, 1);
    el('bone-tree').replaceChildren(...rows);
    boneFields.hidden = mode !== 'bones' || !bone;
    poseFields.hidden = mode !== 'pose' || !bone || usingIk();
    refreshIk(state);
    el('pose-actions').hidden = mode !== 'pose';
    el('pose-limits').hidden = mode !== 'pose' || !bone;
    if (mode === 'pose' && bone) {
      const limit = state.poseLimits?.[bone.id];
      const current = state.trialPose?.find(item => item.boneId === bone.id)?.rotationDeg ?? 0;
      el('pose-limit-name').textContent = bone.name + '　現在 ' + formatted(limitedRotation(current, limit)) + '°';
      el('pose-limit-enabled').checked = limit?.enabled ?? false;
      el('pose-limit-min').value = limit?.minDeg ?? -180;
      el('pose-limit-max').value = limit?.maxDeg ?? 180;
      el('pose-limit-save').disabled = bone.locked;
      el('pose-limit-clear').disabled = bone.locked || !limit;
    }
    el('binding-fields').hidden = mode !== 'bones';
    if (bone) {
      const start = world.get(bone.id), end = mapPoint(start, bone.length, 0);
      const parent = formField(boneFields, 'parentId');
      parent.replaceChildren(new Option('なし（ルート）', ''), ...bones.filter(item => item.id !== bone.id)
        .map(item => new Option(item.name, item.id)));
      const values = { ...bone, roleId: bone.roleId ?? '', parentId: bone.parentId ?? '',
        startX: start.x, startY: start.y, endX: end[0], endY: end[1] };
      for (const field of boneFields.querySelectorAll('input,select')) {
        if (field.id === 'joint-end') { field.value = selectedEnd; continue; }
        field.disabled = bone.locked && !['locked', 'visible'].includes(field.name);
        if (field.type === 'checkbox') field.checked = values[field.name];
        else field.value = field.type === 'number' ? formatted(values[field.name]) : values[field.name];
      }
      el('mirror-bone').disabled = bone.locked || !mirrorTarget(bone, bones);
      el('pose-bone-name').textContent = bone.name;
      const trial = state.trialPose?.find(item => item.boneId === selected);
      el('pose-root').hidden = bone.parentId !== null;
      for (const input of poseFields.querySelectorAll('input')) {
        input.value = formatted(trial?.[input.name] ?? 0);
        input.disabled = bone.locked;
      }
      el('reset-bone-pose').disabled = bone.locked;
    }
    const activePart = api.selectedPart();
    const linked = activePart && graph.byId.get(activePart.boneId);
    const count = state.parts.filter(part => part.boneId === selected).length;
    el('binding-status').textContent = (bone ? bone.name + 'の割り当て: ' + count + '枚。' : '割り当て先のボーンを選んでください。') +
      (activePart ? ' ' + activePart.name + ' → ' + (linked?.name ?? '未割り当て') : '');
    const parts = state.parts.filter(part => !el('unbound-only').checked || part.boneId == null);
    el('binding-parts').replaceChildren(...parts.map(part => {
      const label = document.createElement('label');
      label.className = 'toggle';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = checked.has(part.id);
      box.onchange = () => { if (box.checked) checked.add(part.id); else checked.delete(part.id); };
      const labelText = part.name + ' — ' + (graph.byId.get(part.boneId)?.name ?? '未割り当て');
      label.append(box, labelText);
      return label;
    }));
    el('bind-parts').disabled = !bone || bone.locked;
  }

  function showPart(id) {
    if (!active() || !id) return;
    checked.clear();
    const part = present().parts.find(item => item.id === id);
    if (part) {
      checked.add(id);
      if (part.boneId != null) selected = part.boneId;
    }
  }

  function rigState(state) {
    if (!active()) return { state, tool: null };
    if (mode === 'pose') {
      const preview = library.previewFrame(state);
      if (preview) return { state: preview, meshPose: preview.meshPose, tool: { mode: 'pose-preview' } };
    }
    let posed = fitting?.preview ? { ...state, ...fitting.preview } : state;
    if (draft?.state) posed = draft.state;
    const bones = posed.bones ?? empty, graph = graphFor(bones), rest = cachedRest;
    const world = mode === 'pose' ? draft?.ikResult?.world ?? evaluateBones(graph, poseEntries(graph, posed.trialPose ?? empty)) : rest;
    const parts = mode === 'pose' ? state.parts.map(part => part.boneId == null ? part :
      transformPartBetween(part, rest.get(part.boneId), world.get(part.boneId))) : state.parts;
    const lines = rigLines(bones, world);
    const shown = posed.showBones ?? true;
    const ikActive = usingIk();
    const selectedLine = ikActive ? null : selected;
    drawnIk = shown && (ikActive || (mode === 'pose' && state.ikPins)) ? ikFor(state).map(chain => {
      const pin = state.ikPins?.[chain.key];
      if (!ikActive && !pin) return null;
      const handle = ikHandle(chain, world);
      if (!handle) return null;
      return { ...handle, pinned: Boolean(pin?.point), anglePinned: Boolean(pin?.angle) };
    }).filter(Boolean) : [];
    const waist = ikActive && shown && pelvisControl(graph, world);
    if (waist) drawnIk.push(waist);
    const limited = state.poseLimits?.[selected];
    const arcBone = graph.byId.get(selected);
    const arc = mode === 'pose' && shown && limited?.enabled && el('pose-limit-arc').checked && arcBone &&
      { center: world.get(selected), min: limited.minDeg, max: limited.maxDeg,
        angle: world.get(arcBone.parentId).angle + arcBone.rotationDeg % 360 * Math.PI / 180 };
    let ikGuide;
    if (ikActive && shown && el('ik-guides').checked) {
      const chain = selectedChain();
      if (chain.a) {
        const points = chainPoints(chain, world);
        ikGuide = { ...points, inner: Math.abs(chain.a.length - chain.b.length), outer: chain.a.length + chain.b.length,
          direction: draft?.ikResult?.solution?.bend ?? bendDirection(points.base, points.joint, points.end) ??
            posed.ikBends?.[chain.key]?.direction ?? chain.defaultBend };
      }
    }
    const geometry = mode === 'bones' && shown && !fitting ? restGeometry(posed, graph, rest) : null;
    const activeJoint = selected && jointKey(selected, selectedEnd);
    const paired = geometry && activeJoint && oppositeJoint(geometry, activeJoint);
    const joints = geometry ? lines.flatMap(line =>
      ['start', 'end'].map(end => ({ key: jointKey(line.bone.id, end), line, end, point: line[end] }))) : [];
    drawnJoints = joints;
    const jointDrag = draft?.operation === 'joint' ? draft : null;
    const otherMidpoints = geometry && midpointSource() === 'auto'
      ? automaticMidpointSources
        .filter(source => source !== effectiveMidpointSource(geometry) && !hiddenMidpoints.has(source))
        .map(source => jointMidpoint(geometry, source, pickedPoints)).filter(Boolean) : [];
    return { state: { ...state, parts }, meshPose: { rest, world: mode === 'pose' ? world : undefined, parts: state.parts },
      tool: { mode: 'rig', operation: mode, lines: (shown || fitting) ? lines : [], joints,
      fitPoints: fitting?.points.filter(Boolean),
      ikHandles: drawnIk, ikSelection: ikActive ? ikSelection : null, ikHover, ikGuide, ikDragging: draft?.operation === 'ik',
      ikDrag: draft?.ikResult?.solution,
      ikBlocked: draft?.ikBlocked,
      waistRequest: draft?.ikBlocked && draft.waistTarget,
      groundY: ikActive && state.groundGuide?.visible ? draft?.groundY ?? state.groundGuide.y : null,
      poseLimitArc: arc,
      ikSolveMs: draft?.ikSolveMs,
      activeJoint, paired, hovered, reference: mode === 'bones' ? posed.rigReference : null,
      axis: mode === 'bones' && el('show-symmetry-axis').checked ? posed.symmetryAxis ?? state.canvas.width / 2 : null,
      guideY: paired ? jointDrag ? jointDrag.guides.y.find(guide => guide.id === 'opposite')?.value : geometry.points.get(paired)[1] : null,
      midpoint: geometry ? jointDrag ? jointDrag.midpoint : midpoint(geometry) : null,
      otherMidpoints,
      pickPoint: geometry ? pendingPoints?.[0] : null,
      snapped: jointDrag?.snapped ?? {},
      alpha: posed.boneOpacity ?? 0.85, selected: selectedLine,
      highlighted: new Set(parts.filter(part => selectedLine && part.boneId === selectedLine)
        .map(part => part.id)) } };
  }

  function syncGeometry(state) {
    const graph = graphFor(state.bones);
    const bone = graph.byId.get(selected);
    if (!bone) return;
    const start = cachedRest.get(bone.id), end = mapPoint(start, bone.length, 0);
    for (const [name, value] of Object.entries({ startX: start.x, startY: start.y,
      endX: end[0], endY: end[1], length: bone.length, rotationDeg: bone.rotationDeg })) {
      formField(boneFields, name).value = formatted(value);
    }
  }

  function syncReference(reference) {
    if (!reference) return;
    for (const field of referenceFields.querySelectorAll('input,select')) {
      const value = reference[field.name];
      if (field.type === 'checkbox') field.checked = value;
      else if (field.type === 'number') field.value = formatted(value * (['scale', 'opacity'].includes(field.name) ? 100 : 1));
      else field.value = value;
      field.disabled = reference.locked && ['x', 'y', 'scale'].includes(field.name);
    }
  }

  function trialChange(state, bone, changes) {
    if (changes.rotationDeg !== undefined && !withinLimit(changes.rotationDeg, state.poseLimits?.[bone.id])) {
      changes.rotationDeg = limitedRotation(changes.rotationDeg, state.poseLimits[bone.id]);
      api.status('設定した回転範囲の端に達しました。');
    }
    state.trialPose = changeTrialPose(state, bone.id, changes);
  }

  function checkFk(state, fkId) {
    const original = present();
    if (original.ikPins || original.poseLimits) {
      const all = ikFor(original);
      applyIk(state, resolvePose(state, ikGeometry, all, posedWorld(ikGeometry, original), { fkId }));
    }
  }

  el('pose-limit-save').onclick = () => edit(state => {
    const bone = selectedBone();
    if (!bone || bone.locked || mode !== 'pose') return;
    const limit = { enabled: el('pose-limit-enabled').checked,
      minDeg: el('pose-limit-min').valueAsNumber, maxDeg: el('pose-limit-max').valueAsNumber };
    if (!validLimit(limit)) throw new Error('下限は−180°から180°、上限は下限以上で、範囲は360°以内にしてください。');
    const current = state.trialPose.find(item => item.boneId === bone.id)?.rotationDeg ?? 0;
    if (!withinLimit(current, limit)) throw new Error('現在の角度を含む範囲を指定してください。');
    state.poseLimits = { ...state.poseLimits, [bone.id]: limit };
  });
  el('pose-limit-clear').onclick = () => edit(state => {
    if (!selectedBone()?.locked && state.poseLimits) {
      delete state.poseLimits[selected];
      if (!Object.keys(state.poseLimits).length) delete state.poseLimits;
    }
  });
  el('pose-limit-arc').onchange = () => api.draw();
  el('ik-ground').onchange = event => edit(state => {
    state.groundGuide = { y: state.groundGuide?.y ?? state.canvas.height * 0.85, visible: event.target.checked };
  });

  function hitGround(point, scale) {
    const state = present(), ground = state.groundGuide;
    return ground?.visible && el('ik-more').open && point[0] >= 0 && point[0] <= state.canvas.width &&
      Math.abs(point[1] - ground.y) * scale[1] <= 8;
  }

  function segmentDistance(point, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len)) : 0;
    return Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dy * t);
  }

  function start(point, zoom, _time, screenScale = [zoom, zoom]) {
    if (library.previewing()) return false;
    if (fitting) {
      if (!fitLandmarks[fitting.points.length]) return false;
      const current = present(), original = api.project().assets[current.original.assetId];
      const width = Math.min(current.canvas.width, original.width), height = Math.min(current.canvas.height, original.height);
      if (point[0] < 0 || point[0] > width || point[1] < 0 || point[1] > height) {
        api.status('原画の範囲内をクリックしてください。');
        return false;
      }
      fitting.points.push(point);
      refreshTemplateFit();
      return false;
    }
    const { tool } = rigState(present());
    if (usingIk()) {
      const hit = hitIk(point, screenScale);
      if (!hit) {
        if (!hitGround(point, screenScale)) return false;
        draft = { operation: 'ground', origin: point, groundY: present().groundGuide.y };
        api.refresh();
        return true;
      }
      if (hit.key !== 'pelvis') ikSelection = hit.key;
      if (hit.reason) { api.refresh(); api.status(hit.reason); return false; }
      if (hit.pinned) { api.refresh(); api.status('固定した位置を動かすには、位置の固定を解除してください。'); return false; }
      const state = present(), geometry = ikGeometry;
      draft = { operation: 'ik', origin: point, hit, geometry, world: posedWorld(geometry, state) };
      api.refresh();
      return true;
    }
    if (mode === 'bones') {
      if (pendingPoints) {
        pendingPoints.push(point);
        if (pendingPoints.length === 2) {
          pickedPoints = pendingPoints;
          pendingPoints = null;
          hiddenMidpoints.delete('custom');
          el('joint-midpoint').value = 'custom';
          api.status('指定した2点の中間を表示しました。');
        } else api.status('中間位置の基準にする2点目をクリックしてください。');
        api.refresh();
        return false;
      }
      const operation = el('rest-tool').value;
      if (operation === 'reference') {
        const reference = present().rigReference, asset = api.project().assets[reference?.assetId];
        if (!reference?.visible || reference.locked || !asset || point[0] < reference.x || point[1] < reference.y ||
            point[0] > reference.x + asset.width * reference.scale || point[1] > reference.y + asset.height * reference.scale) return false;
        draft = { origin: point, operation };
      } else if (operation !== 'joint') {
        if (!tool.lines.length) return false;
        const points = [...restGeometry(present()).points.values()];
        const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
        const pivot = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
        draft = { origin: point, operation, zoom, pivot };
      } else {
        const joint = hitJoint(tool.joints, point, zoom);
        if (!joint) return false;
        select(joint.line.bone.id, joint.end);
        if (joint.line.bone.locked) { api.status('このボーンはロックされています。'); return false; }
        const geometry = restGeometry(present());
        const middle = midpoint(geometry);
        const opposite = oppositeJoint(geometry, joint.key);
        const guides = { x: [], y: [] };
        if (opposite) guides.y.push({ id: 'opposite', value: geometry.points.get(opposite)[1] });
        if (middle) {
          if (midpointSource() === 'auto') guides.point = middle;
          else {
            guides.x.push({ id: 'midpoint', value: middle[0] });
            guides.y.push({ id: 'midpoint', value: middle[1] });
          }
        }
        draft = { origin: point, operation, joint, screenScale, midpoint: middle, guides, snapped: {} };
      }
      api.refresh();
      return true;
    }
    const nearest = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 9 / zoom;
    const current = tool.lines.find(line => line.bone.id === selected && !line.bone.locked);
    const hit = current && (nearest(point, current.end) || nearest(point, current.start)) ? current :
      tool.lines.findLast(line => !line.bone.locked && segmentDistance(point, line.start, line.end) <= 7 / zoom);
    if (!hit) return false;
    select(hit.bone.id);
    const fromStart = nearest(point, hit.start) &&
      Math.hypot(point[0] - hit.start[0], point[1] - hit.start[1]) <= Math.hypot(point[0] - hit.end[0], point[1] - hit.end[1]);
    if (mode === 'pose' && fromStart && hit.bone.parentId !== null) return false;
    draft = { origin: point, hit, fromStart };
    api.refresh();
    return true;
  }

  function hitJoint(joints, point, zoom) {
    const active = jointKey(selected, selectedEnd);
    return joints.map(joint => ({ joint, distance: Math.hypot(point[0] - joint.point[0], point[1] - joint.point[1]) * zoom }))
      .filter(item => item.distance <= 12)
      .sort((a, b) => {
        if (Math.abs(a.distance - b.distance) > 0.25) return a.distance - b.distance;
        const priority = joint => joint.key === active ? 0 : joint.line.bone.id === selected ? 1 : 2;
        return priority(a.joint) - priority(b.joint) || a.distance - b.distance;
      })[0]?.joint;
  }

  function hitIk(point, scale) {
    const hits = drawnIk.map(handle => ({ handle, distance: Math.hypot(
      (point[0] - handle.point[0]) * scale[0], (point[1] - handle.point[1]) * scale[1]) }))
      .filter(item => item.distance <= 14)
      .sort((a, b) => a.distance - b.distance);
    const closest = hits[0];
    return hits.find(item => item.handle.key === ikSelection && item.distance <= closest.distance + 0.5)?.handle ??
      closest?.handle;
  }

  function hover(point, zoom, screenScale = [zoom, zoom]) {
    if (library.previewing()) return '';
    if (usingIk() && !draft) {
      const hit = point && hitIk(point, screenScale);
      if ((hit?.key ?? null) !== ikHover) { ikHover = hit?.key ?? null; api.draw(); }
      return hit ? hit.reason || hit.pinned ? 'not-allowed' : 'grab' :
        point && hitGround(point, screenScale) ? 'ns-resize' : '';
    }
    if (mode !== 'bones' || draft) return '';
    if (pendingPoints || fitting) return point ? 'crosshair' : '';
    const operation = el('rest-tool').value;
    const hit = point && operation === 'joint' ? hitJoint(drawnJoints, point, zoom) : null;
    const key = hit?.key ?? null;
    if (key !== hovered) { hovered = key; api.draw(); }
    if (!point) return '';
    if (operation === 'scale') return 'ns-resize';
    if (operation !== 'joint') return 'move';
    return hit ? hit.line.bone.locked ? 'not-allowed' : 'grab' : '';
  }

  function move(point, _time, alt = false) {
    if (!draft) return;
    if (draft.operation === 'ground') {
      draft.groundY = present().groundGuide.y + point[1] - draft.origin[1];
      api.draw();
      return;
    }
    if (draft.operation === 'ik') {
      draft.latest = point;
      draft.frame ??= requestAnimationFrame(() => {
        if (!draft || draft.operation !== 'ik') return;
        draft.frame = undefined;
        updateIkDrag();
      });
      return;
    }
    const state = ensure(structuredClone(present()));
    const { origin, hit, fromStart } = draft;
    const dx = point[0] - origin[0], dy = point[1] - origin[1];
    try {
      if (mode === 'bones') {
        if (draft.operation === 'reference') {
          state.rigReference.x += dx;
          state.rigReference.y += dy;
          validateRigReference(state.rigReference, api.project().assets[state.rigReference.assetId]);
          syncReference(state.rigReference);
        } else if (draft.operation === 'joint') {
          const { key, point: start } = draft.joint;
          draft.lastPoint = point;
          const snap = snapJointPoint([start[0] + dx, start[1] + dy], draft.guides, draft.screenScale, draft.snapped,
            el('joint-snap').checked && !alt);
          moveRestJoints(state, [[key, snap.point]], { link: el('joint-link').value });
          draft.snapped = snap.active;
        } else if (draft.operation === 'move') {
          transformRestSkeleton(state, draft.pivot, 1, [dx, dy]);
        } else {
          const factor = Math.exp(Math.max(-4, Math.min(4, -dy * draft.zoom / 180)));
          transformRestSkeleton(state, draft.pivot, factor, [0, 0]);
        }
      } else {
        const bone = state.bones.find(item => item.id === hit.bone.id);
        const prev = state.trialPose.find(item => item.boneId === bone.id);
        if (fromStart) trialChange(state, bone, { dx: (prev?.dx ?? 0) + dx, dy: (prev?.dy ?? 0) + dy });
        else {
          const angleAt = ([x, y]) => Math.atan2(y - hit.start[1], x - hit.start[0]);
          trialChange(state, bone, { rotationDeg: degrees((prev?.rotationDeg ?? 0) * Math.PI / 180 + angleAt(point) - angleAt(origin)) });
        }
        checkFk(state, bone.id);
      }
      validateRigState(state);
      draft.state = state;
      if (mode === 'bones') syncGeometry(state);
      api.draw();
    } catch (error) {
      if (mode === 'bones' || !present().ikPins) draft.state = null;
      if (draft.operation === 'joint') draft.snapped = {};
      if (mode === 'bones') syncGeometry(present());
      if (draft.operation === 'reference') syncReference(present().rigReference);
      api.status(error.message);
      api.draw();
    }
  }

  function updateIkDrag() {
    const { hit, origin, latest, geometry, world, ikResult } = draft;
    if (!latest) return;
    draft.latest = null;
    const target = hit.point.map((value, index) => value + (latest[index] - origin[index]));
    if (!ikResult && target.every((value, index) => value === hit.point[index])) return;
    const started = measure ? performance.now() : 0;
    try {
      const state = present();
      if (hit.key === 'pelvis') {
        draft.waistTarget = target;
        const pose = state.trialPose.find(item => item.boneId === hit.root.id);
        const trialPose = changeTrialPose(state, hit.root.id, {
          dx: (pose?.dx ?? 0) + target[0] - hit.point[0], dy: (pose?.dy ?? 0) + target[1] - hit.point[1],
        });
        draft.ikResult = resolvePose({ ...state, trialPose }, geometry, chains, world,
          { referenceWorld: ikResult?.world ?? world });
      } else {
        draft.ikResult = state.ikPins ? resolvePose(state, geometry, chains, world,
          { chain: hit, target, previous: ikResult?.solution, referenceWorld: ikResult?.world ?? world }) :
          poseWithIk(state, hit, geometry, world, target, { previous: ikResult?.solution });
      }
      if (draft.ikBlocked) api.status('固定を保って動かせます。');
      draft.ikBlocked = false;
      if (draft.ikResult.solution?.reason) api.status(draft.ikResult.solution.reason);
      if (el('ik-precision').open && draft.ikResult.solution) syncIkCoordinates(draft.ikResult.solution.reached);
    } catch (error) {
      draft.ikBlocked = true;
      api.status(error.message);
    }
    if (measure) draft.ikSolveMs = performance.now() - started;
    api.draw();
  }

  function applyIk(state, result) {
    state.trialPose = result.trialPose;
    if (result.ikBends) state.ikBends = result.ikBends;
    else delete state.ikBends;
  }

  function editIk(targetFor, options) {
    if (!usingIk()) return;
    edit(state => {
      const chain = selectedChain();
      if (!chain.a || chain.reason) return;
      const world = posedWorld(ikGeometry, state);
      const end = chainPoints(chain, world).end;
      const pin = state.ikPins?.[chain.key];
      if (pin?.point && !options?.flip) throw new Error('固定した位置を動かすには、位置の固定を解除してください。');
      applyIk(state, state.ikPins ? resolvePose(state, ikGeometry, chains, world, { chain, target: targetFor(end), ...options }) :
        poseWithIk(state, chain, ikGeometry, world, targetFor(end), options));
    });
  }

  el('ik-flip').onclick = () => editIk(point => point, { flip: true });
  el('ik-reset').onclick = () => editIk(point => point, { reset: true });
  function changePins(forChains, update, removing = false) {
    edit(state => {
      const all = ikFor(present());
      const world = posedWorld(ikGeometry, state);
      const pins = state.ikPins ?? {};
      for (const chain of all.filter(forChains)) {
        const pin = pins[chain.key] ?? {};
        update(pin, chain, world);
        if (pin.point || pin.angle) pins[chain.key] = { ...pin, upperId: chain.a.id, lowerId: chain.b.id };
        else delete pins[chain.key];
      }
      if (Object.keys(pins).length) {
        state.ikPins = pins;
        if (!removing) applyIk(state, resolvePose(state, ikGeometry, all, world));
      } else delete state.ikPins;
    });
  }

  const currentChain = chain => chain.key === ikSelection;
  function pinPoint(pin, chain, world) {
    if (chain.reason) throw new Error(chain.reason);
    pin.point = chainPoints(chain, world).end;
  }
  function pinAngle(pin, chain, world, angle) {
    const distal = distalBone(chain, ikGeometry);
    if (!distal || distal.locked) throw new Error('角度を固定できる手や足先のボーンを確認してください。');
    pin.angle = { boneId: distal.id, worldDeg: angle ?? degrees(world.get(distal.id).angle) };
  }
  el('ik-pin-position').onclick = () => changePins(currentChain, (pin, chain, world) => {
    if (pin.point) delete pin.point;
    else pinPoint(pin, chain, world);
  }, Boolean(present().ikPins?.[ikSelection]?.point));
  el('ik-pin-angle').onclick = () => changePins(currentChain, (pin, chain, world) => {
    if (pin.angle) delete pin.angle;
    else pinAngle(pin, chain, world);
  }, Boolean(present().ikPins?.[ikSelection]?.angle));
  el('ik-apply-angle').onclick = () => {
    const angle = el('ik-angle-value').valueAsNumber;
    if (!Number.isFinite(angle)) { api.status('固定する角度を入力してください。'); return; }
    changePins(currentChain, (pin, chain, world) => pinAngle(pin, chain, world, degrees(angle * Math.PI / 180)));
  };
  const contact = predicate => changePins(predicate, (pin, chain, world) => {
    if (!pin.point) pinPoint(pin, chain, world);
    if (!pin.angle) pinAngle(pin, chain, world);
  });
  el('ik-contact').onclick = () => contact(currentChain);
  el('ik-contact-left').onclick = () => contact(chain => chain.key === 'leftLeg');
  el('ik-contact-right').onclick = () => contact(chain => chain.key === 'rightLeg');
  el('ik-contact-both').onclick = () => contact(chain => chain.key.endsWith('Leg'));
  el('ik-pin-hands').onclick = () => changePins(chain => chain.key.endsWith('Arm'), (pin, chain, world) => {
    if (!pin.point) pinPoint(pin, chain, world);
  });
  el('ik-unpin-positions').onclick = () => changePins(() => true, pin => { delete pin.point; }, true);
  el('ik-unpin-angles').onclick = () => changePins(() => true, pin => { delete pin.angle; }, true);
  el('ik-unpin-all').onclick = () => edit(state => { delete state.ikPins; });
  for (const [axis, id] of ['ik-x', 'ik-y'].entries()) {
    const field = el(id);
    field.onchange = () => {
      const value = field.valueAsNumber;
      if (Number.isFinite(value)) editIk(point => point.map((coordinate, index) => index === axis ? value : coordinate));
      else api.refresh();
    };
    field.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); field.blur(); }
    };
  }

  function snapModifier(alt) {
    if (draft?.operation === 'joint' && draft.lastPoint) move(draft.lastPoint, undefined, alt);
  }

  function cancelPointPick() {
    if (!pendingPoints) return false;
    pendingPoints = null;
    api.status('中間位置の指定を取り消しました。');
    api.refresh();
    return true;
  }

  function end(commit) {
    if (draft?.operation === 'ground') {
      const y = draft.groundY;
      draft = null;
      if (commit) edit(state => { state.groundGuide.y = y; });
      else api.refresh();
      return;
    }
    if (draft?.operation === 'ik') {
      cancelAnimationFrame(draft.frame);
      if (commit) updateIkDrag();
      const result = commit && draft.ikResult;
      draft = null;
      if (result) edit(state => applyIk(state, result));
      else api.refresh();
      return;
    }
    const state = draft?.state, operation = draft?.operation;
    draft = null;
    if (commit && state && operation === 'reference') api.update(target => { target.rigReference = state.rigReference; });
    else if (commit && state && mode === 'pose') edit(target => applyIk(target, state));
    else if (commit && state) edit(target => {
      target.bones = state.bones;
      target.trialPose = state.trialPose;
      if (state.jointLinks !== undefined) target.jointLinks = state.jointLinks;
      if (state.symmetryAxis !== undefined) target.symmetryAxis = state.symmetryAxis;
    });
    else api.refresh();
  }

  function mirrorTarget(bone, bones) {
    const geometry = restGeometry(present());
    const key = oppositeJoint(geometry, jointKey(bone.id, 'end'));
    return key && bones.find(item => jointKey(item.id, 'end') === key && !item.locked);
  }

  boneFields.onsubmit = poseFields.onsubmit = event => event.preventDefault();
  boneFields.onchange = event => edit(state => {
    const bone = state.bones.find(item => item.id === selected), field = event.target;
    if (!bone || mode !== 'bones' || (bone.locked && !['visible', 'locked'].includes(field.name))) return;
    if (field.name === 'parentId') {
      state.jointLinks ??= restGeometry(state).links;
      reparentBone(state, bone.id, field.value || null);
      return;
    }
    if (field.name === 'roleId') { if (field.value.trim()) bone.roleId = field.value.trim(); else delete bone.roleId; return; }
    if (field.id === 'joint-end') return;
    if (field.type !== 'number') { bone[field.name] = field.type === 'checkbox' ? field.checked : field.value.trim(); return; }
    const n = field.valueAsNumber;
    if (!Number.isFinite(n)) throw new Error('有限の数値を入力してください。');
    const geometry = restGeometry(state);
    let endpoint = field.name.startsWith('start') ? 'start' : 'end';
    let point = [...geometry.points.get(jointKey(bone.id, endpoint))];
    if (field.name === 'length' || field.name === 'rotationDeg') {
      if (field.name === 'length' && n <= 0) throw new Error('ボーンの長さは正の値を指定してください。');
      const start = geometry.world.get(bone.id), parent = geometry.world.get(bone.parentId);
      const angle = field.name === 'rotationDeg' ? parent.angle + n % 360 * Math.PI / 180 : start.angle;
      point = mapPoint({ ...start, angle }, field.name === 'length' ? n : bone.length, 0);
    } else {
      point[field.name.endsWith('X') ? 0 : 1] = n;
    }
    selectedEnd = endpoint;
    moveRestJoints(state, [[jointKey(bone.id, endpoint), point]], { geometry, link: el('joint-link').value });
  });
  poseFields.onchange = event => edit(state => {
    const bone = state.bones.find(item => item.id === selected), field = event.target;
    if (mode !== 'pose' || usingIk() || !bone || bone.locked) return;
    if (!Number.isFinite(field.valueAsNumber)) throw new Error('有限の数値を入力してください。');
    trialChange(state, bone, { [field.name]: field.valueAsNumber });
    checkFk(state, bone.id);
  });
  el('human-template').onclick = () => edit(state => {
    if (mode !== 'bones' || state.bones.length) return;
    state.bones = humanTemplate(state.canvas);
    state.jointLinks = humanTemplateLinks(state.bones);
    selected = state.bones[0].id;
  });
  function refreshTemplateFit() {
    fitting.preview = null;
    fitting.error = '';
    if (fitting.points.length >= fitLandmarks.filter(landmark => landmark.required).length) {
      const points = Object.fromEntries(fitLandmarks.map(({ key }, index) => [key, fitting.points[index]]));
      try { fitting.preview = fitHumanTemplate(present().canvas, points); }
      catch (error) { fitting.error = error.message; }
    }
    api.refresh();
  }
  function cancelTemplateFit() {
    if (!fitting) return false;
    fitting = null;
    api.status('原画への骨格合わせを取り消しました。');
    api.refresh();
    return true;
  }
  el('fit-human-template').onclick = () => {
    pendingPoints = null;
    fitting = { points: [], preview: null, error: '' };
    api.refresh();
  };
  el('fit-human-back').onclick = () => {
    fitting.points.pop();
    refreshTemplateFit();
  };
  el('fit-human-skip').onclick = () => {
    fitting.points.push(null);
    refreshTemplateFit();
  };
  el('fit-human-apply').onclick = () => {
    const fitted = fitting.preview;
    fitting = null;
    edit(state => {
      Object.assign(state, fitted);
      selected = state.bones[0].id;
      selectedEnd = 'start';
    });
    api.status('原画に合わせた骨格を配置しました。');
  };
  el('fit-human-cancel').onclick = cancelTemplateFit;
  el('add-bone').onclick = () => edit(state => {
    if (mode !== 'bones') return;
    const parent = state.bones.find(item => item.id === selected);
    const pose = parent && evaluateBones(orderBones(state.bones, true)).get(parent.id);
    const start = pose && mapPoint(pose, parent.length, 0);
    const bone = makeBone(state.canvas, { start, parent: pose ?? identity, parentId: parent?.id ?? null });
    state.jointLinks ??= restGeometry(state).links;
    if (parent) {
      const end = jointKey(parent.id, 'end'), from = jointKey(bone.id, 'start');
      const group = state.jointLinks.find(group => group.includes(end));
      if (group) group.push(from);
      else state.jointLinks.push([end, from]);
    }
    state.bones.push(bone);
    selected = bone.id;
  });
  el('remove-bone').onclick = () => {
    const bone = selectedBone();
    if (!bone || bone.locked || mode !== 'bones') return;
    const state = present();
    const children = state.bones.filter(item => item.parentId === bone.id).length;
    const parts = state.parts.filter(part => part.boneId === bone.id).length;
    if ((children || parts) && !window.confirm('子ボーン ' + children + '本を付け替え、パーツ ' + parts + '枚の割り当てを解除します。削除しますか？')) return;
    edit(next => {
      next.jointLinks ??= restGeometry(next).links;
      removeBone(next, bone.id);
    });
  };
  el('mirror-bone').onclick = () => edit(state => {
    const bone = selectedBone(), target = mirrorTarget(bone, state.bones);
    if (!target) return;
    const geometry = restGeometry(state), axis = state.symmetryAxis ?? state.canvas.width / 2;
    const targets = ['start', 'end'].filter(end => oppositeJoint(geometry, jointKey(bone.id, end))).map(end => {
      const [x, y] = geometry.points.get(jointKey(bone.id, end));
      return [jointKey(target.id, end), [2 * axis - x, y]];
    });
    moveRestJoints(state, targets, { geometry });
  });
  el('joint-end').onchange = event => select(selected, event.target.value);
  el('rest-tool').onchange = el('joint-link').onchange = () => { hovered = null; api.refresh(); };
  for (const [id, action] of [['copy-joint-height', 'copy'], ['average-joint-height', 'pair'], ['average-all-heights', 'all']]) {
    el(id).onclick = () => edit(state => alignRestJointHeights(state, action, jointKey(selected, selectedEnd)));
  }
  el('symmetry-axis').onchange = event => edit(state => { state.symmetryAxis = event.target.valueAsNumber; });
  el('show-symmetry-axis').onchange = api.draw;
  el('joint-midpoint').onchange = () => { pendingPoints = null; api.refresh(); };
  el('toggle-midpoint').onclick = () => {
    const source = effectiveMidpointSource(restGeometry(present()));
    if (!source) return;
    if (!hiddenMidpoints.delete(source)) hiddenMidpoints.add(source);
    api.refresh();
  };
  el('pick-midpoint').onclick = () => {
    if (cancelPointPick()) return;
    pendingPoints = [];
    api.status('中間位置の基準にする1点目をクリックしてください。');
    api.refresh();
  };
  el('use-midpoint-axis').onclick = () => edit(state => {
    const point = midpoint(restGeometry(state));
    if (!point || !['shoulders', 'hips', 'custom'].includes(midpointSource())) return;
    state.symmetryAxis = point[0];
    el('show-symmetry-axis').checked = true;
  });
  referenceFields.onsubmit = event => event.preventDefault();
  referenceFields.onchange = ({ target: field }) => {
    const reference = present().rigReference;
    if (!reference || pending() || api.busy() || (reference.locked && ['x', 'y', 'scale'].includes(field.name))) return;
    const value = field.type === 'checkbox' ? field.checked : field.type === 'number' ?
      field.valueAsNumber / (['scale', 'opacity'].includes(field.name) ? 100 : 1) : field.value;
    const next = { ...reference, [field.name]: value };
    try {
      validateRigReference(next, api.project().assets[next.assetId]);
      api.update(state => { state.rigReference = next; });
    } catch (error) { api.status(error.message); api.refresh(); }
  };
  el('remove-rig-reference').onclick = () => {
    if (!pending() && !api.busy()) api.update(state => { delete state.rigReference; });
  };
  function key(event) {
    if (library.previewing()) return false;
    const direction = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
    if (!direction || event.ctrlKey || event.metaKey || event.altKey) return false;
    const distance = event.shiftKey ? 10 : 1;
    if (usingIk()) {
      if (selectedChain().reason) return false;
      editIk(point => point.map((value, index) => value + distance * direction[index]));
      return true;
    }
    if (mode !== 'bones' || el('rest-tool').value !== 'joint' || !selected) return false;
    const target = jointKey(selected, selectedEnd);
    edit(state => {
      const geometry = restGeometry(state);
      const point = geometry.points.get(target);
      if (point) moveRestJoints(state, [[target, point.map((value, i) => value + distance * direction[i])]],
        { geometry, link: el('joint-link').value });
    });
    return true;
  }
  el('show-bones').onchange = event => edit(state => { state.showBones = event.target.checked; });
  el('bone-opacity').onchange = event => edit(state => { state.boneOpacity = event.target.valueAsNumber / 100; });
  el('reset-bone-pose').onclick = () => edit(state => applyExactPose(state, resetPoseRegion(state, 'bone', selected)));
  el('reset-pose').onclick = () => edit(state => applyExactPose(state, resetPoseRegion(state, 'all')));
  el('unbound-only').onchange = refresh;
  function assign(id) {
    const activePart = api.selectedPart();
    const ids = checked.size ? checked : new Set(activePart ? [activePart.id] : []);
    if (!ids.size) { api.status('割り当てるパーツを選択してください。'); return; }
    edit(state => {
      if (mode !== 'bones' || (id && selectedBone()?.locked)) return;
      for (const part of state.parts) if (ids.has(part.id)) {
        part.boneId = id;
        if (id) delete part.guideStatic;
      }
    });
  }
  el('bind-parts').onclick = () => { if (selected) assign(selected); };
  el('unbind-parts').onclick = () => assign(null);
  return { active, pending, fittingTemplate, cancelTemplateFit, refresh, exit, rigState, showPart, start, move, end, hover, key, snapModifier, cancelPointPick,
    cancelPosePreview: library.cancelPreview,
    showNewSkeleton(id) {
      mode = 'bones';
      selected = id;
      selectedEnd = 'start';
      if (midpointSource() === 'auto') el('joint-midpoint').value = 'off';
    },
    reset() {
      library.reset();
      mode = selected = draft = fitting = null;
      el('pose-method').value = 'fk';
      el('pose-limits').open = false;
      el('pose-limit-arc').checked = el('ik-more').open = el('ik-fixed-angle').open = false;
      el('ik-guides').checked = el('ik-precision').open = false;
      ikSelection = 'leftArm';
      ikHover = null;
      selectedEnd = 'start';
      hovered = null;
      el('rest-tool').value = 'joint';
      el('joint-link').value = 'off';
      el('joint-snap').checked = true;
      el('show-symmetry-axis').checked = false;
      el('joint-midpoint').value = 'auto';
      hiddenMidpoints.clear();
      pickedPoints = [];
      pendingPoints = null;
      checked.clear();
      cachedBones = cachedGraph = cachedRest = undefined;
    } };
}
