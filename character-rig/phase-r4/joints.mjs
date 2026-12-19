import { fitDetectedHuman } from '../phase4/fitHumanTemplate.mjs';
import { jointKey, moveRestJoints, restGeometry } from '../phase4/rig.mjs';
import { ikChains } from '../phase5/ik.mjs';
import { partRoles } from './placement.mjs';

const landmarks = { upperArm: 'elbow', thigh: 'knee' };

export async function jointCorrection(report, detect, signal) {
  if (!detect || !report.rig || !report.original) return null;
  const { base, chains, rows, rig, original } = report, state = base.present, geometry = rig.geometry;
  const candidates = chains.flatMap(chain => {
    if (chain.reason || !chain.a || !chain.b) return [];
    const key = jointKey(chain.a.id, 'end');
    const group = geometry.members.get(key);
    if (!group?.length || !group.every(endpoint => state.assembly?.joints?.[endpoint] === 'estimated')) return [];
    const supporting = rows.filter(row => row.targeted && row.tag.trusted && row.visible && !row.rangeMismatch &&
      !row.part.locked && partRoles(row.tag).includes(chain.a.roleId) && partRoles(row.tag).includes(chain.b.roleId));
    const old = geometry.points.get(key);
    return supporting.length === 1 && !supporting[0].visible(old) ? [{ chain, key, old, row: supporting[0] }] : [];
  });
  if (!candidates.length) return null;
  let found;
  try { found = await detect(original, signal); }
  catch (error) { signal?.throwIfAborted(); return { reason: '現在は原画の関節を再検出できません。' }; }
  signal?.throwIfAborted();
  if (found?.width !== original.width || found?.height !== original.height) return null;
  const fitted = restGeometry({ ...state, ...fitDetectedHuman(state.canvas, found) });
  for (const { chain, key, old, row } of candidates) {
    const [role, side] = chain.a.roleId.split('.');
    const raw = found.joints?.[(side === 'left' ? 'l_' : 'r_') + landmarks[role]];
    const bone = fitted.graph.ordered.find(item => item.roleId === chain.a.roleId);
    if (!bone || !(raw?.confidence >= 0.75)) continue;
    const point = fitted.points.get(jointKey(bone.id, 'end'));
    if (!row.visible(point) || Math.hypot(point[0] - old[0], point[1] - old[1]) > Math.min(chain.a.length, chain.b.length) * 0.15) continue;
    const blocked = state.trialPose?.length || state.ikPins || state.poseLimits || state.ikBends ||
      Object.keys(base.savedPoseRecords ?? {}).length || rows.some(item => {
        const mesh = base.meshRecords?.[item.part.meshId];
        return chain.affected.has(item.part.boneId) || mesh?.vertices.some(v => v.weights.some(w => chain.affected.has(w.boneId)));
      });
    if (blocked) return { partId: row.id, point, old, reason: '今の固定、ポーズ、または曲がり方に影響するため、自動で動かしません。' };
    const draft = structuredClone(state);
    moveRestJoints(draft, [[key, point]], { geometry });
    if (ikChains(restGeometry(draft)).find(item => item.key === chain.key)?.reason) continue;
    return { partId: row.id, point, old, bones: draft.bones, jointLinks: draft.jointLinks };
  }
  return null;
}
