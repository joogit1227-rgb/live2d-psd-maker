import { editProject, validPlacement, verifyProjectStructure } from '../phase2a/project.mjs';
import { assemblyGeometry, proposeAssignment } from '../phase-r2/assignment.mjs';
import { classifyPart, proposeLayerOrder } from '../phase-r2/parts.mjs';
import { matchImagePlacement, placedBounds, rasterBounds } from '../phase-r2/placement.mjs';
import { placementKey, layerOrderKey, sameLayerOrder } from '../phase-r2/state.mjs';
import { meshSignature } from '../phase-r3/deformation.mjs';
import { along, deformationEvidence, partInputSignature, signature, sourcePoints, visibleAt } from '../phase-r3/evidence.mjs';
import { automaticVertexBudget, meshOptions } from '../phase-r3/meshPlan.mjs';
import { imageLocalPoint, renderMask } from '../phase3a/mask.mjs';
import { ikChains } from '../phase5/ik.mjs';
import { maxSceneVertices } from '../phase6/mesh.mjs';
import { evaluateMesh, improvement, jointProbes, motionSamples } from './motion.mjs';
import { partRoles, placementEvidence, placementTrials, shapeSamples } from './placement.mjs';
import { seamProposal } from './completion.mjs';
import { jointCorrection } from './joints.mjs';

export const repairLimits = Object.freeze({ perPart: 8, total: 24, deadlineMs: 3000 });
const meshLimit = 81;
const issue = (code, status, message, evidence = {}, severity = '確認') => ({ code, status, message, evidence, severity });
const eligible = part => part.visible && part.opacity > 0;

async function projectKey(project) {
  const assets = Object.values(project.assets).map(({ id, sha256, width, height, source }) => [id, sha256, width, height, source]);
  return signature([project.present, assets, project.masks, project.tiles, project.meshRecords, project.savedPoseRecords]);
}

function canPlace(part, record, asset, allowBinding = false) {
  return Boolean(record && !record.manualPlacement && record.placement === placementKey(part) &&
    !part.locked && !part.cutout && !part.meshId && (!part.boneId || allowBinding) && !part.guideStatic && !part.guideRigid &&
    asset.source?.kind !== 'psd');
}

function scopeIncludes(target, part, parts, meshes, geometry) {
  if (!target || target.has(part.id)) return true;
  const bones = item => [item.boneId, ...(meshes?.[item.meshId]?.vertices.flatMap(v => v.weights.map(w => w.boneId)) ?? [])];
  const connected = id => id && (geometry?.graph.byId.get(id)?.parentId ?? null);
  const reference = parts.filter(p => target.has(p.id)).flatMap(bones).filter(Boolean);
  return reference.length > 0 && bones(part).some(id => id && (reference.includes(id) || reference.includes(connected(id)) ||
    reference.some(ref => connected(ref) === id)));
}

function inspectRange(part, tag, rig, visible) {
  if (!rig || !visible) return false;
  if (tag.region === 'ornament') {
    // An accessory can occupy the torso or a limb. Simultaneous coverage of the torso
    // and both thighs is evidence that the image needs to be classified again.
    return ['spine', 'thigh.left', 'thigh.right'].every(role => {
      const bone = rig.roles.get(role);
      return bone && [0.35, 0.65].every(t => visible(along(...sourcePoints(rig.geometry, bone), t)));
    });
  }
  if (!['rigid', 'swing'].includes(tag.kind)) return false;
  const [id] = partRoles(tag);
  if (!/^(toe|hand)\./.test(id ?? '')) return false;
  let bone = rig.roles.get(id);
  for (let i = 0; i < 2 && bone?.parentId; i++) bone = rig.geometry.graph.byId.get(bone.parentId);
  if (!bone || !/^(thigh|upperArm)\./.test(bone.roleId ?? '')) return false;
  const [a, b] = sourcePoints(rig.geometry, bone);
  return [0.25, 0.5, 0.75].every(at => visible(along(a, b, at)));
}

function duplicateRows(rows) {
  for (const [i, a] of rows.entries()) for (const b of rows.slice(i + 1)) {
    if (!a.bounds || !b.bounds || !a.visible || !b.visible || a.tag.kind === 'fixed' || b.tag.kind === 'fixed') continue;
    const left = Math.max(a.bounds.left, b.bounds.left), right = Math.min(a.bounds.right, b.bounds.right);
    const top = Math.max(a.bounds.top, b.bounds.top), bottom = Math.min(a.bounds.bottom, b.bounds.bottom);
    if (left >= right || top >= bottom) continue;
    if (a.asset.sha256 === b.asset.sha256 && placementKey(a.part) === placementKey({ ...b.part, assetId: a.part.assetId })) {
      a.issues.push(issue('duplicate-source', 'ユーザー確認が必要', '同じ絵が同じ位置にあります。', { other: b.id }));
      b.issues.push(issue('duplicate-source', 'ユーザー確認が必要', '同じ絵が同じ位置にあります。', { other: a.id }));
    } else if ((a.rangeMismatch || b.rangeMismatch || a.tag.region === 'clothing' || b.tag.region === 'clothing' ||
      a.tag.region === 'ornament' || b.tag.region === 'ornament') &&
      (a.part.meshId || b.part.meshId)) {
      let shared = 0;
      for (let y = 1; y < 6; y++) for (let x = 1; x < 6; x++) {
        const point = [left + (right - left) * x / 6, top + (bottom - top) * y / 6];
        if (a.visible(point) && b.visible(point)) shared++;
      }
      if (shared >= 8) {
        const note = id => issue('layer-overlap', 'ユーザー確認が必要', '動かす絵と重なる素材があります。曲げたときに元の絵が残るか確認してください。', { other: id, shared });
        a.issues.push(note(b.id)); b.issues.push(note(a.id));
      }
    }
  }
}

export async function diagnoseRig(project, { rasters = new Map(), targetIds, signal, onPart } = {}) {
  signal?.throwIfAborted();
  const key = await projectKey(project);
  const state = project.present, original = project.assets[state.original?.assetId];
  const rig = assemblyGeometry(state), geometry = rig?.geometry;
  const chains = geometry ? ikChains(geometry) : [];
  const target = targetIds && new Set(targetIds);
  const rows = [];
  const originalRaster = rasters.get(original?.id);
  for (const part of state.parts.filter(eligible)) {
    await onPart?.(part);
    signal?.throwIfAborted();
    const asset = project.assets[part.assetId], raster = rasters.get(part.assetId);
    const record = state.assembly?.parts[part.id];
    const tag = classifyPart(part, asset, original);
    const mask = raster && part.cutout ? renderMask(project.masks[part.cutout.maskId], project.tiles, asset) : null;
    const visible = raster && visibleAt(part, raster, mask);
    const row = { id: part.id, name: part.name, part, asset, raster, tag, bounds: placedBounds(part, asset, raster),
      visible, record, mask, issues: [], targeted: !target || target.has(part.id) };
    rows.push(row);
    if (tag.kind === 'fixed') continue;
    if (tag.stale || !raster || !rasterBounds(raster)) row.issues.push(issue('material', '素材の補正・再生成が必要', '原画に対応する素材が見つからないか、絵が空です。'));
    if (tag.stale || !raster) continue;
    row.rangeMismatch = inspectRange(part, tag, rig, visible);
    if (row.rangeMismatch) row.issues.push(issue('part-range', '素材の補正・再生成が必要', '指定された部位より広い範囲が描かれています。', {}, '要修正'));
    if (tag.region === 'clothing' && tag.kind === 'deform' && tag.roles.includes('pelvis')) {
      row.issues.push(issue('garment-range', '現行方式では対応困難', '服のどの範囲を動かすか分けて確認してください。'));
    }
    if (!geometry) row.issues.push(issue('missing-rig', '再計算が必要', '先に骨格を作ってください。'));
    const relevant = scopeIncludes(target, part, state.parts, project.meshRecords, geometry);
    if (!relevant) continue;
    row.samples = originalRaster ? shapeSamples(raster) : [];
    row.occluded = point => state.parts.slice(state.parts.indexOf(part) + 1).some(layer => {
      if (!eligible(layer) || layer.assetId === part.assetId) return false;
      const covered = rasters.get(layer.assetId);
      return covered && !layer.cutout && visibleAt(layer, covered)(point);
    });
    row.fit = placementEvidence(originalRaster, raster, part, tag, rig, row.samples, mask, row.occluded);
    const protectedPlacement = !canPlace(part, record, asset);
    if (originalRaster && !part.meshId && !row.fit.supported && !record?.manualPlacement) {
      row.issues.push(issue('placement', protectedPlacement ? 'ユーザー確認が必要' : '自動補正可能', '原画と重ねて位置を確認してください。', row.fit));
    }
    if (row.fit.opposite > row.fit.joint && row.fit.opposite >= 2 / 3) row.issues.push(issue('side', 'ユーザー確認が必要', '素材の左右が合っていない可能性があります。', row.fit));
    if (part.boneId && tag.roles.length && !partRoles(tag).includes(geometry?.graph.byId.get(part.boneId)?.roleId)) {
      row.issues.push(issue('binding-role', 'ユーザー確認が必要', '追従先と素材の部位が一致しません。'));
    }
    if ((record?.influences?.length && !part.meshId && !part.boneId) || (!part.boneId && !part.meshId && tag.kind === 'rigid')) {
      row.issues.push(issue('binding-missing', '再計算が必要', '追従先を現在の位置から確認してください。'));
    }
    const mesh = project.meshRecords?.[part.meshId];
    if (!mesh) continue;
    row.mesh = mesh;
    row.ownedMesh = !part.locked && record?.deformation?.meshId === mesh.id && record.deformation.output === await meshSignature(mesh);
    const value = deformationEvidence(project, part, geometry, chains, raster, originalRaster, mask);
    const chain = value.chain ?? chains.find(chain => chain.a && partRoles(tag).includes(chain.a.roleId));
    if (chain?.reason) row.issues.push(issue('ik', 'ユーザー確認が必要', chain.reason));
    if (!chain || chain.reason) continue;
    row.motion = motionSamples(project, geometry, chains, chain);
    row.probes = value.mode === 'mesh' ? jointProbes(value, point => imageLocalPoint(part, ...point)) : [];
    row.deformation = value;
    row.diagnostics = evaluateMesh(part, asset, raster, mesh, geometry, row.motion, visible, row.probes);
    if (row.diagnostics.some(sample => sample.requested && (sample.limited || sample.reason))) {
      row.issues.push(issue('ik-limited', 'ユーザー確認が必要', '今の固定や回転範囲では届かない姿勢があります。'));
    }
    const bad = row.diagnostics.find(sample => sample.unsafe || sample.stretch?.[0] < 0.5 || sample.stretch?.[1] > 2 || sample.compression < 0.5);
    if (bad) row.issues.push(issue('bend', row.ownedMesh && row.probes.length ? '自動補正可能' : 'ユーザー確認が必要',
      `${bad.label}ときの絵のつぶれや伸びを確認してください。`, { pose: bad.label, stretch: bad.stretch }, bad.unsafe ? '要修正' : '確認'));
    if (mesh.vertices.length > meshLimit) row.issues.push(issue('part-budget', 'ユーザー確認が必要', 'この素材は自動設定より細かく分割されています。', { vertices: mesh.vertices.length }));
  }
  for (const row of rows.filter(row => row.motion && row.deformation?.chain)) {
    const candidates = row.motion.filter(sample => sample.requested && sample.actual >= 29.9);
    row.completion = candidates.map(sample => seamProposal(row, rows, geometry, sample)).find(Boolean);
    if (row.completion) row.issues.push(issue('seam', '素材の補正・再生成が必要',
      `${row.completion.pose}ときに絵のつなぎ目に隙間ができます。`, row.completion));
  }
  duplicateRows(rows);
  const byId = new Map(rows.map(row => [row.id, row]));
  const ownedOrder = sameLayerOrder(state.assembly?.order, layerOrderKey(state.parts));
  const ordered = proposeLayerOrder(state.parts, byId, new Set(ownedOrder ? rows.filter(row => row.tag.trusted &&
    !row.part.cutout && !row.part.locked && !row.record?.manualPlacement).map(row => row.id) : []));
  for (const id of ordered.warnings) byId.get(id)?.issues.push(issue('layer-order', 'ユーザー確認が必要', '重なり順を確認してください。'));
  if (ordered.conflict) for (const row of rows) row.issues.push(issue('layer-cycle', 'ユーザー確認が必要', '素材の前後関係が矛盾しています。'));
  const movedOrder = ordered.order.filter((id, index) => id !== state.parts[index].id);
  const orderSafe = !ordered.conflict && !ordered.warnings.length && movedOrder.length > 0 && movedOrder.every(id => {
    const row = byId.get(id);
    return row?.targeted && row.tag.order !== undefined && !row.issues.some(problem => problem.code.startsWith('layer-'));
  });
  for (const id of movedOrder) byId.get(id)?.issues.push(issue('front-back', orderSafe ? '自動補正可能' : 'ユーザー確認が必要', '原画に合う前後関係を確認してください。'));
  const sceneVertices = state.parts.reduce((n, part) => n + (project.meshRecords?.[part.meshId]?.vertices.length ?? 0), 0);
  const autoVertices = state.parts.reduce((n, part) => {
    const automatic = part.meshId && state.assembly?.parts[part.id]?.deformation?.meshId === part.meshId;
    return n + (automatic ? project.meshRecords[part.meshId].vertices.length : 0);
  }, 0);
  if (autoVertices > automaticVertexBudget) {
    for (const row of rows.filter(row => row.mesh)) row.issues.push(issue('scene-budget', 'ユーザー確認が必要', 'キャラクター全体の分割が自動設定の目安を超えています。', { autoVertices }));
  }
  return { base: project, key, targetIds, rig, chains, original, originalRaster, rows, sceneVertices, autoVertices,
    order: orderSafe ? ordered.order : undefined, movedOrder };
}

export async function planRigRepair(project, report, { signal, onPart, detect } = {}) {
  await assertCurrent(project, report);
  const changes = [], records = { ...project.meshRecords };
  let trials = 0, exhausted = false, auto = report.autoVertices, scene = report.sceneVertices;
  const start = performance.now();
  for (const row of report.rows.filter(row => row.targeted)) {
    await onPart?.(row.part);
    signal?.throwIfAborted();
    let count = 0;
    function trial() {
      if (trials >= repairLimits.total || performance.now() - start >= repairLimits.deadlineMs) { exhausted = true; return false; }
      if (count >= repairLimits.perPart) return false;
      count++; trials++; return true;
    }
    const { part, asset, raster, tag, record } = row;
    if (part.locked || tag.stale || tag.kind === 'fixed' || row.rangeMismatch || row.issues.some(problem => problem.code === 'side')) continue;
    if (row.ownedMesh && row.diagnostics && row.probes.length && row.issues.some(problem => problem.code === 'bend')) {
      let best;
      const allowance = Math.min(meshLimit, automaticVertexBudget - auto + row.mesh.vertices.length, maxSceneVertices - scene + row.mesh.vertices.length);
      for (const option of meshOptions(part, asset, row.deformation, report.rig.geometry, allowance, row.mesh.focus, [0.7, 0.55, 0.4, 0.3, 0.85, 1])) {
        if (!trial()) break;
        const tested = evaluateMesh(part, asset, raster, option.mesh, report.rig.geometry, row.motion, row.visible, row.probes);
        const gain = improvement(row.diagnostics, tested);
        const newGap = row.motion.some(sample => sample.requested && sample.actual >= 29.9 &&
          seamProposal(row, report.rows, report.rig.geometry, sample, option.mesh) &&
          !seamProposal(row, report.rows, report.rig.geometry, sample));
        if (performance.now() - start >= repairLimits.deadlineMs) { exhausted = true; break; }
        if (newGap) continue;
        if (gain >= 0.05 && (!best || gain > best.gain)) best = { mesh: option.mesh, gain, diagnostics: tested };
      }
      if (best) {
        const mesh = best.mesh;
        if (await meshSignature(mesh) !== record.deformation.output) {
          records[mesh.id] = mesh;
          changes.push({ id: part.id, meshId: mesh.id, diagnostics: best.diagnostics, gain: best.gain,
            deformation: { meshId: mesh.id, output: await meshSignature(mesh), input: await partInputSignature(project, part, row.deformation, report.rig.geometry) } });
          auto += mesh.vertices.length - row.mesh.vertices.length;
          scene += mesh.vertices.length - row.mesh.vertices.length;
        }
      }
      continue;
    }
    const autoRebind = Boolean(part.boneId && record?.binding === part.boneId && row.issues.some(problem => problem.code === 'binding-role'));
    if (!row.fit || !canPlace(part, record, asset, autoRebind) || !tag.trusted || !report.originalRaster || !partRoles(tag).length ||
      row.issues.some(problem => ['garment-range', 'duplicate-source'].includes(problem.code))) continue;
    let placed = part, fit = row.fit;
    if (!autoRebind && row.issues.some(problem => problem.code === 'placement') && !fit.supported && trial()) {
      const matched = matchImagePlacement(report.originalRaster, raster, part);
      const candidates = [];
      for (const adjustment of placementTrials(part, report.originalRaster, matched)) {
        if (!trial()) break;
        const next = { ...part, ...adjustment };
        if (!validPlacement(next, asset)) continue;
        const proof = placementEvidence(report.originalRaster, raster, next, tag, report.rig, row.samples, row.mask, row.occluded);
        if (performance.now() - start >= repairLimits.deadlineMs) { exhausted = true; break; }
        if (proof.known >= 12 && proof.outline >= 0.6 && proof.joint >= 2 / 3 && proof.opposite < proof.joint) candidates.push({ next, proof });
      }
      candidates.sort((a, b) => b.proof.score - a.proof.score);
      const [top, runnerUp] = candidates;
      if (top && !exhausted && top.proof.score - Math.max(fit.score, runnerUp?.proof.score ?? 0) >= 0.08) {
        placed = top.next;
        fit = top.proof;
      }
    }
    const confirmed = fit.supported || placed !== part;
    const assignment = proposeAssignment(autoRebind ? { ...placed, boneId: null } : placed,
      { tag, bounds: placedBounds(placed, asset, raster), placed: confirmed }, report.rig, autoRebind ? { ...record, binding: null } : record);
    const binding = confirmed && fit.joint >= 2 / 3 && fit.opposite < fit.joint && assignment.status === 'assigned' ? assignment.boneId : null;
    const fresh = confirmed && assignment.influences && assignment.influences.join(',') !== record.influences?.join(',');
    if (placed !== part || binding || fresh) changes.push({ id: part.id, placed, binding, assignment });
  }
  signal?.throwIfAborted();
  // Check estimated joints separately. Do not combine an assembly change with a geometry change
  // evaluated against the earlier arrangement.
  const order = !changes.length && !exhausted ? report.order : undefined;
  const joint = changes.length || exhausted || order ? null : await jointCorrection(report, detect, signal);
  const result = changes.length || joint?.bones || order ? editProject(project, state => {
    if (joint?.bones) { state.bones = joint.bones; state.jointLinks = joint.jointLinks; }
    if (order) {
      const parts = new Map(state.parts.map(part => [part.id, part]));
      state.parts = order.map(id => parts.get(id));
      state.assembly.order = layerOrderKey(state.parts);
    }
    for (const change of changes) {
      const part = state.parts.find(item => item.id === change.id);
      const record = state.assembly.parts[part.id];
      if (change.meshId) { part.meshId = change.meshId; record.deformation = change.deformation; continue; }
      Object.assign(part, change.placed);
      record.placement = placementKey(part);
      record.placedFor = report.original.sha256;
      if (change.binding) { part.boneId = change.binding; record.binding = change.binding; }
      if (change.assignment.influences) record.influences = change.assignment.influences;
    }
  }, [], {}, project.savedPoseRecords, records) : project;
  if (result !== project) verifyProjectStructure(result);
  if (joint?.bones) changes.push({ id: joint.partId, joint });
  if (order) for (const id of report.movedOrder) changes.push({ id, order: true });
  return { base: project, key: report.key, result, changes, joint, rows: report.rows, trials, exhausted };
}

async function assertCurrent(project, plan) {
  if (project !== plan.base || await projectKey(project) !== plan.key) {
    throw new Error('素材や骨格が変わりました。動きをもう一度チェックしてください。');
  }
}

export async function applyRigRepair(project, plan) {
  await assertCurrent(project, plan);
  return plan.result;
}
