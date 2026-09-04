# Rig Assistant 連携用 出力仕様

Still2Rig PSD Maker が生成する成果物を、**別プロジェクト（Rig Assistant 等）から
安定して読み取るための公開仕様**。

- 対象: `finalize` / `repair` で生成される Live2D 契約（`--contract live2d`）ジョブ
- このリポジトリは Rig Assistant 本体を含まない。ここに定義するファイルとスキーマが
  外部プロジェクトとの契約になる。
- ジョブデータは `.still2rig-psd/jobs/<jobId>/` 以下に置かれ、Git 管理外。

## 1. 成果物への到達方法

各ジョブの `job.json`（`.still2rig-psd/jobs/<jobId>/job.json`）の `result` が
成果物への相対パス（プロジェクトルート基準）を持つ。

```json
{
  "state": "production-structure-ready",
  "result": {
    "contract": "live2d",
    "productionReady": true,
    "psd": ".still2rig-psd/jobs/<jobId>/output/<jobId>.psd",
    "rigManifest": ".still2rig-psd/jobs/<jobId>/processed/pose/rig-manifest.json",
    "poseLandmarks": ".still2rig-psd/jobs/<jobId>/processed/pose/pose-landmarks.json",
    "jointEdits": ".still2rig-psd/jobs/<jobId>/processed/pose/joint-edits.json",
    "qaReport": ".still2rig-psd/jobs/<jobId>/reports/qa-report.json"
  }
}
```

- `rigManifest` / `poseLandmarks` / `jointEdits` は Live2D 契約で pose 分割に成功した
  ジョブにのみ現れる（存在しないキーは読み飛ばすこと）。
- ファイルの場所は固定だが、**パスは `job.json` の `result` を経由して解決するのが正**。
- パスは必ずプロジェクトルートからの相対パス。`path.resolve(PROJECT_ROOT, path)` で解決する。

## 2. PSD（`output/<jobId>.psd`）

- フラットなレイヤー PSD（Live2D 読み込み用）。レイヤー名 = target 名（後述）。
- レイヤー順（PSD の下から上 = Live2D の後ろから前）は `configs/layer-contract.json` の
  `layers[]` の並びが基準。ただしユーザーが WebUI で順序変更した場合は
  `processed/layer-edits.json` の `order`（target 名の配列）が優先される。
- **Body は必ず最後（最前面）**。顔（Face 等）は Body の直前より前。首・体は脚/腕より後ろ。

### 粗いレイヤーと細分化レイヤー

| 部位 | 粗い（元画像の1枚） | 細分化（accepted 時に置換） |
| --- | --- | --- |
| 腕 | `ArmL` / `ArmR` | `UpperArm_{L,R}` / `Forearm_{L,R}` / `Hand_{L,R}` |
| 脚 | `LegL` / `LegR` | `Thigh_{L,R}` / `LowerLeg_{L,R}` / `Foot_{L,R}`（Foot は任意） |

- どの target が PSD に実在するかは `rig-manifest.json` の `candidates` と
  `quality` から判定できる（`accepted` の細分化 target だけが PSD に採用される）。
- 採用判定の実装は `src/psd.mjs` の `expandPoseContract` /
  `resolvePoseContract`（ユーザーの WebUI override を反映）で、`processed/pose/pose-overrides.json`
  があれば coarse / subdivided の手動選択を尊重する。

## 3. rig-manifest.json

スキーマ: `configs/schemas/rig-manifest.schema.json`

ポーズ分割で生成された全 candidate の一覧。

```json
{
  "schemaVersion": 1,
  "jobId": "job-id",
  "poseModel": "dw-ll_ucoco_384.onnx",
  "characterFacing": "front",
  "leftAsCharacterLeft": true,
  "candidates": [
    {
      "target": "Forearm_R",
      "part": "Forearm",
      "parent": "UpperArm_R",
      "sourceLayer": "handwear.png",
      "characterSide": "R",
      "imageSide": "L",
      "quality": "accepted",
      "pixels": 8217
    }
  ]
}
```

### フィールド

| フィールド | 意味 |
| --- | --- |
| `target` | 候補レイヤー名。PSD に入る場合のレイヤー名と一致。`<Part>_<CharacterSide>` |
| `part` | 部位。`UpperArm` / `Forearm` / `Hand` / `Thigh` / `LowerLeg` / `Foot` |
| `parent` | 親部位の `target`（同じ CharacterSide）。`null` = 肢の根元 |
| `sourceLayer` | 元になった粗いレイヤー（`handwear.png` 等） |
| `characterSide` | キャラクター基準の左右。`L` = キャラ左（正面なら画像右側） |
| `imageSide` | 元画像上の左右（見つかった画素の側） |
| `quality` | `accepted` / `low-confidence` / `ambiguous` / `unavailable` |
| `pixels` | 候補の可視ピクセル数。0 なら非採用 |

### 親子関係（parent）

正面キャラの腕・脚チェーン:

UpperArm_{L,R} → Forearm_{L,R} → Hand_{L,R}
Thigh_{L,R}    → LowerLeg_{L,R} → Foot_{L,R}

`parent` が指すのは**同じ `characterSide`** の親 part。Rig Assistant はこれを
Live2D のデフォーマ／アートメッシュ階層の構築に使う。

### quality の意味（Rig Assistant での扱い）

| quality | 意味 | PSD の状態 | Rig Assistant の扱い |
| --- | --- | --- | --- |
| `accepted` | 分割が安全 | 細分化レイヤーが PSD に存在 | そのまま利用可 |
| `low-confidence` | 分割はできたが低信頼 | PSD には無い（粗い Arm/Leg を使用） | デフォーマ分割には使わず、粗いレイヤーで補う |
| `ambiguous` | 左右・部位の判定不能 | PSD には無い | 同上（手動での関節修正 → regenerate で再挑戦できる） |
| `unavailable` | ソース空 / 関節なし | PSD には無い | 部位なしとして扱う（素足など） |

## 4. pose-landmarks.json

スキーマ: `configs/schemas/pose-landmarks.schema.json`

DWPose の関節位置。座標は **1280 × 1280** の画像座標。

```json
{
  "schemaVersion": 1,
  "model": "dw-ll_ucoco_384.onnx",
  "imageWidth": 1280,
  "joints": {
    "r_elbow": { "x": 528.9, "y": 471.1, "confidence": 0.7516 }
  }
}
```

- 関節名は COCO 名。**character-side**（正面キャラでは `l_*` = キャラ左 = 画像右側）。
- **手動で修正された関節は `confidence` が 1.0**（`joint-edits.json` → regenerate 反映後）。
  Rig Assistant は confidence 1.0 の関節を「人が確定した位置」として信頼できる。
- 編集対象は肩・肘・手首・腰・膝・足首の 12 関節
  （`l_shoulder` / `r_shoulder` / `l_elbow` / `r_elbow` / `l_wrist` / `r_wrist` /
  `l_hip` / `r_hip` / `l_knee` / `r_knee` / `l_ankle` / `r_ankle`）。

## 5. joint-edits.json

スキーマ: `configs/schemas/joint-edits.schema.json`

ユーザーが WebUI で手動修正した関節の記録（**差分のみ**）。

```json
{
  "schemaVersion": 1,
  "joints": {
    "r_elbow": { "x": 500.0, "y": 471.1 }
  }
}
```

- `joint-edits.json` が無い/空 = 手動修正なし。
- 反映の仕組み: `pose_split.py` の再実行（WebUI regenerate / CLI finalize / repair）時、
  このファイルが `--joints-file` として渡され、検出関節を上書きする。編集関節は
  confidence 1.0 として `pose-landmarks.json` にも反映される。
- Rig Assistant 側で「どの関節が人手で直されたか」を知りたい場合は joint-edits.json を読み、
  位置自体は pose-landmarks.json（反映済み）を使うとよい。

## 6. 読み取り手順（外部プロジェクト側の例）

```js
const PROJECT_ROOT = '...'; // live2d-psd-maker リポジトリのルート
const job = JSON.parse(readFileSync(path.join(PROJECT_ROOT, '.still2rig-psd/jobs', jobId, 'job.json')));
const resolveArtifact = (p) => path.resolve(PROJECT_ROOT, p);
const result = job.result;
if (result.contract !== 'live2d') throw new Error('pose output only exists for live2d contract');

const rig = JSON.parse(readFileSync(resolveArtifact(result.rigManifest)));
const landmarks = JSON.parse(readFileSync(resolveArtifact(result.poseLandmarks)));
const jointEdits = result.jointEdits
  ? JSON.parse(readFileSync(resolveArtifact(result.jointEdits)))
  : { joints: {} };
const psdFile = resolveArtifact(result.psd);

// accepted な細分化レイヤーから Live2D 階層を作る
const byQuality = {};
for (const c of rig.candidates) (byQuality[c.quality] ??= []).push(c);
for (const c of byQuality.accepted ?? []) {
  // c.parent -> c.target の順にデフォーマを重ねる（例: UpperArm_R -> Forearm_R -> Hand_R）
}
```

## 7. 互換性ノート

- `schemaVersion` は 1（2026-09-03 現在）。
- `parent` フィールドは schemaVersion 1 の後期に追加された。**古いジョブの
  rig-manifest.json には無い場合がある**。その場合は `repair`（pose_split 再実行）で
  最新形式へ更新できる。読み手は `parent` が無い candidate を「ルート相当」として扱うか、
  `part` と部位テーブルから補完すること。
- 手動修正・override はジョブ固有の状態として `processed/pose/` に保存される。
  PSD だけを他環境へ移す場合は rig-manifest / pose-landmarks もセットで移すこと。
