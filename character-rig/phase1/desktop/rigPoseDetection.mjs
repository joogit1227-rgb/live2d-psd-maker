import { base64ToBytes } from '../../phase2a/project.mjs';

export async function detectOriginalPose(asset, signal) {
  const deadline = AbortSignal.timeout(23000);
  const response = await fetch('/api/character-rig/pose', {
    method: 'POST', headers: { 'Content-Type': asset.mime }, body: base64ToBytes(asset.data),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (response.status === 503 || response.status === 404) {
    throw Object.assign(new Error('この環境では骨格を自動で配置できません。'), { code: 'unavailable' });
  }
  if (!response.ok) throw new Error('関節を検出できませんでした。');
  const detection = await response.json();
  if (detection.width !== asset.width || detection.height !== asset.height) {
    throw new Error('原画と検出結果の寸法が合いません。');
  }
  return detection;
}
