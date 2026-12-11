import { createHash } from 'node:crypto';

export { validateCharacter } from './characterValidation.mjs';

export function validateAssetBytes(asset, bytes) {
  if (bytes.byteLength !== asset.byteLength) return ['asset byte length mismatch: ' + asset.id];
  if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) return ['asset hash mismatch: ' + asset.id];
  return [];
}
