import { degrees, mapPoint } from '../phase4/rig.mjs';
import { bendDirection, chainPoints } from '../phase5/ik.mjs';
import { withinLimit } from '../phase5/poseConstraints.mjs';
import { changeTrialPose, poseWorld, resolvePose } from '../phase5/posePins.mjs';

const radians = Math.PI / 180;

function relativeBend(chain, world) {
  return degrees(world.get(chain.b.id).angle - world.get(chain.a.id).angle);
}

export function proposeIk(project, geometry, chain) {
  const state = project.present;
  const rest = chainPoints(chain, geometry.world);
  const natural = bendDirection(rest.base, rest.joint, rest.end);
  const direction = state.ikBends?.[chain.key]?.direction ?? natural ?? chain.defaultBend;
  const bend = state.ikBends?.[chain.key] ? null : { upperId: chain.a.id, lowerId: chain.b.id, direction };
  let limit = null;
  if (natural === direction && !state.poseLimits?.[chain.b.id]) {
    const restAngle = relativeBend(chain, geometry.world);
    const extent = Math.max(0, 90 - Math.abs(restAngle));
    const proposed = { enabled: true, minDeg: direction < 0 ? -extent : -Math.abs(restAngle),
      maxDeg: direction < 0 ? Math.abs(restAngle) : extent };
    const poses = [state.trialPose, ...Object.values(project.savedPoseRecords ?? {}).map(item => item.trialPose)];
    if (extent > 0 && poses.every(pose => withinLimit(pose?.find(item => item.boneId === chain.b.id)?.rotationDeg ?? 0, proposed))) {
      limit = proposed;
    }
  }
  return { direction, bend, limit };
}

export function probePoses(state, geometry, chains, chain, direction, angles = [30, 60, 90]) {
  state = { ...state, trialPose: state.trialPose ?? [] };
  const before = poseWorld(state, geometry.graph);
  const { joint } = chainPoints(chain, before);
  const upper = before.get(chain.a.id);
  const samples = [{ label: '初期姿勢', world: geometry.world, pose: [] },
    { label: '現在の姿勢', world: before, pose: state.trialPose ?? [] }];
  function probe(label, solve, requested) {
    try {
      const result = solve();
      const actual = Math.abs(relativeBend(chain, result.world));
      const limited = requested !== undefined && Math.abs(actual - requested) > 0.1;
      samples.push({ label, actual, requested, limited, world: result.world, pose: result.trialPose });
    } catch (error) { samples.push({ label, requested, reason: error.message }); }
  }
  for (const requested of angles) {
    const bearing = upper.angle + direction * requested * radians;
    const target = [joint[0] + Math.cos(bearing) * chain.b.length, joint[1] + Math.sin(bearing) * chain.b.length];
    probe(`${requested}°曲げる`, () => resolvePose(state, geometry, chains, before, { chain, target }), requested);
  }
  if (chain.key.endsWith('Arm')) {
    const sign = chain.a.roleId.endsWith('.left') ? -1 : 1;
    const id = chain.a.id;
    const current = state.trialPose?.find(item => item.boneId === id)?.rotationDeg ?? 0;
    const next = { ...state, trialPose: changeTrialPose(state, id, { rotationDeg: current + sign * 35 }) };
    probe('腕を上げる', () => resolvePose(next, geometry, chains, before, { fkId: id }));
  }
  const pelvis = geometry.graph.ordered.find(bone => bone.roleId === 'pelvis');
  if (pelvis) {
    let root = pelvis;
    while (root.parentId !== null) root = geometry.graph.byId.get(root.parentId);
    const old = state.trialPose?.find(item => item.boneId === root.id);
    const next = { ...state, trialPose: changeTrialPose(state, root.id, { dy: (old?.dy ?? 0) + state.canvas.height * 0.025 }) };
    probe('胴体を動かす', () => resolvePose(next, geometry, chains, before, {}));
  }
  return samples;
}
