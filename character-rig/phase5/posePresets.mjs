import { degrees, restGeometry } from '../phase4/rig.mjs';
import { chainPoints, ikChains } from './ik.mjs';
import { changeTrialPose, distalBone, pelvisControl, poseWorld, resolvePose } from './posePins.mjs';

const rad = Math.PI / 180;
export const posePresets = [
  ['standing', '基本立ち姿'], ['a', 'Aポーズ'], ['t', 'Tポーズ'], ['raised', '両手を上げる'],
  ['left-hand', '左手を上げる'], ['left-knee', '左膝を上げる'], ['lunge', 'ランジ風'], ['squat', 'スクワット風'],
];
const arms = (left, right) => ({
  'upperArm.left': left, 'forearm.left': left, 'upperArm.right': right, 'forearm.right': right,
});
const targets = {
  standing: {}, a: arms(55, 125), t: arms(0, 180), raised: arms(-55, -125),
  'left-hand': { 'upperArm.left': -65, 'forearm.left': -85 },
  'left-knee': { 'thigh.left': 15, 'shin.left': 100 },
  lunge: { 'thigh.left': 35, 'shin.left': 115, 'thigh.right': 130, 'shin.right': 115 },
};

export function presetPose(state, id) {
  if (!posePresets.some(([key]) => key === id)) throw new Error('用意されたポーズを選んでください。');
  const geometry = restGeometry(state), graph = geometry.graph, chains = ikChains(geometry);
  if (chains.some(chain => !chain.a)) throw new Error('プリセットには、左右の腕と脚がつながった人型骨格が必要です。');
  const base = { ...state, trialPose: [], ikBends: undefined };
  if (id === 'squat') {
    const waist = pelvisControl(graph, geometry.world);
    if (!waist || graph.ordered.filter(bone => bone.parentId === null).length !== 1) {
      throw new Error('スクワットには、腰を含む1本の骨格が必要です。');
    }
    const legs = chains.filter(chain => chain.key.endsWith('Leg'));
    const dy = legs.reduce((total, chain) => total + chain.a.length + chain.b.length, 0) * 0.06;
    const ikPins = Object.fromEntries(legs.map(chain => {
      const toe = distalBone(chain, geometry);
      return [chain.key, { upperId: chain.a.id, lowerId: chain.b.id, point: chainPoints(chain, geometry.world).end,
        ...(toe && { angle: { boneId: toe.id, worldDeg: degrees(geometry.world.get(toe.id).angle) } }) }];
    }));
    const { trialPose, ikBends } = resolvePose({ ...base, ikPins, trialPose: [{ boneId: waist.root.id,
      rotationDeg: 0, dy }] }, geometry, chains, geometry.world);
    return { trialPose, ikBends };
  }
  for (const bone of graph.ordered) {
    const angle = targets[id][bone.roleId];
    if (angle === undefined) continue;
    const parent = poseWorld(base, graph).get(bone.parentId);
    const rotationDeg = degrees((angle - bone.rotationDeg % 360) * rad - parent.angle);
    base.trialPose = changeTrialPose(base, bone.id, { rotationDeg });
  }
  return { trialPose: base.trialPose };
}
