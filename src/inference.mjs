import { generateColabCells } from './colab.mjs';
import { loadDefaults } from './utils.mjs';

export const INFERENCE_BACKENDS = ['colab', 'local'];

export function resolveInferenceBackend(override, defaults = loadDefaults()) {
  const candidate = override ?? defaults.inference?.backend ?? 'colab';
  if (!INFERENCE_BACKENDS.includes(candidate)) {
    throw new Error(`Unknown inference backend: ${candidate}`);
  }
  return candidate;
}

export function prepareInference({ root, manifest, copiedInput, backend }) {
  if (backend === 'colab') {
    generateColabCells(root, manifest, copiedInput);
    return { backend, cellsGenerated: true };
  }
  if (backend === 'local') {
    // ローカル分離（Local See-through）はフェーズ1で実装する。
    // それまではColab用セルを生成せず、ジョブを prepared のまま保持する。
    return { backend, cellsGenerated: false };
  }
  throw new Error(`Unknown inference backend: ${backend}`);
}
