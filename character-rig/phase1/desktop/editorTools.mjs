import {
  adjustMask, imageLocalPoint, rasterPolygon, renderMask, strokeSegment, tileChanges, unite, verifyPolygon,
} from '../../phase3a/mask.mjs';
import { imagePoint, imageTransform, neutralTransform } from './scene.mjs';
import { maskFor, newMask, recordMask } from '../../phase2a/project.mjs';

export function createEditorTools(api) {
  const el = id => document.getElementById(id);
  const measuring = new URLSearchParams(location.search).has('measure');
  let mode = 'place', draft, gesture, stroke, hover, brushBase, frame = 0;
  const pending = () => Boolean(draft || stroke);
  const selected = () => api.selected();
  const position = (part, point) => imagePoint(imageTransform(part), ...point);
  const local = (part, point) => imageLocalPoint(part, ...point);
  function source() {
    if (draft) return draft.source;
    if (mode !== 'polygon') return selected() ?? original();
    if (el('cut-source').value === 'part') return selected();
    return original();
  }
  function original() {
    const { original } = api.project().present;
    return original && { ...original, id: 'original', x: 0, y: 0, pivotX: 0, pivotY: 0,
      transform: neutralTransform };
  }
  const asset = part => api.project().assets[part.assetId];
  const mask = part => maskFor(api.project(), part);
  const clampPoint = (point, { width, height }) => [Math.min(width, Math.max(0, point[0])),
    Math.min(height, Math.max(0, point[1]))];

  function notify(message) { api.status(message); api.refresh(); }
  function report(action) {
    if (api.busy() || gesture || stroke) return;
    try { action(); } catch (error) { notify(error.message); }
  }
  function schedule(measure = false, start = performance.now()) {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      api.draw();
      if (measure && measuring) {
        document.dispatchEvent(new CustomEvent('rig-tool-timing', { detail: { mode, ms: performance.now() - start } }));
      }
    });
  }

  function changeMode(next) {
    if (next === mode || api.busy()) return;
    if (pending()) { notify('編集中の操作を確定するか、Escで取り消してください。'); return; }
    mode = next;
    hover = null;
    el('edit-view').value = next === 'polygon' ? 'source' : 'composite';
    api.refresh();
  }

  function refresh() {
    const project = api.project();
    const part = selected();
    const busy = api.busy();
    if (mode !== 'mask' || !part || part.locked) brushBase = null;
    else if (brushBase?.partId !== part.id || brushBase.maskId !== part.cutout?.maskId) {
      brushBase = {
        partId: part.id, maskId: part.cutout?.maskId,
        values: renderMask(mask(part), project.tiles ?? {}, asset(part)),
      };
    }
    for (const button of document.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(mode === button.dataset.mode));
      button.disabled = busy;
    }
    el('cut-tools').hidden = mode !== 'polygon';
    el('brush-tools').hidden = mode !== 'mask';
    el('overlap-tools').hidden = mode !== 'overlap';
    el('cut-tools').inert = busy;
    el('brush-tools').inert = busy || Boolean(stroke);
    el('overlap-tools').inert = busy;
    el('preview-tools').hidden = mode === 'place';
    el('preview-tools').disabled = busy || Boolean(stroke);
    el('cut-source').disabled = busy || Boolean(draft);
    const select = el('cut-group');
    const group = select.value;
    select.replaceChildren(new Option('なし', ''), ...project.present.groups.map(g => new Option(g.name, g.id)));
    select.value = project.present.groups.some(g => g.id === group) ? group : '';
    el('edit-outline').disabled = busy || Boolean(draft) || !part || part.locked || !mask(part)?.polygon;
    el('close-outline').disabled = busy || !draft || draft.closed || draft.points.length < 3;
    el('remove-vertex').disabled = busy || !draft || draft.vertex < 0;
    el('accept-outline').disabled = busy || !draft?.closed;
    el('accept-outline').textContent = draft?.existing ? '輪郭を適用' : '追加切り出し';
    el('split-outline').disabled = busy || !draft?.closed || draft.existing || draft.source.id === 'original';
    el('cancel-outline').disabled = busy || !draft;
    for (const id of ['mask-invert', 'mask-reset', 'mask-grow', 'mask-shrink', 'mask-blur']) {
      el(id).disabled = busy || !part || part.locked || Boolean(stroke);
    }
  }

  function describe() {
    if (mode === 'place') return null;
    const color = el('overlay-color').value.slice(1);
    const part = selected();
    const radius = number('brush-size', 1, 512) / 2;
    return {
      mode, source: source(), stroke, view: el('edit-view').value, color: color.match(/../g).map(n => parseInt(n, 16)),
      overlayOpacity: number('overlay-opacity', 0, 100) / 100, solo: el('solo-part').checked,
      points: draft?.points.map(point => position(draft.source, point)), closed: draft?.closed, vertex: draft?.vertex,
      brush: mode === 'mask' && part && hover && !part.locked ? Array.from({ length: 32 }, (_, i) => {
        const angle = i * Math.PI / 16;
        return position(part, [hover[0] + radius * Math.cos(angle), hover[1] + radius * Math.sin(angle)]);
      }) : null,
    };
  }

  function number(id, min, max) {
    const value = el(id).valueAsNumber;
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
  }

  function beginDraft(part, existing = false) {
    draft = {
      source: part, existing, closed: existing, vertex: -1,
      points: existing ? structuredClone(mask(part).polygon) : [], past: [], future: [],
    };
    el('cut-group').value = part.groupId ?? '';
    if (existing) el('cut-source').value = 'part';
    api.status('輪郭を編集中です。適用するか、Escで取り消してください。');
  }
  function snapshot() { return { points: structuredClone(draft.points), closed: draft.closed, vertex: draft.vertex }; }
  function remember(before) { draft.past.push(before); draft.future = []; }
  function history(redo) {
    if (gesture || stroke) return true;
    if (!draft) return false;
    const from = redo ? draft.future : draft.past;
    if (from.length) {
      (redo ? draft.past : draft.future).push(snapshot());
      Object.assign(draft, from.pop());
    }
    api.refresh();
    return true;
  }
  function cancel() {
    if (!pending() && !gesture) return false;
    api.cancelPointer();
    draft = gesture = stroke = hover = null;
    notify('編集中の変更を取り消しました。');
    return true;
  }
  function close() {
    if (!draft || draft.closed) return;
    verifyPolygon(draft.points, asset(draft.source));
    remember(snapshot());
    draft.closed = true;
    api.refresh();
  }
  function removeVertex() {
    if (!draft || draft.vertex < 0) return;
    remember(snapshot());
    draft.points.splice(draft.vertex, 1);
    draft.vertex = -1;
    if (draft.points.length < 3) draft.closed = false;
    api.refresh();
  }

  function distanceToEdge(point, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = dx || dy ? Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dy * t);
  }

  function startPolygon(world, zoom) {
    const origin = source();
    if (!origin || origin.locked) return false;
    const point = local(origin, world);
    const size = asset(origin);
    const bounds = clampPoint(point, size);
    if (Math.hypot(point[0] - bounds[0], point[1] - bounds[1]) > 1e-7) {
      api.status('切り出し元の画像内を選択してください。');
      return false;
    }
    if (!draft) beginDraft(origin);
    const before = snapshot();
    const worldPoints = draft.points.map(p => position(origin, p));
    const hit = worldPoints.findIndex(p => Math.hypot(p[0] - world[0], p[1] - world[1]) <= 8 / zoom);
    if (!draft.closed && hit === 0 && draft.points.length >= 3) {
      report(close);
      return false;
    }
    if (hit >= 0) draft.vertex = hit;
    else if (draft.points.length >= 512) { api.status('頂点は512個までです。'); return false; }
    else if (draft.closed) {
      const edge = worldPoints.findIndex((a, i) => distanceToEdge(world, a, worldPoints[(i + 1) % worldPoints.length]) <= 8 / zoom);
      if (edge < 0) return false;
      draft.vertex = edge + 1;
      draft.points.splice(draft.vertex, 0, bounds);
    } else {
      draft.vertex = draft.points.length;
      draft.points.push(bounds);
    }
    gesture = { before, pointer: bounds, vertex: draft.points[draft.vertex] };
    api.refresh();
    return true;
  }

  function dab(point, time) {
    const change = strokeSegment(stroke.values, stroke.size, stroke.last, point, stroke.options);
    stroke.last = point;
    stroke.bounds = unite(stroke.bounds, change);
    stroke.dirty = unite(stroke.dirty, change);
    schedule(true, time);
  }

  function start(world, zoom, time) {
    if (mode === 'polygon') return startPolygon(world, zoom);
    const part = selected();
    if (mode !== 'mask' || !part || part.locked) return false;
    const point = local(part, world);
    const size = asset(part);
    const limited = clampPoint(point, size);
    if (Math.hypot(point[0] - limited[0], point[1] - limited[1]) > 1e-7) return false;
    const existing = mask(part) ?? newMask(part.assetId);
    stroke = {
      id: 'stroke-' + crypto.randomUUID(), partId: part.id, part, size, existing, last: point,
      baseline: brushBase.values, values: brushBase.values.slice(),
      options: { radius: number('brush-size', 1, 512) / 2, hardness: number('brush-hardness', 0, 100) / 100,
        strength: number('brush-strength', 0, 100) / 100, erase: el('brush-action').value === 'erase' },
    };
    hover = point;
    dab(point, time);
    // Lock file actions immediately; the scheduled draw batches brush texture work.
    api.lockActions();
    el('brush-tools').inert = true;
    el('preview-tools').disabled = true;
    return true;
  }

  function move(world, time) {
    if (stroke) {
      hover = local(stroke.part, world);
      dab(hover, time);
    } else if (draft && gesture) {
      const p = local(draft.source, world);
      draft.points[draft.vertex] = clampPoint(p.map((n, i) => gesture.vertex[i] + n - gesture.pointer[i]), asset(draft.source));
      schedule(true, time);
    }
  }
  function toolHover(world) {
    const part = selected();
    if (mode !== 'mask' || !part || part.locked) return;
    hover = local(part, world);
    schedule();
  }

  function commitEdits(part, existing, edits, region, baseline) {
    const adjusted = tileChanges(edits, asset(part), { previous: existing.overrides, tiles: api.project().tiles, region, baseline });
    if (!Object.keys(adjusted.additions).length && JSON.stringify(adjusted.map) === JSON.stringify(existing.overrides)) return;
    const result = recordMask({ ...existing, overrides: adjusted.map }, part, adjusted.additions);
    if (baseline && mode === 'mask') brushBase = { partId: part.id, maskId: result.part.cutout.maskId, values: edits };
    api.replaceMask(result);
  }

  function end(commit) {
    if (stroke) {
      const done = stroke;
      stroke = null;
      if (commit && done.bounds) commitEdits(done.part, done.existing, done.values, done.bounds, done.baseline);
    } else if (draft && gesture) {
      const before = gesture.before;
      if (!commit) Object.assign(draft, before);
      else if (JSON.stringify(before.points) !== JSON.stringify(draft.points)) remember(before);
    }
    gesture = null;
    api.refresh();
  }

  function activeSides(origin, selection, inherited) {
    const { width, height } = asset(origin);
    const image = api.sourceImage(origin.assetId);
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const rgba = context.getImageData(0, 0, width, height).data;
    let inside = false, outside = false;
    for (let i = 0; i < selection.length; i++) {
      if (rgba[i * 4 + 3] * inherited[i] < 128) continue;
      if (selection[i]) inside = true;
      else outside = true;
      if (inside && outside) break;
    }
    return { inside, outside };
  }

  function applyOutline(split) {
    if (!draft?.closed) return;
    const origin = draft.source;
    const size = asset(origin);
    const polygon = draft.points;
    verifyPolygon(polygon, size);
    const prior = mask(origin);
    if (draft.existing) {
      draft = null;
      api.replaceMask(recordMask({ ...prior, polygon }, origin));
      api.status('輪郭を更新しました。');
      return;
    }
    const selection = rasterPolygon(polygon, size);
    const inherited = renderMask(prior, api.project().tiles ?? {}, size);
    const sides = activeSides(origin, selection, inherited);
    if (!sides.inside || (split && !sides.outside)) throw new Error('切り出す範囲に有効な画素がありません。');
    if (split && origin.meshId && !window.confirm('分割したパーツは剛体になります。分割しますか？')) return;
    const { map, additions } = prior ? tileChanges(inherited, size, { tiles: api.project().tiles, seed: true }) : { map: null, additions: {} };
    const name = el('cut-name').value.trim() || (origin.id === 'original' ? 'パーツ' : origin.name);
    const meta = { method: split ? 'split' : origin.id === 'original' ? 'original' : 'extract',
      parentPartId: origin.id === 'original' ? null : origin.id };
    const common = { ...newMask(origin.assetId, polygon), seed: map };
    const children = (split ? [false, true] : [false]).map(outside => {
      const child = {
        id: 'part-' + crypto.randomUUID(), assetId: origin.assetId, name: name + (split ? outside ? '・外側' : '・内側' : ''),
        ...(origin.boneId != null ? { boneId: origin.boneId } : {}),
        groupId: split ? origin.groupId : el('cut-group').value || null,
        locked: false, visible: origin.id === 'original' ? true : origin.visible,
        opacity: origin.id === 'original' ? 1 : origin.opacity, x: origin.x, y: origin.y,
        pivotX: origin.pivotX, pivotY: origin.pivotY, transform: { ...origin.transform },
      };
      return recordMask({ ...common, outside }, child, additions, meta);
    });
    draft = null;
    api.addMasks(children, split ? origin.id : null);
    api.status(split ? 'パーツを内側と外側に分割しました。' : '切り抜いたパーツを追加しました。');
  }

  function adjustment(kind) {
    const part = selected();
    if (!part || part.locked) { api.status('ロックされていないパーツを選択してください。'); return; }
    const existing = mask(part) ?? newMask(part.assetId);
    if (kind === 'reset') {
      if (Object.keys(existing.overrides).length) api.replaceMask(recordMask({ ...existing, overrides: {} }, part));
      return;
    }
    const size = asset(part);
    const before = renderMask(existing, api.project().tiles ?? {}, size);
    const after = adjustMask(before, size, kind, Math.round(number('edge-width', 1, 16)));
    const edits = Uint16Array.from(after, (value, i) => value === before[i] ? 256 : value);
    commitEdits(part, existing, edits);
  }

  for (const button of document.querySelectorAll('[data-mode]')) button.onclick = () => changeMode(button.dataset.mode);
  el('edit-outline').onclick = () => report(() => { beginDraft(selected(), true); api.refresh(); });
  el('close-outline').onclick = () => report(close);
  el('remove-vertex').onclick = () => report(removeVertex);
  el('accept-outline').onclick = () => report(() => applyOutline(false));
  el('split-outline').onclick = () => report(() => applyOutline(true));
  el('cancel-outline').onclick = cancel;
  for (const kind of ['grow', 'shrink', 'blur', 'invert', 'reset']) el('mask-' + kind).onclick = () => report(() => adjustment(kind));
  for (const id of ['edit-view', 'cut-source', 'solo-part', 'overlay-color', 'overlay-opacity', 'brush-size']) {
    el(id).oninput = () => api.draw();
  }
  function key(event) {
    if (event.key === 'Escape') return cancel();
    if (event.target.closest?.('button,input,select,textarea,dialog')) return false;
    if (draft && event.key === 'Enter') {
      report(() => draft.closed ? applyOutline(false) : close());
      return true;
    }
    if (draft && event.key === 'Delete') { report(removeVertex); return true; }
    return false;
  }
  return { pending, refresh, describe, start, move, toolHover, end, key, cancel, history,
    reset() { draft = gesture = stroke = hover = brushBase = null; mode = 'place'; el('edit-view').value = 'composite'; } };
}
