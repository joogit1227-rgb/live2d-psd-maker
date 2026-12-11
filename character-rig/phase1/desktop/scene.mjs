import { requireSupportedCharacter } from '../../contract/characterValidation.mjs';
import { evaluateBones, orderBones, poseEntries } from '../../phase4/rig.mjs';

const identity = { x: 0, y: 0, angle: 0 };

export function transformPoint(pose, x, y) {
  const c = Math.cos(pose.angle);
  const s = Math.sin(pose.angle);
  return [pose.x + c * x - s * y, pose.y + s * x + c * y];
}

function inversePoint(pose, x, y) {
  return transformPoint({ ...identity, angle: -pose.angle }, x - pose.x, y - pose.y);
}

export const neutralTransform = Object.freeze({ rotationDeg: 0, scaleX: 1, scaleY: 1, flipX: false });

export function imageTransform(part, bone = identity) {
  const { rotationDeg, scaleX, scaleY, flipX } = part.transform ?? neutralTransform;
  const [x, y] = transformPoint(bone, part.x, part.y);
  const angle = bone.angle + rotationDeg * Math.PI / 180;
  const signedX = flipX ? -scaleX : scaleX;
  const [left, top] = transformPoint({ x, y, angle }, -part.pivotX * signedX, -part.pivotY * scaleY);
  return { pose: { x: left, y: top, angle }, scaleX: signedX, scaleY };
}

export function imagePoint(draw, x, y) {
  return transformPoint(draw.pose, x * draw.scaleX, y * draw.scaleY);
}

export function createScene(character) {
  requireSupportedCharacter(character);
  const rigid = character.requiredFeatures.includes('rigidFk');
  const graph = orderBones(character.bones, rigid);
  if (rigid) evaluateBones(graph, poseEntries(graph, character.trialPose ?? []));
  const meshes = new Map(character.meshes.map(mesh => [mesh.partId, mesh]));
  const expressions = new Map(character.expressions.map(expression => [expression.partId, expression]));
  const parts = character.parts.toSorted((a, b) => a.drawOrder - b.drawOrder);

  function bonePoses(input) {
    if (rigid) return evaluateBones(graph, poseEntries(graph, input?.pose ?? []));
    const bone = graph.byId.get(input?.boneId);
    return evaluateBones(graph, bone ? new Map([[bone.id, { absoluteRotation: input.rotationDeg }]]) : undefined);
  }

  const bind = bonePoses();
  const bindImages = new Map(parts.map(part => [part.id, imageTransform(part, bind.get(part.boneId)).pose]));
  return {
    evaluate(input) {
      const world = bonePoses(input);
      const draws = parts.filter(part => part.visible && part.opacity > 0).map(part => {
        const expression = expressions.get(part.id);
        const requested = input?.expressionId === expression?.id ? input?.variantId : null;
        const variant = expression && (
          expression.variants.find(item => item.id === requested) ??
          expression.variants.find(item => item.id === expression.defaultVariantId)
        );
        const mesh = meshes.get(part.id);
        const output = { id: part.id, assetId: variant?.assetId ?? part.assetId, opacity: part.opacity,
          ...imageTransform(part, world.get(part.boneId)) };
        if (!mesh) return output;
        const positions = mesh.vertices.map(vertex => {
          const rest = transformPoint(bindImages.get(part.id), vertex.x, vertex.y);
          const result = [0, 0];
          for (const weight of vertex.weights) {
            const local = inversePoint(bind.get(weight.boneId), ...rest);
            const moved = transformPoint(world.get(weight.boneId), ...local);
            result[0] += moved[0] * weight.value;
            result[1] += moved[1] * weight.value;
          }
          return result;
        });
        return {
          ...output,
          mesh: {
            positions,
            uvs: mesh.vertices.map(({u, v}) => [u, v]),
            indices: mesh.triangles.flat(),
          },
        };
      });
      return { world, draws };
    },
  };
}
