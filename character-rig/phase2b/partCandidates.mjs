import { base64ToBytes, makePart, readImage, validPartSource, validPlacement } from '../phase2a/project.mjs';

const leftParts = new Set(['hair-3', 'hair-8', 'body-3', 'body-5', 'limb-1', 'limb-3', 'face-1', 'face-3']);
const rightParts = new Set(['hair-4', 'hair-9', 'body-4', 'body-6', 'limb-2', 'limb-4', 'face-2', 'face-4']);
const order = ['hair-2', 'limb-3', 'limb-4', 'body-5', 'body-6', 'limb-1', 'limb-2', 'body-2',
  'body-1', 'body-7', 'body-8', 'body-3', 'body-4', 'head-1'];

export async function preparePartCandidates(candidates, canvas, decode, original) {
  const assets = [], parts = [];
  for (const candidate of candidates) {
    const { name, data, left, top, scale = 1, opacity = 1, visible = true, source } = candidate;
    if (typeof name !== 'string' || !name.trim() || name.length > 120 ||
        ![left, top, scale].every(Number.isFinite) || typeof visible !== 'boolean') throw new Error('素材の位置または名前が不正です。');
    const image = await readImage(new File([base64ToBytes(data)], name + '.png'), decode);
    if (image.mime !== 'image/png' || !validPartSource(source, image)) throw new Error('素材の種類または照合情報が不正です。');
    const part = makePart(image, canvas);
    Object.assign(part, { x: left + part.pivotX * scale, y: top + part.pivotY * scale, opacity, visible });
    Object.assign(part.transform, { scaleX: scale, scaleY: scale });
    if (!validPlacement(part, image)) throw new Error('素材の配置値が不正です。');
    if (source.kind === 'gemini' && original) {
      if (source.inputSha256 !== original.sha256 || !source.part) throw new Error('素材と原画が一致しません。');
      const allocation = candidate.task?.allocation;
      const drawOrder = order.indexOf(source.part);
      const hint = candidate.placementHint ?? { left, top, scale };
      const bounds = candidate.alphaBounds;
      const visible = bounds ? {
        left: hint.left + bounds.left * hint.scale, top: hint.top + bounds.top * hint.scale,
        width: bounds.width * hint.scale, height: bounds.height * hint.scale,
      } : undefined;
      part.material = {
        partId: source.part,
        side: leftParts.has(source.part) ? 'left' : rightParts.has(source.part) ? 'right' : 'unspecified',
        splitIndex: allocation ? allocation.index + 1 : candidate.task?.method === 'decompose' ? candidate.index : 1,
        splitCount: allocation?.count ?? (candidate.task?.method === 'decompose'
          ? Math.max(...candidate.task.images.filter(item => !item.background).map(item => item.index)) : 1),
        originalAssetId: original.id,
        placement: { left: hint.left, top: hint.top, width: image.width * hint.scale, height: image.height * hint.scale },
        ...(visible && { visible }),
        drawOrder: drawOrder < 0 ? order.length : drawOrder,
      };
    }
    assets.push({ ...image, source });
    parts.push(part);
  }
  return { assets, parts };
}
