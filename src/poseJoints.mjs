// DWPose 関節（肩・肘・手首・腰・膝・足首）の手動編集（joint-edits.json）を扱う
// 純粋関数。WebUI サーバー（vite.config.mjs）とテストで共用し、編集可能な関節の
// 一覧・検証・正規化が本番とドリフトしないようにする。
//
// 反映のセマンティクス（pose_split.py --joints-file と一致）:
//   - 編集された関節は検出位置を上書きされ、confidence=1.0（人が確定）になる。
//   - joint-edits.json は「元の landmarks と異なる関節」の差分だけを保存する。

// COCO 名 = character-side（l_* = キャラ左 = 画像右側）。
export const EDITABLE_JOINTS = [
  'l_shoulder', 'r_shoulder', 'l_elbow', 'r_elbow', 'l_wrist', 'r_wrist',
  'l_hip', 'r_hip', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle',
];

/**
 * 関節編集オブジェクトを検証して正規化した { name: { x, y } } を返す。
 * - 編集対象外の関節名や、数値でない x / y は throw。
 * - x / y は 0.1 単位に丸める（本番の POST /pose/joints と同じ挙動）。
 * @param {Record<string, { x?: unknown; y?: unknown }>} input
 * @returns {Record<string, { x: number; y: number }>}
 */
export function normalizeJointEdits(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('Expected { <joint>: { x, y } }');
  }
  const joints = {};
  for (const [name, value] of Object.entries(input)) {
    if (!EDITABLE_JOINTS.includes(name)) throw new Error(`Unknown joint: ${name}`);
    const x = Number(value?.x);
    const y = Number(value?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Joint ${name} needs numeric x/y`);
    }
    joints[name] = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
  }
  return joints;
}

/**
 * 保存すべき「差分」だけを返す。landmarks の元位置と一致する編集は含めない。
 * @param {Record<string, { x: number; y: number }> | undefined} landmarks
 * @param {Record<string, { x: number; y: number }> | undefined} edits
 * @returns {Record<string, { x: number; y: number }>}
 */
export function diffJointEdits(landmarks, edits) {
  const diff = {};
  for (const [name, pos] of Object.entries(edits ?? {})) {
    const base = landmarks?.[name];
    if (!base || base.x !== pos.x || base.y !== pos.y) diff[name] = { x: pos.x, y: pos.y };
  }
  return diff;
}

/**
 * joint-edits を landmarks にマージした結果を返す（入力は変更しない）。
 * 編集された関節は confidence=1.0 になる = pose_split.py --joints-file の
 * regenerate 反映後と同じ状態を表す。
 * @param {Record<string, { x: number; y: number; confidence?: number }> | undefined} landmarks
 * @param {Record<string, { x: number; y: number }> | undefined} edits
 * @returns {Record<string, { x: number; y: number; confidence?: number }>}
 */
export function applyJointEdits(landmarks, edits) {
  const result = {};
  for (const [name, joint] of Object.entries(landmarks ?? {})) {
    result[name] = { ...joint };
  }
  for (const [name, pos] of Object.entries(edits ?? {})) {
    result[name] = { x: pos.x, y: pos.y, confidence: 1.0 };
  }
  return result;
}
