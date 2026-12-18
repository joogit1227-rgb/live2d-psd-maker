import { fitDetectedHuman } from '../phase4/fitHumanTemplate.mjs';
import { jointKey, restGeometry } from '../phase4/rig.mjs';

const segments = {
  shoulder: ['shoulderCenter', 'shoulder'],
  upperArm: ['shoulder', 'elbow'],
  forearm: ['elbow', 'wrist'],
  hand: ['wrist', 'handEnd'],
  thigh: ['hip', 'knee'],
  shin: ['knee', 'ankle'],
  toe: ['ankle', 'toeEnd'],
};

export async function proposeSkeleton(state, original, detect, signal) {
  if (state.bones?.length) return { existing: true, warning: null };
  if (!original || !detect) return { warning: '原画がないため、骨格を自動で作れません。' };
  try {
    signal?.throwIfAborted();
    const found = await detect(original, signal);
    signal?.throwIfAborted();
    if (!found || found.width !== original.width || found.height !== original.height) {
      return { warning: '原画と関節の検出結果を照合できませんでした。' };
    }
    const { partial, ...skeleton } = fitDetectedHuman(state.canvas, found);
    const geometry = restGeometry({ ...state, ...skeleton });
    const joints = {};
    for (const bone of skeleton.bones) {
      const [role, side] = bone.roleId?.split('.') ?? [];
      for (const [index, end] of ['start', 'end'].entries()) {
        const key = jointKey(bone.id, end);
        const name = segments[role]?.[index];
        const raw = name && found.joints[(side === 'left' ? 'l_' : 'r_') + name];
        const point = geometry.points.get(key);
        joints[key] = raw && raw.confidence >= 0.4 && Math.hypot(point[0] - raw.x, point[1] - raw.y) < 1e-5
          ? 'detected' : 'estimated';
      }
    }
    return { skeleton: { ...skeleton, trialPose: [] }, joints, warning: partial ? '見えている範囲の骨格を作りました。手足など、見つからない関節があります。' : null };
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    return { warning: error.code === 'unavailable' ? 'この環境では関節を検出できません。現在の配置を確認できます。'
      : '骨格の基準になる関節を見つけられませんでした。現在の配置を確認できます。' };
  }
}
