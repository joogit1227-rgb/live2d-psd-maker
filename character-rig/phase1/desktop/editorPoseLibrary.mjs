import { evaluateBones, poseEntries, restGeometry, transformPartBetween } from '../../phase4/rig.mjs';
import { applyExactPose, copyLimbPose, evaluateExactPose, identifyPoseRig, loadPoseJson, mirrorWholePose,
  poseIncompatibility, poseJson, resetPoseRegion, snapshotPose } from '../../phase5/savedPoses.mjs';
import { posePresets, presetPose } from '../../phase5/posePresets.mjs';

export function createPoseLibrary(api) {
  const el = id => document.getElementById(id);
  const panel = el('pose-library'), list = el('pose-saved-list'), name = el('pose-name');
  const dialog = el('pose-confirm'), message = el('pose-library-status');
  const search = el('pose-search'), preset = el('pose-preset-list'), previewLabel = el('pose-preview-state');
  const thumbnailPanel = el('pose-thumbnails'), tiles = el('pose-thumbnail-list');
  const thumbCache = new Map(), thumbJobs = new Set();
  let selected = '', binding, revisionList, observedRecords, lastSearch, preview, thumbnailKey, thumbnailFrame;
  preset.replaceChildren(...posePresets.map(([id, label]) => new Option(label, id)));

  function showMessage(value) {
    message.textContent = value;
    message.hidden = !value;
  }

  function selectedRecord(project) {
    return (project.present.savedPoses ?? []).includes(selected) ? project.savedPoseRecords[selected] : null;
  }

  function previewing() { return preview?.project === api.project(); }

  function cancelPreview(redraw = true) {
    if (!preview) return false;
    preview = undefined;
    el('pose-preview').textContent = 'プレビュー';
    el('pose-preview').setAttribute('aria-pressed', 'false');
    el('pose-preview-preset').textContent = 'プレビュー';
    previewLabel.hidden = true;
    if (redraw) api.draw();
    return true;
  }

  function frameFor(state, payload) {
    const geometry = restGeometry(state);
    const world = evaluateBones(geometry.graph, poseEntries(geometry.graph, payload.trialPose));
    return { ...state, meshPose: { rest: geometry.world, world, parts: state.parts },
      parts: state.parts.map(part => part.boneId == null ? part :
      transformPartBetween(part, geometry.world.get(part.boneId), world.get(part.boneId))) };
  }

  function previewFrame(state) {
    return previewing() ? { ...state, parts: preview.frame.parts, meshPose: preview.frame.meshPose } : null;
  }

  function showPreview(project, record, title, origin) {
    if (previewing() && preview.origin === origin) { cancelPreview(); return; }
    evaluateExactPose(project.present, record);
    cancelPreview(false);
    preview = { project, frame: frameFor(project.present, record), origin };
    el(origin).textContent = 'プレビューを終了';
    el('pose-preview').setAttribute('aria-pressed', String(origin === 'pose-preview'));
    previewLabel.textContent = 'プレビュー中 · ' + title;
    previewLabel.hidden = false;
    api.draw();
  }

  function loadNextThumbnail() {
    thumbnailFrame = undefined;
    const button = thumbJobs.values().next().value;
    if (!button) return;
    thumbJobs.delete(button);
    if (button.isConnected) {
      const project = api.project(), key = button.dataset.poseRevision;
      const view = thumbnailKey;
      const record = project.savedPoseRecords?.[key];
      if (record) {
        rigKey(project.present).then(signature => {
          if (!button.isConnected || !button.dataset.visible || thumbnailKey !== view ||
              poseIncompatibility(record, project.present, signature)) return;
          let png = thumbCache.get(key);
          if (!png) {
            png = api.thumbnail(frameFor(project.present, record));
            thumbCache.set(key, png);
            if (thumbCache.size > 32) thumbCache.delete(thumbCache.keys().next().value);
          }
          const image = document.createElement('img');
          image.alt = '';
          image.src = png;
          button.querySelector('.pose-thumbnail').replaceChildren(image);
        }).catch(error => { button.title = error.message; });
      }
    }
    if (thumbJobs.size) thumbnailFrame = requestAnimationFrame(loadNextThumbnail);
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const { target } = entry;
      if (entry.isIntersecting && target.isConnected) {
        target.dataset.visible = 'yes';
        thumbJobs.add(target);
      } else {
        delete target.dataset.visible;
        thumbJobs.delete(target);
        target.querySelector('.pose-thumbnail').replaceChildren();
      }
    }
    if (thumbJobs.size) thumbnailFrame ??= requestAnimationFrame(loadNextThumbnail);
  }, { root: tiles });

  function refreshThumbnails(project, revisions) {
    if (!thumbnailPanel.open) return;
    const state = project.present;
    const visual = JSON.stringify([state.canvas, state.parts, state.bones]);
    const key = JSON.stringify([visual, revisions]);
    if (thumbnailKey?.visual !== visual) thumbCache.clear();
    if (thumbnailKey?.key !== key) {
      thumbnailKey = { visual, key };
      observer.disconnect();
      thumbJobs.clear();
      tiles.replaceChildren(...revisions.map(revision => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.poseRevision = revision;
        const image = document.createElement('span');
        image.className = 'pose-thumbnail';
        button.append(image, project.savedPoseRecords[revision].name);
        button.onclick = () => { list.value = revision; list.onchange(); };
        return button;
      }));
      for (const button of tiles.children) observer.observe(button);
    }
    for (const button of tiles.children) button.setAttribute('aria-pressed', String(button.dataset.poseRevision === selected));
  }

  function rigKey(state) {
    if (binding?.bones !== state.bones || binding.links !== state.jointLinks || binding.canvas !== state.canvas) {
      binding = { bones: state.bones, links: state.jointLinks, canvas: state.canvas, key: identifyPoseRig(state) };
    }
    return binding.key;
  }

  async function refreshSelection() {
    const project = api.project(), key = selected, record = selectedRecord(project);
    const present = project.present;
    for (const id of ['pose-rename', 'pose-duplicate', 'pose-overwrite', 'pose-delete', 'pose-export-json']) el(id).disabled = !record;
    el('pose-apply-saved').disabled = el('pose-release-apply').disabled = el('pose-preview').disabled = true;
    showMessage('');
    if (!record || !present.bones?.length) {
      if (record) showMessage('ポーズを適用する骨格がありません。');
      return;
    }
    const signature = await rigKey(present);
    if (api.project() !== project || selected !== key || panel.hidden || !panel.open) return;
    const reason = poseIncompatibility(record, present, signature);
    showMessage(reason);
    el('pose-apply-saved').disabled = Boolean(reason);
    el('pose-preview').disabled = Boolean(reason);
    el('pose-release-apply').disabled = Boolean(reason || !present.ikPins);
  }

  function refresh(visible) {
    panel.hidden = !visible;
    if (!previewing() || !visible || !panel.open) cancelPreview(false);
    el('pose-preview-state').hidden = !previewing();
    if (!visible || !panel.open) return;
    const project = api.project();
    const revisions = project.present.savedPoses ?? [];
    const query = search.value.trim().toLocaleLowerCase();
    const filtered = query ? revisions.filter(key => project.savedPoseRecords[key].name.toLocaleLowerCase().includes(query)) : revisions;
    if (observedRecords !== project.savedPoseRecords || revisionList !== project.present.savedPoses || lastSearch !== query) {
      const previous = observedRecords?.[selected];
      if (!filtered.includes(selected)) {
        const next = filtered.find(key => project.savedPoseRecords[key].id === previous?.id) ?? filtered.at(-1) ?? '';
        if (next !== selected) name.value = next ? project.savedPoseRecords[next].name : '';
        selected = next;
      }
      observedRecords = project.savedPoseRecords;
      revisionList = project.present.savedPoses;
      lastSearch = query;
      list.replaceChildren(...filtered.toSorted((a, b) => project.savedPoseRecords[b].updatedAt.localeCompare(project.savedPoseRecords[a].updatedAt))
        .map(key => {
        const pose = project.savedPoseRecords[key];
        return new Option(pose.name + ' · ' + new Date(pose.updatedAt).toLocaleString('ja-JP'), key);
      }));
      list.value = selected;
    }
    const noBones = !project.present.bones?.length;
    for (const id of ['pose-save-current', 'pose-mirror', 'pose-copy-limb', 'pose-reset-region-button', 'pose-import-json',
      'pose-preview-preset', 'pose-apply-preset', 'pose-save-preset']) {
      el(id).disabled = noBones;
    }
    refreshThumbnails(project, filtered);
    refreshSelection().catch(error => showMessage(error.message));
  }

  function confirm(prompt, label) {
    el('pose-confirm-text').textContent = prompt;
    el('pose-confirm-action').textContent = label;
    dialog.returnValue = 'cancel';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
      dialog.showModal();
    });
  }

  function action(id, action) {
    el(id).onclick = async () => {
      if (!api.canEdit()) return;
      const project = api.project();
      const current = () => api.project() === project && api.canEdit();
      try { await action(project, current); }
      catch (error) { showMessage(error.message); api.status(error.message); }
    };
  }

  function write(state, record, replace) {
    const revisions = state.savedPoses ?? [];
    const version = 'pose-version-' + crypto.randomUUID();
    state.savedPoses = replace ? revisions.map(key => key === replace ? version : key) : [...revisions, version];
    return { [version]: record };
  }

  function add(record, replace) {
    search.value = '';
    api.updateLibrary(state => write(state, record, replace));
    selected = api.project().present.savedPoses.find(key => api.project().savedPoseRecords[key] === record);
    name.value = record.name;
    list.value = selected;
    refresh(true);
    refreshSelection().catch(error => showMessage(error.message));
  }

  function apply(payload, release = false) {
    api.edit(state => applyExactPose(state, payload, release));
  }

  function newName() {
    const value = name.value.trim();
    if (!value) throw new Error('ポーズの名前を入力してください。');
    return value;
  }

  panel.ontoggle = () => {
    if (panel.open && api.canEdit()) refresh(true);
    else if (!panel.open) cancelPreview();
  };
  list.onchange = () => {
    cancelPreview();
    selected = list.value;
    name.value = selectedRecord(api.project())?.name ?? '';
    refresh(true);
  };
  search.oninput = () => { cancelPreview(); refresh(true); };
  thumbnailPanel.ontoggle = () => { if (thumbnailPanel.open) refresh(true); };
  preset.onchange = () => cancelPreview();
  action('pose-save-current', async (project, current) => {
    const value = newName();
    const signature = await rigKey(project.present);
    if (current()) add(snapshotPose(project.present, signature, value));
  });
  action('pose-rename', project => {
    const record = selectedRecord(project), value = newName();
    if (record && record.name !== value) add({ ...record, name: value, updatedAt: new Date().toISOString() }, selected);
  });
  action('pose-duplicate', project => {
    const record = selectedRecord(project);
    if (!record) return;
    const now = new Date().toISOString();
    add({ ...record, id: 'pose-' + crypto.randomUUID(), name: record.name.slice(0, 116) + 'のコピー',
      createdAt: now, updatedAt: now });
  });
  action('pose-overwrite', async (project, current) => {
    const record = selectedRecord(project), version = selected;
    if (!record || !await confirm('「' + record.name + '」を現在の姿勢で上書きします。', '上書き')) return;
    const signature = await rigKey(project.present);
    if (current()) add(snapshotPose(project.present, signature, record.name, record), version);
  });
  action('pose-delete', async (project, current) => {
    const record = selectedRecord(project), version = selected;
    if (!record || !await confirm('「' + record.name + '」を削除します。', '削除') || !current()) return;
    api.updateLibrary(state => { state.savedPoses = state.savedPoses.filter(key => key !== version); });
  });
  for (const [id, release] of [['pose-apply-saved', false], ['pose-release-apply', true]]) {
    action(id, async (project, current) => {
      const record = selectedRecord(project);
      if (!record) return;
      const reason = poseIncompatibility(record, project.present, await rigKey(project.present));
      if (reason) throw new Error(reason);
      if (release && !await confirm('現在の手足の位置・角度の固定を解除し、「' + record.name + '」を適用します。', '固定を解除して適用')) return;
      if (current()) apply(record, release);
    });
  }
  action('pose-mirror', project => apply(mirrorWholePose(project.present)));
  action('pose-copy-limb', project => apply(copyLimbPose(project.present, el('pose-copy-region').value)));
  action('pose-reset-region-button', project => apply(resetPoseRegion(project.present, el('pose-reset-region').value, api.selected())));
  action('pose-preview', async (project, current) => {
    const record = selectedRecord(project);
    if (!record) return;
    const reason = poseIncompatibility(record, project.present, await rigKey(project.present));
    if (reason) throw new Error(reason);
    if (current()) showPreview(project, record, record.name, 'pose-preview');
  });
  action('pose-preview-preset', project => showPreview(project, presetPose(project.present, preset.value),
    preset.selectedOptions[0].text, 'pose-preview-preset'));
  action('pose-apply-preset', project => apply(presetPose(project.present, preset.value)));
  action('pose-save-preset', async (project, current) => {
    const data = presetPose(project.present, preset.value), label = preset.selectedOptions[0].text;
    const candidate = evaluateExactPose(project.present, data);
    const signature = await rigKey(project.present);
    if (current()) add(snapshotPose(candidate, signature, label));
  });
  action('pose-export-json', project => {
    const record = selectedRecord(project);
    if (record) api.download(poseJson(record), record.name.replace(/[\\/:*?"<>|]/g, '_') + '.rigpose.json');
  });
  action('pose-import-json', () => el('pose-json-file').click());
  el('pose-json-file').onchange = async ({ target }) => {
    const file = target.files[0], project = api.project();
    target.value = '';
    if (!file || !api.canEdit() || !project.present.bones?.length) return;
    try {
      const record = await loadPoseJson(file);
      const reason = poseIncompatibility(record, project.present, await rigKey(project.present));
      if (reason) throw new Error(reason);
      const { graph } = restGeometry(project.present);
      evaluateBones(graph, poseEntries(graph, record.trialPose));
      if (api.project() === project && api.canEdit()) add(record);
    } catch (error) { showMessage(error.message); api.status(error.message); }
  };

  function reset() {
    panel.open = false;
    el('pose-manage').open = el('pose-presets').open = thumbnailPanel.open = false;
    selected = '';
    name.value = '';
    search.value = '';
    binding = revisionList = observedRecords = undefined;
    list.replaceChildren();
    cancelPreview(false);
    observer.disconnect();
    thumbJobs.clear();
    thumbCache.clear();
    tiles.replaceChildren();
    thumbnailKey = undefined;
    if (thumbnailFrame !== undefined) cancelAnimationFrame(thumbnailFrame);
    thumbnailFrame = undefined;
    showMessage('');
  }

  return { refresh, reset, previewing, previewFrame, cancelPreview };
}
