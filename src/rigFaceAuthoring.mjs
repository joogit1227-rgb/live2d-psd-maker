import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Psd2LiveClient } from './psd2liveClient.mjs';
import { faceRun, saveFaceRun, deriveRigFaceEyes } from './rigFace.mjs';
import { readJson, sha256File, writeJson } from './utils.mjs';
import { readPngRgba, writePngRgba } from './psd.mjs';
import { alphaBounds, alphaOver, emptyImage, imageDifference, reinforceMouthUpperOutline, translateRgbaImage } from './rigFaceImages.mjs';

const REQUIRED_OPERATIONS = ['project_save_as', 'project_import_psd', 'project_open', 'project_export_target',
  'layer_classify', 'settings_update', 'rig_generate', 'parameter_create', 'parameter_update', 'author_axis',
  'keyform_apply', 'rig_deform', 'rig_edit_structure', 'object_edit_appearance', 'workspace_apply_edits',
  'view_render_model', 'view_render_poses', 'preview_set', 'mesh_get_topology'];
const NORMAL_MOUTH_GEOMETRY_REVISION = 10;
const MOUTH_OUTLINE_REVISION = 8;
const NOSE_POSITION_REVISION = 1;
const MOUTH_POSITION_Y = 2;
const NOSE_POSITION_Y = -1;

export function eyeOpacity(name, expression, opening) {
  const normal = Math.min(1, Math.max(0, opening / 0.2));
  if (name.startsWith('Eye_Sleep')) return expression === 1 ? 1 : expression === 0 ? 1 - normal : 0;
  if (name.startsWith('Eye_Smile')) return expression === 2 ? 1 : 0;
  return expression === 0 ? normal : 0;
}

export function mouthBlend(opening) {
  return { Mouth_Normal: Math.max(0, 1 - opening / 0.1),
    Mouth_HalfOpen: opening < 0.1 ? opening / 0.1 : opening <= 0.65 ? 1 : opening >= 0.7 ? 0 : (0.7 - opening) / 0.05,
    Mouth_Open: opening <= 0.65 ? 0 : opening >= 0.7 ? 1 : (opening - 0.65) / 0.05 };
}

export function mouthGeometryOperations(source, half, full, normal, opening, offsetY = 0) {
  const linearMix = opening <= 0.35 ? opening / 0.35 : (opening - 0.35) / 0.65;
  const mix = linearMix * linearMix * (3 - 2 * linearMix);
  const closed = [normal[0], normal[1], normal[2], normal[1] + 0.6];
  const from = opening <= 0.35 ? closed : half, to = opening <= 0.35 ? half : full;
  const target = from.map((n, i) => n + (to[i] - n) * mix);
  const sw = source[2] - source[0], sh = source[3] - source[1];
  // 横一直線に見えやすい中間形状へ、中央がわずかに下がる自然な丸みを残す。
  const targetHeight = Math.max(1, target[3] - target[1]);
  const bend = targetHeight * (0.18 + 0.1 * (1 - opening));
  return [{ type: 'scale', factors: [(target[2] - target[0]) / sw, (target[3] - target[1]) / sh], pivot: [0, 0] },
    { type: 'translate', delta: [(target[0] - source[0]) / sw, (target[1] - source[1] + offsetY) / sh] },
    { type: 'curve', axis: 'y', controls: [0, bend * 4 / 3 / sh, bend * 4 / 3 / sh, 0] }];
}

export class FaceAuthoringSession {
  constructor(id, client, options = {}) {
    Object.assign(this, faceRun(id, options));
    this.options = options;
    this.client = client;
  }

  save() { saveFaceRun(this.folder, this.manifest); }

  async current({ switching = false } = {}) {
    const current = await this.client.workspace();
    if (current.busy) throw new Error('PSD2Liveで別の処理が実行されています。');
    if (!switching && this.manifest.projectId && current.project_id !== this.manifest.projectId) {
      throw new Error('別のモデルが開かれています。保存済みチェックポイントから明示的に再開してください。');
    }
    return current;
  }

  async mutate(id, request = {}, { switching = false } = {}) {
    const before = await this.current({ switching });
    const schema = this.schemas[id] || await this.client.operationSchema(id);
    const props = schema.request_schema.properties;
    const requestId = crypto.randomUUID();
    const args = { ...request,
      ...(props.state ? { state: before.state } : {}),
      ...(props.project_id ? { project_id: before.project_id } : {}),
      ...(props.request_id ? { request_id: requestId } : {}) };
    for (const key of schema.request_schema.required || []) {
      if (!Object.hasOwn(args, key)) throw new Error(`操作 ${id} の必須項目がありません：${key}`);
    }
    // リトライ時に新しい編集を重ねないため、送信前に要求IDと対象stateを記録する。
    const record = { operation: id, requestId, beforeState: before.state, beforeProject: before.project_id, startedAt: new Date().toISOString() };
    fs.appendFileSync(path.join(this.folder, 'reports/operations.jsonl'), `${JSON.stringify({ ...record, event: 'start' })}\n`);
    let result;
    try {
      result = await this.client.operation(id, args, schema.job_backed ? { waitMs: 30000 } : {});
      if (typeof result?.terminal === 'boolean') result = await this.client.waitForJob(result);
    } catch (error) {
      fs.appendFileSync(path.join(this.folder, 'reports/operations.jsonl'), `${JSON.stringify({ ...record, event: 'failed', code: error.code || 'operation_failed', field: error.field })}\n`);
      throw error;
    }
    const after = await this.client.workspace();
    if (!switching && before.project_id !== after.project_id) throw new Error('編集中に対象モデルが変わりました。');
    if (switching) this.manifest.projectId = after.project_id;
    this.manifest.modelState = after.state;
    this.manifest.modelSaved = id === 'project_save_as';
    fs.appendFileSync(path.join(this.folder, 'reports/operations.jsonl'), `${JSON.stringify({ ...record, event: 'completed', afterState: after.state, afterProject: after.project_id })}\n`);
    this.save();
    return result;
  }

  async checkpoint(name) {
    let relative = `checkpoints/${name}.psd2live`;
    if (fs.existsSync(path.join(this.folder, relative))) relative = `checkpoints/${name}-${crypto.randomUUID()}.psd2live`;
    const file = path.join(this.folder, relative);
    await this.mutate('project_save_as', { path: file });
    const record = { file: relative, sha256: sha256File(file), state: this.manifest.modelState };
    this.manifest.checkpoints ||= {};
    if (this.manifest.checkpoints[name]) {
      this.manifest.checkpointHistory ||= [];
      this.manifest.checkpointHistory.push({ name, ...this.manifest.checkpoints[name] });
    }
    this.manifest.checkpoints[name] = record;
    this.manifest.modelSaved = true;
    this.save();
    return record;
  }

  async inspect() {
    const tools = await this.client.listTools(), operations = [];
    for (let offset = 0; offset < 2048; offset += 64) {
      const page = await this.client.callTool('workspace_list_operations', { request: { offset, limit: 64 } });
      operations.push(...page.items);
      if (operations.length >= page.total || page.items.length < 64) break;
    }
    const missing = REQUIRED_OPERATIONS.filter((id) => !operations.some((op) => op.id === id));
    if (missing.length) throw new Error(`必要なMCP操作がありません：${missing.join(', ')}`);
    this.schemas = {};
    for (const id of REQUIRED_OPERATIONS) this.schemas[id] = await this.client.operationSchema(id);
    const report = { ok: true, protocol: this.client.protocol, serverInfo: this.client.serverInfo,
      tools, operations, schemas: this.schemas, observedProject: await this.client.workspace() };
    writeJson(path.join(this.folder, 'reports/capabilities.json'), report);
    this.manifest.stages.capabilities = { ok: true, operationCount: operations.length, report: 'reports/capabilities.json' };
    this.save();
    return { ok: true, operationCount: operations.length, requiredOperations: REQUIRED_OPERATIONS, observedProject: report.observedProject };
  }

  loadCapabilities() {
    if (!this.manifest.stages.capabilities?.ok) throw new Error('先に rig-face inspect で編集操作を確認してください。');
    this.schemas = readJson(path.join(this.folder, this.manifest.stages.capabilities.report)).schemas;
  }

  async resumeFrom(name) {
    this.loadCapabilities();
    if (!['eyes', 'normal-mouth'].includes(name)) throw new Error('CLIでの再開は eyes または normal-mouth を指定してください。');
    const checkpoint = this.manifest.checkpoints?.[name];
    if (!checkpoint || !/^[a-z-]+$/.test(name)) throw new Error('指定した復元ポイントがありません。');
    const file = path.join(this.folder, checkpoint.file);
    if (sha256File(file) !== checkpoint.sha256) throw new Error('復元ポイントのハッシュが一致しません。');
    // 未保存の内容も別名で残してから切り替える。破棄を許可する要求は送らない。
    const current = await this.current({ switching: true });
    if (current.loaded) {
      const recovery = path.join(this.folder, 'checkpoints', `before-resume-${crypto.randomUUID()}.psd2live`);
      await this.mutate('project_save_as', { path: recovery }, { switching: true });
      this.manifest.recoveryCopies ||= [];
      this.manifest.recoveryCopies.push({ file: path.relative(this.folder, recovery).replaceAll('\\', '/'), sha256: sha256File(recovery) });
    }
    await this.mutate('project_open', { path: file, discard_unsaved: false }, { switching: true });
    // 復元後に、それより先の工程を完了扱いにしない。
    if (name === 'eyes') {
      delete this.manifest.stages.mouthOutlineAssets;
      delete this.manifest.stages.normalMouthGeometry;
      delete this.manifest.stages.normalMouth;
      this.manifest.normalMouthReview = { required: true, approved: false };
      this.manifest.status = 'eyes-complete';
    }
    this.save();
  }

  async prepareEyeModel() {
    this.loadCapabilities();
    if (!this.manifest.checkpoints?.['before-import']) {
      const current = await this.current();
      if (current.loaded) {
        await this.checkpoint('before-import');
        this.manifest.backupProjectId = current.project_id;
      }
    }
    deriveRigFaceEyes(this.manifest.id, this.options);
    this.manifest = faceRun(this.manifest.id, this.options).manifest;
    if (!this.manifest.stages.eyeModelImported?.ok) {
      const eyes = this.manifest.stages.eyePixels;
      if (sha256File(path.join(this.folder, eyes.file)) !== eyes.sha256) throw new Error('左右分割PSDのハッシュが変わっています。');
      await this.mutate('project_import_psd', { path: path.join(this.folder, eyes.file), discard_unsaved: false }, { switching: true });
      this.manifest.stages.eyeModelImported = { ok: true, projectId: this.manifest.projectId };
      this.save();
    }
    if (!this.manifest.stages.classified?.ok) {
      const { items: layers } = await this.client.workspaceItems('layers');
      const edits = [{ operation: 'settings_update', request: { changes: { runtimeTarget: 'Cubism53',
        mouthOutlineEnabled: false, seeThroughBrows: false, seeThroughEyes: false } } }];
      for (const [name, role, side] of [
        ['EyeWhiteL', 'eyewhite', 'left'], ['EyeWhiteR', 'eyewhite', 'right'],
        ['EyeL', 'irides', 'left'], ['EyeR', 'irides', 'right'],
        ['EyelashL', 'eyelash', 'left'], ['EyelashR', 'eyelash', 'right'],
        ['Eye_Sleep_L', 'eye_close', 'left'], ['Eye_Sleep_R', 'eye_close', 'right'],
        ['Eye_Smile_L', 'eye_close', 'left'], ['Eye_Smile_R', 'eye_close', 'right'],
        ['Mouth_Normal', 'mouth_close', 'none'], ['Mouth_HalfOpen', 'mouth_open', 'none'],
        ['Mouth_Open', 'mouth_open', 'none'], ['Mouth_Smile', 'mouth_close', 'none'], ['Mouth_Punsuka', 'mouth_close', 'none'],
        ['Mouth', 'unknown', 'none'], ['Mouth_Angry', 'unknown', 'none'],
      ]) {
        const matches = layers.filter((l) => l.name === name);
        if (matches.length !== 1) throw new Error(`分類対象を一意に決められません：${name}`);
        edits.push({ operation: 'layer_classify', request: { layer_id: matches[0].id, type: 'preset', role, side, parameter: '', switch_id: 0 } });
      }
      edits.push({ operation: 'rig_generate', request: {} });
      await this.mutate('workspace_apply_edits', { edits });
      const classified = await this.client.workspaceItems('layers');
      if (classified.items.length !== 46) throw new Error('分類後のレイヤー数が46ではありません。');
      writeJson(path.join(this.folder, 'reports/classified-layers.json'), classified);
      this.manifest.stages.classified = { ok: true, layerCount: 46, report: 'reports/classified-layers.json' };
      this.save();
      await this.checkpoint('classified');
    }
    return { ok: true, stage: 'classified', projectId: this.manifest.projectId };
  }

  async scene() {
    await this.current();
    const layers = await this.client.workspaceItems('layers'), objects = await this.client.workspaceItems('objects');
    if (layers.state !== objects.state) throw new Error('構造取得中にモデルが更新されました。');
    const meshes = objects.items.filter((o) => o.target.startsWith('mesh:'));
    return { layers: layers.items, objects: objects.items, meshes, state: objects.state };
  }

  async configureEyes() {
    await this.prepareEyeModel();
    if (this.manifest.stages.eyes?.ok) return this.manifest.stages.eyes;
    const scene = await this.scene(), names = ['EyeWhiteL', 'EyeWhiteR', 'EyeL', 'EyeR', 'EyelashL', 'EyelashR',
      'Eye_Sleep_L', 'Eye_Sleep_R', 'Eye_Smile_L', 'Eye_Smile_R'];
    const parameters = await this.client.workspaceItems('parameters');
    if (!parameters.items.some((p) => p.id === 'ParamEyeExpression')) {
      await this.mutate('parameter_create', { parameter_id: 'ParamEyeExpression', name: '目の表情', min: 0, max: 2, default: 0, kind: 'normal' });
    }
    const visibility = [], keys = [], mapping = [];
    for (const name of names) {
      const layer = scene.layers.find((l) => l.name === name);
      const matches = scene.meshes.filter((m) => m.layerId === layer?.id);
      if (matches.length !== 1) throw new Error(`目のメッシュを一意に決められません：${name}`);
      const mesh = matches[0], sideParameter = name.endsWith('L') ? 'ParamEyeLOpen' : 'ParamEyeROpen';
      visibility.push({ action: 'visibility', kind: 'mesh', id: mesh.target.slice(5), visible: true });
      for (const mode of [0, 1, 2]) for (const opening of [0, 0.2, 1]) {
        keys.push({ op: 'set', target: mesh.target, key: { ParamEyeExpression: mode, [sideParameter]: opening },
          channels: { opacity: eyeOpacity(name, mode, opening) } });
      }
      mapping.push({ name, layerId: layer.id, target: mesh.target, sideParameter });
    }
    if (!this.manifest.stages.eyeControls?.ok) {
      await this.mutate('workspace_apply_edits', { edits: [
        { operation: 'object_edit_appearance', request: { edits: visibility } },
        { operation: 'keyform_apply', request: { changes: keys } },
      ] });
      const details = [];
      for (const item of mapping) details.push({ ...item, detail: await this.client.workspace({ target: item.target }) });
      if (details.some((item) => !item.detail.channels.some((c) => c.channel === 'opacity' && c.axes.ParamEyeExpression))) {
        throw new Error('目の表情選択軸を読み戻せません。');
      }
      writeJson(path.join(this.folder, 'reports/eye-controls.json'), { ok: true, mapping: details });
      this.manifest.stages.eyeControls = { ok: true, report: 'reports/eye-controls.json' };
      this.save();
    }
    const verification = await this.verifyEyes();
    if (!verification.ok) throw new Error('目の組合せプレビューの検証に失敗しました。');
    await this.checkpoint('eyes');
    this.manifest.stages.eyes = { ok: true, checkpoint: 'eyes', report: 'reports/eyes-verification.json', preview: 'previews/eyes/index.html' };
    this.manifest.status = 'eyes-complete';
    this.save();
    return this.manifest.stages.eyes;
  }

  faceViewport() {
    const prepared = readJson(path.join(this.folder, 'reports/prepared.json'));
    const index = prepared.workingLayers.findIndex((l) => l.name === 'Face');
    const image = readPngRgba(path.join(this.folder, 'assets', `${String(index).padStart(3, '0')}.png`));
    const b = alphaBounds(image), origin = prepared.workingLayers[index].rect;
    return { mode: 'canvas_rect', left: b[0] + origin[0] - 20, top: b[1] + origin[1] - 20,
      width: b[2] - b[0] + 40, height: b[3] - b[1] + 40 };
  }

  async render(parameters, file, { mouthNames = ['Mouth_Normal'] } = {}) {
    const before = await this.current(), { items: layers } = await this.client.workspaceItems('layers');
    const include = layers.filter((l) => l.name !== 'Smile_Jaw' && (!l.name.startsWith('Mouth') || mouthNames.includes(l.name))).map((l) => l.id);
    const result = await this.client.callTool('workspace_call', { operation: 'view_render_model', request: {
      parameters, include_layer_ids: include, viewport: this.faceViewport(), background: 'transparent', target_long_edge: 664,
    } }, { includeContent: true });
    const image = result.content.find((c) => c.type === 'image' && c.mimeType === 'image/png');
    if (!image?.data) throw new Error('PSD2Liveの描画結果にPNGがありません。');
    if (result.data.outOfRangeParameters?.length) throw new Error('描画に範囲外の値が含まれています。');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
    const after = await this.current();
    if (after.state !== before.state) throw new Error('描画中にモデルが更新されました。');
    return { file: path.relative(this.folder, file).replaceAll('\\', '/'), parameters, sha256: sha256File(file),
      width: result.data.renderedWidth, height: result.data.renderedHeight, state: after.state };
  }

  async verifyEyes() {
    const frames = [], modes = ['通常の目', '眠り目', '笑い目'];
    const states = [['開眼', 1, 1], ['半閉じ', 0.5, 0.5], ['両目閉じ', 0, 0], ['左目閉じ', 0, 1], ['右目閉じ', 1, 0]];
    for (const expression of [0, 1, 2]) for (const [label, left, right] of states) {
      const file = path.join(this.folder, 'previews/eyes', `${expression}-${left}-${right}.png`);
      frames.push({ label: `${modes[expression]}・${label}`, expression, left, right,
        ...await this.render({ ParamEyeExpression: expression, ParamEyeLOpen: left, ParamEyeROpen: right, ParamMouthOpenY: 0 }, file) });
    }
    const checks = [];
    for (const mode of [1, 2]) {
      const rows = frames.filter((f) => f.expression === mode), baseline = readPngRgba(path.join(this.folder, rows[0].file));
      checks.push({ id: `closed-mode-${mode}-blink-independent`, ok: rows.every((f) => imageDifference(baseline, readPngRgba(path.join(this.folder, f.file))).exact) });
    }
    const normal = frames.filter((f) => f.expression === 0);
    const open = readPngRgba(path.join(this.folder, normal[0].file));
    checks.push({ id: 'normal-left-blink-changes-image', ok: !imageDifference(open, readPngRgba(path.join(this.folder, normal[3].file))).exact });
    checks.push({ id: 'normal-right-blink-changes-image', ok: !imageDifference(open, readPngRgba(path.join(this.folder, normal[4].file))).exact });
    const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><title>目の動作確認</title><style>body{font:16px system-ui;background:#eef1f5;color:#24364a;margin:24px}main{display:grid;grid-template-columns:repeat(5,minmax(150px,1fr));gap:12px}figure{margin:0}img{width:100%;background:#fff}figcaption{padding:8px}</style><h1>目の動作確認</h1><p>各行は通常・眠り・笑い、各列は開眼・半閉じ・両目閉じ・左目閉じ・右目閉じです。</p><main>${frames.map((f) => `<figure><img src="${path.basename(f.file)}"><figcaption>${f.label}</figcaption></figure>`).join('')}</main></html>`;
    fs.writeFileSync(path.join(this.folder, 'previews/eyes/index.html'), html);
    const report = { ok: checks.every((c) => c.ok), checks, frames };
    writeJson(path.join(this.folder, 'reports/eyes-verification.json'), report);
    return report;
  }

  sourceAsset(name) {
    const prepared = readJson(path.join(this.folder, 'reports/prepared.json'));
    const index = prepared.workingLayers.findIndex((l) => l.name === name);
    if (index < 0) throw new Error(`元パーツがありません：${name}`);
    const image = readPngRgba(path.join(this.folder, 'assets', `${String(index).padStart(3, '0')}.png`));
    const b = alphaBounds(image, 8), origin = prepared.workingLayers[index].rect;
    if (!b) throw new Error(`空のパーツです：${name}`);
    return { image, bounds: [b[0] + origin[0], b[1] + origin[1], b[2] + origin[0], b[3] + origin[1]] };
  }

  async prepareMouthOutlines() {
    if (this.manifest.stages.mouthOutlineAssets?.revision === MOUTH_OUTLINE_REVISION) return this.manifest.stages.mouthOutlineAssets;
    const { items: layers } = await this.client.workspaceItems('layers'), replacements = [], assets = [];
    for (const name of ['Mouth_HalfOpen', 'Mouth_Open']) {
      const matches = layers.filter((layer) => layer.name === name);
      if (matches.length !== 1) throw new Error(`輪郭補正対象を一意に決められません：${name}`);
      const source = this.sourceAsset(name);
      const inputFolder = path.join(this.folder, 'input');
      const candidates = fs.readdirSync(inputFolder)
        .filter((fileName) => new RegExp(`^${name}-upper-outline(?:-v\\d+)?\\.png$`).test(fileName))
        .sort((a, b) => Number(a.match(/-v(\d+)\.png$/)?.[1] || 0) - Number(b.match(/-v(\d+)\.png$/)?.[1] || 0));
      const suppliedFile = candidates.length ? path.join(inputFolder, candidates.at(-1)) : path.join(inputFolder, `${name}-upper-outline.png`);
      let outputImage, outlineReport;
      if (fs.existsSync(suppliedFile)) {
        outputImage = readPngRgba(suppliedFile);
        if (outputImage.width !== source.image.width || outputImage.height !== source.image.height) {
          throw new Error(`指定された口素材の大きさが作業PSDと一致しません：${name}`);
        }
        const bounds = alphaBounds(outputImage, 8);
        if (!bounds) throw new Error(`指定された口素材が空です：${name}`);
        outlineReport = { mode: 'user-supplied', source: path.relative(this.folder, suppliedFile).replaceAll('\\', '/'),
          sourceSha256: sha256File(suppliedFile), bounds, transparentPixelsAdded: 0 };
      } else {
        const repaired = reinforceMouthUpperOutline(source.image);
        outputImage = repaired.image;
        outlineReport = { mode: 'derived', ...repaired.report };
      }
      const file = path.join(this.folder, 'assets', `${name}-upper-outline.png`);
      writePngRgba(file, outputImage);
      replacements.push({ layer_id: matches[0].id, path: file, fit: 'stretch', rebuild_mesh: false });
      assets.push({ name, layerId: matches[0].id, file: path.relative(this.folder, file).replaceAll('\\', '/'),
        sha256: sha256File(file), ...outlineReport });
    }
    // PSD2Liveはローカルパスからの画像置換を単独操作に限定している。
    for (const replacement of replacements) await this.mutate('layer_replace_image', replacement);
    await this.mutate('rig_generate', { refresh_geometry: replacements.map((replacement) => replacement.layer_id) });
    writeJson(path.join(this.folder, 'reports/mouth-outline-assets.json'), { ok: true, assets,
      sourcePsdChanged: false, workingPsdChanged: false });
    this.manifest.stages.mouthOutlineAssets = { ok: true, revision: MOUTH_OUTLINE_REVISION,
      report: 'reports/mouth-outline-assets.json' };
    this.save();
    return this.manifest.stages.mouthOutlineAssets;
  }

  async prepareNosePosition() {
    if (this.manifest.stages.nosePositionAssets?.revision === NOSE_POSITION_REVISION) return this.manifest.stages.nosePositionAssets;
    const { items: layers } = await this.client.workspaceItems('layers');
    const matches = layers.filter((layer) => layer.name === 'Nose');
    if (matches.length !== 1) throw new Error('鼻レイヤーを一意に決められません。');
    const source = this.sourceAsset('Nose');
    const positioned = translateRgbaImage(source.image, 0, NOSE_POSITION_Y);
    const file = path.join(this.folder, 'assets', 'Nose-position-v1.png');
    writePngRgba(file, positioned);
    await this.mutate('layer_replace_image', { layer_id: matches[0].id, path: file, fit: 'stretch', rebuild_mesh: false });
    await this.mutate('rig_generate', { refresh_geometry: [matches[0].id] });
    writeJson(path.join(this.folder, 'reports/nose-position-assets.json'), { ok: true, layerId: matches[0].id,
      file: path.relative(this.folder, file).replaceAll('\\', '/'), sha256: sha256File(file), delta: [0, NOSE_POSITION_Y],
      sourcePsdChanged: false, workingPsdChanged: false });
    this.manifest.stages.nosePositionAssets = { ok: true, revision: NOSE_POSITION_REVISION,
      report: 'reports/nose-position-assets.json' };
    this.save();
    return this.manifest.stages.nosePositionAssets;
  }

  async configureNormalMouth() {
    this.loadCapabilities();
    if (!this.manifest.stages.eyes?.ok) throw new Error('先に目の修正・検証を完了してください。');
    if (this.manifest.stages.normalMouth?.ok
      && this.manifest.stages.normalMouth.geometryRevision === NORMAL_MOUTH_GEOMETRY_REVISION) return this.manifest.stages.normalMouth;
    await this.prepareMouthOutlines();
    await this.prepareNosePosition();
    const scene = await this.scene(), names = ['Mouth_Normal', 'Mouth_HalfOpen', 'Mouth_Open'];
    const mapping = [];
    for (const name of names) {
      const layer = scene.layers.find((l) => l.name === name), matches = scene.meshes.filter((m) => m.layerId === layer?.id);
      if (matches.length !== 1) throw new Error(`口のメッシュを一意に決められません：${name}`);
      mapping.push({ name, layerId: layer.id, target: matches[0].target, sourceBounds: this.sourceAsset(name).bounds });
    }
    if (this.manifest.stages.normalMouthGeometry?.revision !== NORMAL_MOUTH_GEOMETRY_REVISION) {
      const clear = [], visible = [];
      for (const item of mapping) {
        const detail = await this.client.workspace({ target: item.target });
        if (Object.keys(detail.axes).length) clear.push({ op: 'reset', target: item.target, all_keys: true, to: 'rest' });
        for (const parameter of ['ParamMouthOpenY', 'ParamMouthForm']) {
          if (Object.hasOwn(detail.axes, parameter)) clear.push({ op: 'delete', target: item.target, parameter });
          if (detail.channels.some((c) => c.channel === 'opacity' && Object.hasOwn(c.axes, parameter))) {
            clear.push({ op: 'delete', target: item.target, parameter, channel: 'opacity' });
          }
        }
        visible.push({ action: 'visibility', kind: 'mesh', id: item.target.slice(5), visible: true });
      }
      await this.mutate('workspace_apply_edits', { edits: [
        { operation: 'keyform_apply', request: { changes: clear } },
        { operation: 'object_edit_appearance', request: { edits: visible } },
      ] });
      const half = mapping.find((m) => m.name === 'Mouth_HalfOpen').sourceBounds;
      const full = mapping.find((m) => m.name === 'Mouth_Open').sourceBounds;
      const normal = mapping.find((m) => m.name === 'Mouth_Normal').sourceBounds;
      const ops = (item, opening) => item.name === 'Mouth_Normal'
        ? [{ type: 'translate', delta: [0, MOUTH_POSITION_Y / (item.sourceBounds[3] - item.sourceBounds[1])] }]
        : mouthGeometryOperations(item.sourceBounds, half, full, normal, opening, MOUTH_POSITION_Y);
      const shapes = mapping.flatMap((item) => [0.1, 0.35, 1].map((value) => ({ target: item.target, value, operations: ops(item, value) })));
      await this.mutate('author_axis', { summary: '通常口の閉口・半開き・全開を同じ開口輪郭でつなぐ',
        parameter: { id: 'ParamMouthOpenY' }, shapes });
      const defaults = mapping.filter((item) => item.name !== 'Mouth_Normal').map((item) => ({ target: item.target,
        key: { ParamMouthOpenY: 0 }, operations: ops(item, 0) }));
      await this.mutate('rig_deform', { changes: defaults });
      const opacityKeys = mapping.flatMap((item) => [0, 0.1, 0.35, 0.65, 0.675, 0.7, 1].map((value) => ({ op: 'set', target: item.target,
        key: { ParamMouthOpenY: value }, channels: { opacity: mouthBlend(value)[item.name] } })));
      await this.mutate('keyform_apply', { changes: opacityKeys });
      const details = [];
      for (const item of mapping) details.push({ ...item, detail: await this.client.workspace({ target: item.target }) });
      writeJson(path.join(this.folder, 'reports/normal-mouth-controls.json'), { ok: true, mapping: details,
        positionAdjustment: { mouthY: MOUTH_POSITION_Y, noseY: NOSE_POSITION_Y } });
      this.manifest.stages.normalMouthGeometry = { ok: true, revision: NORMAL_MOUTH_GEOMETRY_REVISION,
        report: 'reports/normal-mouth-controls.json' };
      this.save();
    }
    const verification = await this.verifyNormalMouth();
    if (!verification.ok) throw new Error('通常口のプレビュー検証に失敗しました。');
    await this.checkpoint('normal-mouth');
    this.manifest.stages.normalMouth = { ok: true, geometryRevision: NORMAL_MOUTH_GEOMETRY_REVISION,
      checkpoint: 'normal-mouth', report: 'reports/normal-mouth-verification.json', preview: 'previews/normal-mouth/index.html' };
    this.manifest.normalMouthReview = { required: true, approved: false, preview: this.manifest.stages.normalMouth.preview,
      previewSha256: sha256File(path.join(this.folder, this.manifest.stages.normalMouth.preview)) };
    this.manifest.status = 'awaiting-normal-mouth-review';
    this.save();
    return { ...this.manifest.stages.normalMouth, status: this.manifest.status, requiresUserReview: true, folder: this.folder };
  }

  async verifyNormalMouth() {
    const folder = path.join(this.folder, 'previews/normal-mouth'), frames = [];
    for (let index = 0; index < 21; index++) {
      const opening = index / 20;
      frames.push({ opening, ...await this.render({ ParamEyeExpression: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1,
        ParamMouthForm: 0, ParamMouthOpenY: opening }, path.join(folder, `frame-${String(index).padStart(2, '0')}.png`),
      { mouthNames: ['Mouth_Normal', 'Mouth_HalfOpen', 'Mouth_Open'] }) });
    }
    const images = frames.map((f) => readPngRgba(path.join(this.folder, f.file)));
    const viewport = this.faceViewport(), boxes = ['Mouth_Normal', 'Mouth_HalfOpen', 'Mouth_Open'].map((name) => this.sourceAsset(name).bounds);
    const bounds = [Math.min(...boxes.map((b) => b[0])) - 8, Math.min(...boxes.map((b) => b[1])) - 8,
      Math.max(...boxes.map((b) => b[2])) + 8, Math.max(...boxes.map((b) => b[3])) + 8];
    const allowed = new Uint8Array(images[0].width * images[0].height);
    for (let y = 0; y < images[0].height; y++) for (let x = 0; x < images[0].width; x++) {
      const cx = viewport.left + x * viewport.width / images[0].width, cy = viewport.top + y * viewport.height / images[0].height;
      if (cx >= bounds[0] && cx <= bounds[2] && cy >= bounds[1] && cy <= bounds[3]) allowed[y * images[0].width + x] = 1;
    }
    const differences = images.map((image) => imageDifference(images[0], image, allowed));
    const comparison = emptyImage(images[0].width * 3, images[0].height);
    for (let p = 0; p < comparison.data.length; p += 4) comparison.data.set([255, 255, 255, 255], p);
    let sheet = comparison;
    for (const [column, index] of [0, 7, 20].entries()) sheet = alphaOver(sheet, images[index], column * images[0].width, 0);
    writePngRgba(path.join(folder, 'comparison.png'), sheet);
    const midIndexes = [3, 7, 10, 13, 17];
    let midSheet = emptyImage(images[0].width * midIndexes.length, images[0].height);
    for (let p = 0; p < midSheet.data.length; p += 4) midSheet.data.set([255, 255, 255, 255], p);
    for (const [column, index] of midIndexes.entries()) midSheet = alphaOver(midSheet, images[index], column * images[0].width, 0);
    writePngRgba(path.join(folder, 'mid-range.png'), midSheet);
    // 通常会話はユーザー確認済みの55～90%に絞り、完全閉口と全開は手動確認用に残す。
    const order = [...Array.from({ length: 8 }, (_, i) => i + 11), ...Array.from({ length: 6 }, (_, i) => 17 - i)];
    const filenames = frames.map((f) => path.basename(f.file));
    const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>通常口の開閉確認</title><style>body{font:16px system-ui;background:#edf1f6;color:#20364a;max-width:1100px;margin:24px auto;padding:0 16px}button,input{font:inherit;margin:8px}input[type=range]{width:min(360px,60vw)}img{max-width:100%;height:auto;background:#fff}#frame{display:block;max-height:65vh;margin:auto}label{display:block;text-align:center}button{padding:8px 20px}.controls{text-align:center}</style><h1>通常口の開閉確認</h1><p>左から閉じ口・半開き口・全開口。会話再生は自然に見える55～90%の範囲を往復します。</p><img src="comparison.png" alt="閉じ口、半開き口、全開口の比較"><div class="controls"><button id="play">会話再生</button><button id="reset">完全に閉じる</button></div><label>再生速度 <input id="speed" type="range" min="5" max="60" step="1" value="10"><output id="speedValue">10 fps（往復1.4秒）</output></label><label>口の開き <input id="opening" type="range" min="0" max="20" value="0"><output id="value">0%</output></label><img id="frame" src="frame-00.png" alt="口の開閉プレビュー"><p>0～100%の形状は手動スライダーで確認できます。この段階では感情口の調整とCubismへの出力を行わず、通常口の確認を待っています。</p><script>const files=${JSON.stringify(filenames)},order=${JSON.stringify(order)},frame=document.getElementById('frame'),slider=document.getElementById('opening'),value=document.getElementById('value'),play=document.getElementById('play'),speed=document.getElementById('speed'),speedValue=document.getElementById('speedValue');let timer=null,cursor=0;files.forEach(f=>{const i=new Image();i.src=f});function show(i){frame.src=files[i];slider.value=i;value.value=Math.round(i*5)+'%'}function tick(){show(order[cursor]);cursor=(cursor+1)%order.length}function interval(){return 1000/Number(speed.value)}function updateSpeed(){const fps=Number(speed.value);speedValue.value=fps+' fps（往復'+(order.length/fps).toFixed(1)+'秒）';if(timer){clearInterval(timer);timer=setInterval(tick,interval())}}function stop(){clearInterval(timer);timer=null;play.textContent='会話再生'}play.onclick=()=>{if(timer){stop();return}play.textContent='停止';timer=setInterval(tick,interval())};speed.oninput=updateSpeed;slider.oninput=()=>{stop();show(Number(slider.value))};document.getElementById('reset').onclick=()=>{stop();cursor=0;show(0)};updateSpeed();</script></html>`;
    fs.writeFileSync(path.join(folder, 'index.html'), html);
    const checks = [
      { id: 'talk-loop-stays-in-natural-range', ok: order.length === 14 && Math.min(...order) === 11 && Math.max(...order) === 18 },
      { id: 'closed-half-full-distinct', ok: !imageDifference(images[0], images[7]).exact && !imageDifference(images[7], images[20]).exact },
      { id: 'fixed-render-size', ok: images.every((im) => im.width === images[0].width && im.height === images[0].height) },
      { id: 'outside-mouth-unchanged', ok: differences.every((diff) => diff.outsideChangedPixels === 0) },
      { id: 'upper-outline-repaired', ok: this.manifest.stages.mouthOutlineAssets?.ok === true },
    ];
    const report = {
      ok: checks.every((c) => c.ok),
      checks,
      frames,
      differences,
      allowedCanvasBounds: bounds,
      playbackOrder: order,
      conversationRange: [0.55, 0.9],
      fps: 10,
      playback: { adjustable: true, defaultFps: 10, minFps: 5, maxFps: 60 },
      visualReviewRequired: true,
    };
    writeJson(path.join(this.folder, 'reports/normal-mouth-verification.json'), report);
    if (report.ok && this.manifest.normalMouthReview?.required) {
      const preview = 'previews/normal-mouth/index.html';
      this.manifest.normalMouthReview.preview = preview;
      this.manifest.normalMouthReview.previewSha256 = sha256File(path.join(this.folder, preview));
      this.save();
    }
    return report;
  }

  async exportCmo3({ provisional = false } = {}) {
    this.loadCapabilities();
    if (!this.manifest.stages.normalMouth?.ok) throw new Error('通常口の調整と検証が完了していません。');
    if (!this.manifest.normalMouthReview?.approved) throw new Error('通常口のプレビューが承認されていません。');
    if (!provisional && (!this.manifest.stages.emotionMouth?.ok || !this.manifest.stages.fullVerification?.ok)) {
      throw new Error('感情口と225姿勢の検証が完了するまでは完成版CMO3を出力できません。');
    }
    const checkpoint = this.manifest.checkpoints?.['normal-mouth'];
    if (!checkpoint) throw new Error('通常口の復元ポイントがありません。');
    const checkpointFile = path.join(this.folder, checkpoint.file);
    if (sha256File(checkpointFile) !== checkpoint.sha256) throw new Error('通常口の復元ポイントのハッシュが一致しません。');
    await this.current();

    const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
    const relativeFolder = `exports/${provisional ? 'provisional-cmo3' : 'cmo3'}-${stamp}`;
    const outputFolder = path.join(this.folder, relativeFolder);
    fs.mkdirSync(outputFolder, { recursive: true });
    const result = await this.mutate('project_export_target', { target: 'cmo3', output_directory: outputFolder,
      settings: { timestamp: String(Date.now()), clips: 'true' } });
    const files = fs.readdirSync(outputFolder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name));
    const cmo3Files = files.filter((file) => file.toLowerCase().endsWith('.cmo3'));
    if (!cmo3Files.length) throw new Error('PSD2Liveの出力先にCMO3が生成されませんでした。');
    const warnings = provisional ? ['感情口の発話調整は未実施です。', '225姿勢の全体検証は未実施です。',
      'Cubism 5.3での保存・再読込は未検証です。'] : [];
    const report = { ok: true, provisional, sourceCheckpoint: { ...checkpoint }, warnings,
      files: files.map((file) => ({ file: path.relative(this.folder, file).replaceAll('\\', '/'), sha256: sha256File(file) })),
      operationResult: result };
    const reportFile = path.join(outputFolder, 'rig-face-cmo3-export.json');
    writeJson(reportFile, report);
    this.manifest.stages[provisional ? 'provisionalCmo3' : 'cmo3'] = { ok: true, provisional,
      folder: relativeFolder, report: path.relative(this.folder, reportFile).replaceAll('\\', '/'),
      files: cmo3Files.map((file) => path.relative(this.folder, file).replaceAll('\\', '/')) };
    if (provisional) this.manifest.provisionalCmo3Exported = true;
    else this.manifest.cmo3Exported = true;
    this.manifest.status = provisional ? 'provisional-cmo3-exported' : 'cmo3-exported';
    this.save();
    return { ok: true, provisional, folder: outputFolder, cmo3: cmo3Files, report: reportFile, warnings };
  }
}

export async function runFaceOperation(command, id, options = {}) {
  if (!['inspect', 'apply', 'verify', 'export'].includes(command)) throw new Error('rig-face prepare|inspect|apply|verify|export を指定してください。');
  const run = faceRun(id);
  if (command === 'export' && options['approve-normal-mouth']) {
    if (!run.manifest.stages.normalMouth?.ok) throw new Error('承認できる通常口プレビューがありません。');
    run.manifest.normalMouthReview = { ...run.manifest.normalMouthReview, approved: true,
      approvedAt: new Date().toISOString(), approvalSource: 'user-confirmed' };
    saveFaceRun(run.folder, run.manifest);
  }
  if (command === 'export' && !run.manifest.normalMouthReview?.approved) {
    throw new Error('通常口の確認後、--approve-normal-mouth を付けてください。');
  }
  if (command === 'export' && !options.provisional
    && (!run.manifest.stages.emotionMouth?.ok || !run.manifest.stages.fullVerification?.ok)) {
    throw new Error('感情口と225姿勢の検証は未完了です。現在の状態を確認用に出力する場合は --provisional を付けてください。');
  }
  if (command === 'apply' && options.stage === 'emotion-mouth' && !run.manifest.normalMouthReview.approved) {
    throw new Error('通常口のプレビューについて、ユーザーの確認を待っています。');
  }
  let token = process.env.PSD2LIVE_MCP_TOKEN;
  if (options['token-stdin']) {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    token = input.trim();
  }
  const client = new Psd2LiveClient({ endpoint: options.endpoint || process.env.PSD2LIVE_MCP_ENDPOINT, token, timeoutMs: 60000 });
  const session = new FaceAuthoringSession(id, client);
  try {
    if (options['resume-from']) {
      if (command !== 'apply' || !['eyes', 'normal-mouth'].includes(options['resume-from'])) throw new Error('--resume-from は apply で eyes または normal-mouth を指定してください。');
      await session.resumeFrom(options['resume-from']);
    }
    if (command === 'inspect') return await session.inspect();
    if (command === 'apply' && options.stage === 'eyes') return await session.configureEyes();
    if (command === 'apply' && options.stage === 'normal-mouth') return await session.configureNormalMouth();
    if (command === 'verify') {
      if (options.stage === 'eyes' && session.manifest.stages.eyes?.ok) return await session.verifyEyes();
      if (options.stage === 'normal-mouth' && session.manifest.stages.normalMouth?.ok) return await session.verifyNormalMouth();
      throw new Error('検証する完了済みの工程を --stage eyes または normal-mouth で指定してください。');
    }
    if (command === 'export') return await session.exportCmo3({ provisional: options.provisional === true });
    throw new Error('先に目の分類と階層の設定を完了してください。');
  } catch (error) {
    session.manifest.lastFailure = { command, stage: options.stage || null, code: error.code || 'operation_failed', at: new Date().toISOString() };
    session.save();
    throw error;
  }
}
