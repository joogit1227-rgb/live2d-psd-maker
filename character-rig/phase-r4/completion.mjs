import { imagePoint, imageTransform } from '../phase1/desktop/scene.mjs';
import { editProject, makePart, verifyProjectStructure } from '../phase2a/project.mjs';
import { imageLocalPoint } from '../phase3a/mask.mjs';
import { mapPoint, transformPartBetween } from '../phase4/rig.mjs';
import { prepareSkin, skinVertices } from '../phase6/mesh.mjs';
import { visibleAt } from '../phase-r3/evidence.mjs';
import { meshMapping } from './motion.mjs';

export function seamProposal(row, rows, geometry, sample, mesh = row.mesh) {
  const chain = row.deformation?.chain;
  if (!chain || !sample?.world || !mesh) return null;
  const distal = geometry.graph.ordered.filter(bone => bone.parentId === chain.b.id && /^(hand|toe)\./.test(bone.roleId ?? ''));
  if (distal.length !== 1) return null;
  const neighbors = rows.filter(other => other.raster && other.part.boneId === distal[0].id && !other.part.meshId);
  if (neighbors.length !== 1) return null;
  const [neighbor] = neighbors;
  const bind = geometry.world, world = sample.world, point = mapPoint(world.get(chain.b.id), chain.b.length, 0);
  const rest = mapPoint(bind.get(chain.b.id), chain.b.length, 0);
  if (!row.visible(rest) && !neighbor.visible(rest)) return null;
  const frame = imageTransform(row.part);
  const skin = prepareSkin(mesh, v => imagePoint(frame, v.x, v.y), bind);
  const map = meshMapping(mesh, skinVertices(skin, world, new Float64Array(skin.points.length)));
  const neighborFrame = transformPartBetween(neighbor.part, bind.get(distal[0].id), world.get(distal[0].id));
  const neighborVisible = visibleAt(neighborFrame, neighbor.raster, neighbor.mask);
  const source = map.inverse(point);
  if (!source || row.visible(imagePoint(frame, ...source)) || neighborVisible(point)) return null;
  const step = Math.max(2, Math.min(8, chain.b.length * 0.07));
  const angle = world.get(chain.b.id).angle;
  const test = direction => [point[0] + Math.cos(angle) * direction * step, point[1] + Math.sin(angle) * direction * step];
  const nearMain = map.inverse(test(-1));
  if (!nearMain || !row.visible(imagePoint(frame, ...nearMain)) || !neighborVisible(test(1))) return null;
  const [x, y] = source.map(Math.floor);
  const radius = Math.min(12, Math.max(2, Math.ceil(Math.hypot(source[0] - nearMain[0], source[1] - nearMain[1]))));
  if (x < 0 || y < 0 || x >= row.asset.width || y >= row.asset.height) return null;
  return { x, y, radius, neighborId: neighbor.id, pose: sample.label };
}

export function completionMask(row, proposal) {
  const { width, height } = row.asset;
  const { x, y, radius } = proposal;
  const frame = imageTransform(row.part);
  const values = new Uint8Array(width * height);
  let area = 0;
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++) {
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
      if ((xx - x) ** 2 + (yy - y) ** 2 > radius ** 2 || row.visible(imagePoint(frame, xx + 0.5, yy + 0.5))) continue;
      values[yy * width + xx] = 255;
      area++;
    }
  }
  return { width, height, values, area };
}

export function adoptCompletedPart(project, scope, asset, source) {
  if (project !== scope.base || !project.present.original) throw new Error('素材が変わりました。');
  const part = project.present.parts.find(item => item.id === scope.id);
  const mesh = project.meshRecords?.[part?.meshId];
  if (!mesh || part.locked || part.cutout || project.assets[part.assetId]?.sha256 !== scope.asset.sha256) {
    throw new Error('補完対象の編集状態を確認してください。');
  }
  if (asset.sha256 !== source.sha256 || asset.width !== scope.asset.width || asset.height !== scope.asset.height ||
    source.parentPartId !== part.id || source.inputSha256 !== project.assets[project.present.original.assetId].sha256) {
    throw new Error('補完した画像の由来と寸法を確認できません。');
  }
  const completed = { ...asset, source: Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined)) };
  const storedMesh = { ...mesh, id: 'mesh-' + crypto.randomUUID(), assetId: completed.id };
  const copy = { ...part, id: makePart(scope.asset, project.present.canvas).id, name: part.name + '（補完前）', visible: false };
  delete copy.meshId;
  const next = editProject(project, state => {
    const index = state.parts.findIndex(item => item.id === part.id);
    const updated = { ...part, assetId: completed.id, meshId: storedMesh.id };
    if (updated.material && updated.material.partId !== completed.source.part) delete updated.material;
    state.parts.splice(index, 1, copy, updated);
    const entry = state.assembly?.parts[part.id];
    if (entry) delete entry.deformation;
  }, [completed], {}, project.savedPoseRecords, { ...project.meshRecords, [storedMesh.id]: storedMesh });
  verifyProjectStructure(next);
  return next;
}
