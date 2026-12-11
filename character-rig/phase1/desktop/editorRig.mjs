import { degrees, evaluateBones, humanTemplate, identity, localPoint, makeBone, mapPoint,
  orderBones, poseEntries, removeBone, reparentBone, transformPartBetween, validateRigState } from '../../phase4/rig.mjs';

export function createEditorRig(api) {
  const el = id => document.getElementById(id);
  const boneFields = el('bone-fields'), poseFields = el('pose-fields');
  const formField = (form, name) => form.elements.namedItem(name);
  const buttons = [...document.querySelectorAll('[data-rig-mode]')];
  const checked = new Set();
  let mode = null, selected = null, draft = null;
  let cachedBones, cachedGraph, cachedRest;
  const empty = [];
  const present = () => api.project().present;
  const selectedBone = () => present().bones?.find(bone => bone.id === selected);
  const pending = () => draft !== null;
  const active = () => mode !== null;

  function graphFor(bones) {
    if (bones !== cachedBones) {
      cachedBones = bones;
      cachedGraph = orderBones(bones, true);
      cachedRest = evaluateBones(cachedGraph);
    }
    return cachedGraph;
  }

  function ensure(state) {
    state.bones ??= [];
    state.trialPose ??= [];
    return state;
  }

  function edit(fn) {
    if (api.busy() || draft) return;
    try {
      api.update(state => {
        ensure(state);
        fn(state);
        validateRigState(state);
      });
    } catch (error) {
      api.status(error.message);
      api.refresh();
    }
  }

  function select(id) {
    if (api.busy() || draft) return;
    selected = id;
    api.refresh();
  }
  function exit() {
    if (draft || api.busy()) return false;
    mode = null;
    return true;
  }
  for (const button of buttons) button.onclick = () => {
    if (api.busy() || draft || !api.enter()) return;
    mode = button.dataset.rigMode;
    const state = present();
    selected = selectedBone()?.id ?? api.selectedPart()?.boneId ?? state.bones?.[0]?.id ?? null;
    api.refresh();
  };

  function refresh() {
    const state = present(), bones = state.bones ?? empty;
    const graph = graphFor(bones), world = cachedRest;
    if (!graph.byId.has(selected)) selected = null;
    const bone = selectedBone(), disabled = api.busy() || pending();
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(mode === button.dataset.rigMode));
      button.disabled = disabled;
    }
    el('bone-tools-left').hidden = el('rig-tools').hidden = !active();
    if (!active()) return;
    el('rig-mode-title').textContent = mode === 'bones' ? 'ボーン編集・初期姿勢' : 'ポーズ編集・試験姿勢';
    el('rig-tools').inert = disabled;
    el('bone-tree').inert = disabled;
    el('human-template').disabled = disabled || mode !== 'bones' || bones.length > 0;
    el('add-bone').disabled = disabled || mode !== 'bones';
    el('remove-bone').disabled = disabled || mode !== 'bones' || !bone || bone.locked;
    el('show-bones').checked = state.showBones ?? true;
    el('bone-opacity').value = String((state.boneOpacity ?? 0.85) * 100);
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
    poseFields.hidden = mode !== 'pose' || !bone;
    el('pose-actions').hidden = mode !== 'pose';
    el('binding-fields').hidden = mode !== 'bones';
    if (bone) {
      const start = world.get(bone.id), end = mapPoint(start, bone.length, 0);
      const parent = formField(boneFields, 'parentId');
      parent.replaceChildren(new Option('なし（ルート）', ''), ...bones.filter(item => item.id !== bone.id)
        .map(item => new Option(item.name, item.id)));
      const values = { ...bone, roleId: bone.roleId ?? '', parentId: bone.parentId ?? '',
        startX: start.x, startY: start.y, endX: end[0], endY: end[1] };
      for (const field of boneFields.querySelectorAll('input,select')) {
        field.disabled = bone.locked && !['locked', 'visible'].includes(field.name);
        if (field.type === 'checkbox') field.checked = values[field.name];
        else field.value = values[field.name];
      }
      el('mirror-bone').disabled = bone.locked || !mirrorTarget(bone, bones);
      el('pose-bone-name').textContent = bone.name;
      const trial = state.trialPose?.find(item => item.boneId === selected);
      el('pose-root').hidden = bone.parentId !== null;
      for (const input of poseFields.querySelectorAll('input')) {
        input.value = trial?.[input.name] ?? 0;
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
    let posed = state;
    if (draft?.state) posed = draft.state;
    const bones = posed.bones ?? empty, graph = graphFor(bones), rest = cachedRest;
    const world = mode === 'pose' ? evaluateBones(graph, poseEntries(graph, posed.trialPose ?? empty)) : rest;
    const parts = mode === 'pose' ? state.parts.map(part => part.boneId == null ? part :
      transformPartBetween(part, rest.get(part.boneId), world.get(part.boneId))) : state.parts;
    const lines = bones.filter(bone => bone.visible).map(bone => {
      const pose = world.get(bone.id);
      const parent = world.get(bone.parentId);
      return { bone, start: [pose.x, pose.y], end: mapPoint(pose, bone.length, 0),
        parent: bone.parentId == null ? null : [parent.x, parent.y] };
    });
    return { state: { ...state, parts }, tool: { mode: 'rig', operation: mode, lines: (posed.showBones ?? true) ? lines : [],
      alpha: posed.boneOpacity ?? 0.85, selected, highlighted: new Set(parts.filter(part => selected && part.boneId === selected)
        .map(part => part.id)) } };
  }

  function alterGeometry(state, bone, start, end) {
    const parent = evaluateBones(orderBones(state.bones, true)).get(bone.parentId) ?? identity;
    const [x, y] = localPoint(parent, ...start);
    const dx = end[0] - start[0], dy = end[1] - start[1];
    Object.assign(bone, { x, y, length: Math.hypot(dx, dy), rotationDeg: degrees(Math.atan2(dy, dx) - parent.angle) });
  }

  function trialChange(state, bone, changes) {
    const index = state.trialPose.findIndex(item => item.boneId === bone.id);
    const value = { boneId: bone.id, rotationDeg: 0, ...state.trialPose[index], ...changes };
    if (index >= 0) state.trialPose.splice(index, 1);
    if (value.rotationDeg || value.dx || value.dy) state.trialPose.push(value);
  }

  function segmentDistance(point, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / len)) : 0;
    return Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dy * t);
  }

  function start(point, zoom) {
    const { tool } = rigState(present());
    const nearest = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 9 / zoom;
    const current = tool.lines.find(line => line.bone.id === selected && !line.bone.locked);
    const hit = current && (nearest(point, current.end) || nearest(point, current.start)) ? current :
      tool.lines.findLast(line => !line.bone.locked && segmentDistance(point, line.start, line.end) <= 7 / zoom);
    if (!hit) return false;
    select(hit.bone.id);
    const fromStart = nearest(point, hit.start) &&
      Math.hypot(point[0] - hit.start[0], point[1] - hit.start[1]) <= Math.hypot(point[0] - hit.end[0], point[1] - hit.end[1]);
    if (mode === 'pose' && fromStart && hit.bone.parentId !== null) return false;
    if (mode === 'bones' && !fromStart && !nearest(point, hit.end)) return false;
    draft = { origin: point, hit, fromStart };
    api.refresh();
    return true;
  }

  function move(point) {
    if (!draft) return;
    const state = ensure(structuredClone(present()));
    const { origin, hit, fromStart } = draft;
    const bone = state.bones.find(item => item.id === hit.bone.id);
    const dx = point[0] - origin[0], dy = point[1] - origin[1];
    if (mode === 'bones' && fromStart) {
      const world = evaluateBones(orderBones(state.bones, true)), parent = world.get(bone.parentId);
      [bone.x, bone.y] = localPoint(parent, hit.start[0] + dx, hit.start[1] + dy);
    } else if (mode === 'bones') {
      alterGeometry(state, bone, hit.start, [hit.end[0] + dx, hit.end[1] + dy]);
    } else if (fromStart) {
      const prev = state.trialPose.find(item => item.boneId === bone.id);
      trialChange(state, bone, { dx: (prev?.dx ?? 0) + dx, dy: (prev?.dy ?? 0) + dy });
    } else {
      const angleAt = ([x, y]) => Math.atan2(y - hit.start[1], x - hit.start[0]);
      const prev = state.trialPose.find(item => item.boneId === bone.id)?.rotationDeg ?? 0;
      trialChange(state, bone, { rotationDeg: degrees(prev * Math.PI / 180 + angleAt(point) - angleAt(origin)) });
    }
    try { validateRigState(state); draft.state = state; api.draw(); }
    catch (error) { draft.state = null; api.status(error.message); api.draw(); }
  }

  function end(commit) {
    const state = draft?.state;
    draft = null;
    if (commit && state) edit(target => { target.bones = state.bones; target.trialPose = state.trialPose; });
    else api.refresh();
  }

  function mirrorTarget(bone, bones) {
    if (!bone.roleId?.match(/\.(left|right)$/)) return null;
    const role = bone.roleId.replace(/(left|right)$/, side => side === 'left' ? 'right' : 'left');
    return bones.find(item => item.roleId === role && !item.locked);
  }

  boneFields.onsubmit = poseFields.onsubmit = event => event.preventDefault();
  boneFields.onchange = event => edit(state => {
    const bone = state.bones.find(item => item.id === selected), field = event.target;
    if (!bone || mode !== 'bones' || (bone.locked && !['visible', 'locked'].includes(field.name))) return;
    if (field.name === 'parentId') { reparentBone(state, bone.id, field.value || null); return; }
    if (field.name === 'roleId') { if (field.value.trim()) bone.roleId = field.value.trim(); else delete bone.roleId; return; }
    if (field.type !== 'number') { bone[field.name] = field.type === 'checkbox' ? field.checked : field.value.trim(); return; }
    const n = field.valueAsNumber;
    if (!Number.isFinite(n)) throw new Error('有限の数値を入力してください。');
    if (field.name === 'length' || field.name === 'rotationDeg') { bone[field.name] = n; return; }
    const world = evaluateBones(orderBones(state.bones, true)), start = world.get(bone.id);
    const xy = [start.x, start.y], endPoint = mapPoint(start, bone.length, 0);
    const axis = field.name.endsWith('X') ? 0 : 1;
    if (field.name.startsWith('start')) {
      xy[axis] = n;
      [bone.x, bone.y] = localPoint(world.get(bone.parentId), ...xy);
    } else {
      endPoint[axis] = n;
      alterGeometry(state, bone, xy, endPoint);
    }
  });
  poseFields.onchange = event => edit(state => {
    const bone = state.bones.find(item => item.id === selected), field = event.target;
    if (mode !== 'pose' || !bone || bone.locked) return;
    if (!Number.isFinite(field.valueAsNumber)) throw new Error('有限の数値を入力してください。');
    trialChange(state, bone, { [field.name]: field.valueAsNumber });
  });
  el('human-template').onclick = () => edit(state => {
    if (mode !== 'bones' || state.bones.length) return;
    state.bones = humanTemplate(state.canvas);
    selected = state.bones[0].id;
  });
  el('add-bone').onclick = () => edit(state => {
    if (mode !== 'bones') return;
    const parent = state.bones.find(item => item.id === selected);
    const pose = parent && evaluateBones(orderBones(state.bones, true)).get(parent.id);
    const start = pose && mapPoint(pose, parent.length, 0);
    const bone = makeBone(state.canvas, { start, parent: pose ?? identity, parentId: parent?.id ?? null });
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
    edit(next => removeBone(next, bone.id));
  };
  el('mirror-bone').onclick = () => edit(state => {
    const bone = selectedBone(), target = mirrorTarget(bone, state.bones);
    if (!target) return;
    const world = evaluateBones(orderBones(state.bones, true)), pose = world.get(bone.id);
    const mirror = ([x, y]) => [state.canvas.width - x, y];
    alterGeometry(state, target, mirror([pose.x, pose.y]), mirror(mapPoint(pose, bone.length, 0)));
  });
  el('show-bones').onchange = event => edit(state => { state.showBones = event.target.checked; });
  el('bone-opacity').onchange = event => edit(state => { state.boneOpacity = event.target.valueAsNumber / 100; });
  el('reset-bone-pose').onclick = () => edit(state => {
    state.trialPose = state.trialPose.filter(item => item.boneId !== selected);
  });
  el('reset-pose').onclick = () => edit(state => { state.trialPose = []; });
  el('unbound-only').onchange = refresh;
  function assign(id) {
    const activePart = api.selectedPart();
    const ids = checked.size ? checked : new Set(activePart ? [activePart.id] : []);
    if (!ids.size) { api.status('割り当てるパーツを選択してください。'); return; }
    edit(state => {
      if (mode !== 'bones' || (id && selectedBone()?.locked)) return;
      for (const part of state.parts) if (ids.has(part.id)) part.boneId = id;
    });
  }
  el('bind-parts').onclick = () => { if (selected) assign(selected); };
  el('unbind-parts').onclick = () => assign(null);
  return { active, pending, refresh, exit, rigState, showPart, start, move, end,
    reset() { mode = selected = draft = null; checked.clear(); cachedBones = cachedGraph = cachedRest = undefined; } };
}
