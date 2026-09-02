import { loadDefaults } from './utils.mjs';

// 推論バックエンドの一覧。Colab 経路を削除したため、現在は 'local' のみ。
export const INFERENCE_BACKENDS = ['local'];

export function resolveInferenceBackend(override, defaults = loadDefaults()) {
  const candidate = override ?? defaults.inference?.backend ?? 'local';
  if (!INFERENCE_BACKENDS.includes(candidate)) {
    throw new Error(`Unknown inference backend: ${candidate}`);
  }
  return candidate;
}

export function prepareInference({ backend }) {
  // ローカル分離（Local See-through）は run コマンドで実行する。
  // セル生成は不要（src/local.mjs runLocalInference が raw/imported を直接生成）。
  return { backend, cellsGenerated: false };
}
