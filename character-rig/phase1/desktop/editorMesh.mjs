import { evaluateBones, mapPoint, orderBones } from '../../phase4/rig.mjs';
import { generateMesh, gradientWeights, meshGrid, normalizedWeights } from '../../phase6/mesh.mjs';
import { imagePoint, imageTransform } from './scene.mjs';

const el = id => document.getElementById(id);

export function createEditorMesh(api) {
  const panel = el('mesh-panel'), edit = el('mesh-edit');
  const base = el('mesh-base'), columns = el('mesh-columns'), rows = el('mesh-rows');
  const pick = el('mesh-pick'), preview = el('mesh-preview-grid');
  const wire = el('mesh-wire'), compare = el('mesh-compare'), heat = el('mesh-heat');
  const selected = new Set();
  const fields = Array.from({ length: 4 }, (_, i) => {
    const boneLabel = document.createElement('label'), weightLabel = document.createElement('label');
    const bone = document.createElement('select'), weight = document.createElement('input');
    bone.id = 'mesh-bone-' + i;
    weight.type = 'number';
    weight.min = '0';
    weight.step = 'any';
    weight.value = i === 0 ? '100' : '0';
    weightLabel.dataset.workDetail = '';
    if (i >= 2) boneLabel.dataset.workDetail = '';
    boneLabel.append('ボーン ' + (i + 1), bone);
    weightLabel.append('影響度（％）', weight);
    el('mesh-influences').append(boneLabel, weightLabel);
    return { bone, weight };
  });
  let lastPart, lastMesh, lastBones, candidate;
  const meshOf = part => api.project().meshRecords?.[part?.meshId];
  const dimensions = () => [columns.valueAsNumber, rows.valueAsNumber];
  const validDensity = () => dimensions().every(n => Number.isInteger(n) && n >= 1 && n <= 63);

  function refresh() {
    const part = api.part(), mesh = meshOf(part);
    const { bones, original, parts } = api.project().present;
    const changed = lastPart !== part?.id || lastMesh !== part?.meshId;
    if (changed) {
      selected.clear();
      pick.checked = false;
      preview.checked = false;
      if (mesh) { columns.value = mesh.columns; rows.value = mesh.rows; }
    }
    if (changed || lastBones !== bones) {
      const options = (select, preferred, empty) => {
        const previous = select.value;
        select.replaceChildren(...(empty ? [new Option('なし', '')] : []),
          ...(bones ?? []).map(bone => new Option(bone.name, bone.id)));
        const value = changed ? preferred : previous;
        if (bones?.some(bone => bone.id === value)) select.value = value;
      };
      options(base, part?.boneId ?? mesh?.vertices[0].weights[0].boneId, false);
      for (const [i, { bone, weight }] of fields.entries()) {
        options(bone, mesh?.vertices[0].weights[i]?.boneId ?? (i === 0 ? base.value : ''), true);
        if (changed) weight.value = String((mesh?.vertices[0].weights[i]?.value ?? Number(i === 0)) * 100);
      }
    }
    lastPart = part?.id;
    lastMesh = part?.meshId;
    lastBones = bones;
    el('mesh-view').hidden = !mesh;
    edit.hidden = !part || !bones?.length;
    edit.disabled = !part || part.locked || !api.canEdit() || !bones?.length;
    el('mesh-weights').hidden = !mesh;
    el('mesh-remove').hidden = !mesh;
    compare.disabled = !mesh;
    el('mesh-create').textContent = mesh ? '分割を作り直す' : 'メッシュにする';
    let hint = 'このパーツは剛体です。';
    if (mesh) hint = mesh.vertices.length + '頂点・' + mesh.triangles.length + '三角形';
    else if (part && !bones?.length) hint = '「ボーン編集」で骨格を用意すると、選んだパーツをメッシュにできます。';
    else if (!part && parts.length) hint = '左のレイヤー一覧から、曲げたいパーツを選んでください。';
    else if (!part && original) hint = '「切り抜き」で原画から曲げたい部分を切り出すか、「パーツを追加」で画像を読み込んでください。';
    else if (!part) hint = '「パーツを追加」で、曲げたい画像を読み込んでください。';
    el('mesh-count').textContent = hint;
    if (changed) describeWeightTarget();
  }

  function describe() {
    const part = api.part();
    if (!panel.open || !part) return null;
    let grid;
    if (preview.checked && !edit.disabled && validDensity()) {
      const asset = api.project().assets[part.assetId];
      const key = [asset.id, ...dimensions()].join(':');
      if (candidate?.key !== key) candidate = { key, ...meshGrid(asset.width, asset.height, ...dimensions()) };
      grid = candidate;
    }
    return { grid, wire: wire.checked, compare: compare.checked, selected,
      pick: !edit.disabled && pick.checked && !compare.checked, heat: heat.checked ? fields[0].bone.value : '' };
  }

  function describeWeightTarget() {
    const mesh = meshOf(api.part());
    const count = pick.checked ? selected.size : mesh?.vertices.length ?? 0;
    el('mesh-selection').textContent = pick.checked
      ? count + '頂点を選択中。Shift＋クリックで追加・解除できます。' : '全頂点が対象です。';
    el('mesh-set-weights').textContent = count ? count + '頂点に影響度を反映' : '影響度を反映';
    const summary = el('mesh-mixed');
    const vertices = pick.checked ? [...selected].map(index => mesh.vertices[index]) : mesh?.vertices ?? [];
    const first = vertices[0]?.weights;
    const mixed = first && vertices.some(({ weights }) => weights.length !== first.length ||
      first.some(weight => !weights.some(item => item.boneId === weight.boneId && item.value === weight.value)));
    summary.hidden = !mixed;
    summary.textContent = mixed ? '頂点ごとに影響度が異なります。反映すると対象の頂点をまとめて上書きします。' : '';
  }

  function selectionChanged() {
    describeWeightTarget();
    api.draw();
  }

  function selectVertex(index, multiple) {
    if (!multiple) selected.clear();
    if (index >= 0) {
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
    }
    if (selected.size === 1) {
      const weights = meshOf(api.part()).vertices[selected.values().next().value].weights;
      for (const [i, field] of fields.entries()) {
        field.bone.value = weights[i]?.boneId ?? '';
        field.weight.value = (weights[i]?.value ?? 0) * 100;
      }
    }
    selectionChanged();
  }

  function report(action) {
    if (edit.disabled) return;
    try { action(api.part()); }
    catch (error) { api.status(error.message); }
  }

  function setWeights(weights) {
    report(part => {
      const mesh = meshOf(part);
      if (pick.checked && !selected.size) throw new Error('キャンバスで頂点を選んでください。');
      const vertices = mesh.vertices.map((vertex, index) => !pick.checked || selected.has(index)
        ? { ...vertex, weights: weights(vertex) } : vertex);
      const priorSelection = [...selected], selecting = pick.checked;
      api.commit(part, { ...mesh, id: 'mesh-' + crypto.randomUUID(), vertices });
      pick.checked = selecting;
      for (const index of priorSelection) selected.add(index);
      selectionChanged();
    });
  }

  el('mesh-create').onclick = () => report(part => {
    if (part.meshId && !window.confirm('分割を作り直すと影響度が基準のボーンに戻ります。続けますか？')) return;
    api.commit(part, generateMesh(part, api.project().assets[part.assetId], ...dimensions(), base.value));
    api.status('メッシュを作成しました。');
  });
  el('mesh-remove').onclick = () => report(part => {
    api.commit(part, null);
    api.status('剛体表示に戻しました。元に戻すと影響度も復元します。');
  });
  el('mesh-set-weights').onclick = () => setWeights(() => normalizedWeights(fields.filter(({ bone }) => bone.value)
    .map(({ bone, weight }) => ({ boneId: bone.value, value: weight.valueAsNumber }))));
  el('mesh-reset').onclick = () => setWeights(() => [{ boneId: base.value, value: 1 }]);
  el('mesh-gradient').onclick = () => report(part => {
    const graph = orderBones(api.project().present.bones, true), rest = evaluateBones(graph);
    const [first, second] = fields.map(field => field.bone.value);
    if (!graph.byId.has(first) || !graph.byId.has(second)) throw new Error('最初の2本のボーンを選んでください。');
    const center = id => mapPoint(rest.get(id), graph.byId.get(id).length / 2, 0);
    const start = center(first), end = center(second), transform = imageTransform(part);
    setWeights(vertex => gradientWeights(start, end, first, second, imagePoint(transform, vertex.x, vertex.y)));
  });
  for (const field of [columns, rows, preview, wire, compare, heat, fields[0].bone]) field.onchange = api.draw;
  pick.onchange = () => { selected.clear(); selectionChanged(); };
  panel.ontoggle = api.draw;

  function warnings(count) {
    const warning = el('mesh-warning');
    const text = count.flipped || count.collapsed
      ? 'メッシュの反転 ' + count.flipped + '枚・つぶれ ' + count.collapsed + '枚' : '';
    if (warning.textContent !== text) warning.textContent = text;
    warning.hidden = !text;
  }
  return { refresh, describe, selectVertex, warnings };
}
